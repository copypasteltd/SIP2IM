import type pg from 'pg';
import type { AdapterAck } from './adapter-manager.js';
import { transaction } from '../db/pool.js';

type Pair = { id: string; userId: string };
type Reply = { id: string; userId: string; text: string };
type ReplyState = 'sent' | 'failed' | 'unknown';

const captureLimit = 32;
const outcomeText = {
  'zh-CN': { sent: '短信已发送，尚未确认送达。', delivered: '已有短信送达回执。', failed: '短信任务失败。', unknown: '短信结果未知，不会自动重发。' },
  'zh-HK': { sent: '短訊已發送，尚未確認送達。', delivered: '已有短訊送達回執。', failed: '短訊任務失敗。', unknown: '短訊結果未知，不會自動重發。' },
  en: { sent: 'SMS sent; delivery is not confirmed.', delivered: 'SMS delivery was reported.', failed: 'The SMS task failed.', unknown: 'SMS outcome unknown; it will not be retried automatically.' },
} as const;

function positiveId(id: string): boolean {
  return /^[1-9][0-9]{0,18}$/.test(id) && (id.length < 19 || id <= '9223372036854775807');
}

/** This worker uses this error only when it has not handed anything to the transport. */
export class TelegramSmsFeedbackAdmissionRejected extends Error {
  constructor() {
    super('Telegram SMS feedback is no longer authorized');
    this.name = 'TelegramSmsFeedbackAdmissionRejected';
  }
}

/** Single Core owner; callers supply the live, pinned Telegram attachment and ownership fences. */
export class TelegramSmsFeedback {
  constructor(private readonly pool: pg.Pool) {}

  private async lockScope(client: pg.PoolClient, accountId: string): Promise<Pair | null> {
    await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    // Pairing replacement, revocation and channel observation all serialize on the channel row first.
    const channel = await client.query(`SELECT 1 FROM channel
      WHERE platform='telegram' AND state='logged_in' AND self_id=$1 FOR UPDATE`, [accountId]);
    if (channel.rowCount !== 1) return null;
    const paired = await client.query<Pair>(`SELECT id,platform_user_id AS "userId" FROM paired_user
      WHERE platform='telegram' AND account_id=$1 AND revoked_at IS NULL FOR SHARE`, [accountId]);
    const pair = paired.rowCount === 1 ? paired.rows[0] : undefined;
    return pair && positiveId(pair.userId) && pair.userId !== accountId ? pair : null;
  }

  /** Capture current committed SMS outcomes, never inferring delivery from dispatch or ACK. */
  async capture(accountId: string, admit: () => void): Promise<void> {
    if (!positiveId(accountId)) return;
    admit();
    await transaction(this.pool, async client => {
      const pair = await this.lockScope(client, accountId);
      if (!pair) return;
      await client.query('SET LOCAL synchronous_commit = on');
      const locale = (await client.query<{ value: unknown }>("SELECT value FROM setting WHERE key='bot_locale'")).rows[0]?.value;
      const messages = outcomeText[locale === 'en' || locale === 'zh-HK' ? locale : 'zh-CN'];
      await client.query(`INSERT INTO telegram_sms_reply(request_id,stage,text)
        SELECT r.id,t.state,($3::jsonb ->> t.state) || ' [' || r.id || ']' FROM outbound_request r
        JOIN sms_task t ON t.id=r.sms_task_id AND t.origin='command' AND t.origin_ref=r.id
        WHERE r.platform='telegram' AND r.kind='sms' AND r.telegram_account_id=$1 AND r.paired_user_id=$2
          AND t.state IN ('sent','delivered','failed','unknown')
          AND NOT EXISTS (SELECT 1 FROM telegram_sms_reply existing WHERE existing.request_id=r.id AND existing.stage=t.state)
        ORDER BY r.created_at,r.id LIMIT $4
        ON CONFLICT (request_id,stage) DO NOTHING`, [accountId, pair.id, JSON.stringify(messages), captureLimit]);
    }, admit);
  }

  /** Persist a one-way claim; a lost COMMIT/release response cannot authorize sending it. */
  async nextReply(accountId: string, admit: () => void): Promise<Reply | null> {
    if (!positiveId(accountId)) return null;
    admit();
    return transaction(this.pool, async client => {
      const pair = await this.lockScope(client, accountId);
      if (!pair) return null;
      await client.query('SET LOCAL synchronous_commit = on');
      const result = await client.query<Omit<Reply, 'userId'>>(`UPDATE telegram_sms_reply reply
        SET state='sending',claimed_at=clock_timestamp()
        WHERE reply.state='pending' AND reply.id=(
          SELECT candidate.id FROM telegram_sms_reply candidate JOIN outbound_request r ON r.id=candidate.request_id
          WHERE candidate.state='pending' AND r.platform='telegram' AND r.kind='sms'
            AND r.telegram_account_id=$1 AND r.paired_user_id=$2
          ORDER BY candidate.id LIMIT 1)
        RETURNING reply.id::text AS id,reply.text`, [accountId, pair.id]);
      const claimed = result.rows[0];
      return claimed ? { ...claimed, userId: pair.userId } : null;
    }, admit);
  }

  /** The send port must issue its local IPC write synchronously and return only its ACK promise. */
  async sendReply(accountId: string, id: string, admit: () => void, send: () => Promise<AdapterAck>): Promise<AdapterAck> {
    if (!positiveId(accountId) || !positiveId(id)) throw new TelegramSmsFeedbackAdmissionRejected();
    const beforeSend = () => {
      try { admit(); } catch { throw new TelegramSmsFeedbackAdmissionRejected(); }
    };
    beforeSend();
    const dispatched = await transaction(this.pool, async client => {
      const pair = await this.lockScope(client, accountId);
      if (!pair) throw new TelegramSmsFeedbackAdmissionRejected();
      // A pending outcome may have become stale while waiting (e.g. unknown -> sent).
      // This is a pre-send snapshot; the independently projected SMS task may advance afterwards.
      const reply = await client.query(`SELECT 1 FROM telegram_sms_reply reply
        JOIN outbound_request r ON r.id=reply.request_id
        WHERE reply.id=$3::bigint AND reply.state='sending' AND r.platform='telegram' AND r.kind='sms'
          AND r.telegram_account_id=$1 AND r.paired_user_id=$2
          AND ((reply.stage='rejected' AND r.sms_task_id IS NULL AND r.state='rejected') OR EXISTS (
            SELECT 1 FROM sms_task t WHERE t.id=r.sms_task_id AND t.origin='command' AND t.origin_ref=r.id
              AND (reply.stage='queued' OR t.state=reply.stage) FOR SHARE OF t))
        FOR UPDATE OF reply FOR SHARE OF r`, [accountId, pair.id, id]);
      if (reply.rowCount !== 1) throw new TelegramSmsFeedbackAdmissionRejected();
      beforeSend();
      const ack = send();
      // Observe early rejection and box the promise so the transaction cannot await the ACK.
      void ack.catch(() => {});
      return { ack };
    }, () => {
      try { admit(); }
      catch (cause) {
        // The socket write may already have happened; this is not a known local refusal.
        throw new Error('Telegram SMS feedback authority changed after handoff', { cause });
      }
    });
    return dispatched.ack;
  }

  /** Settle only the original outstanding attempt, even if its recipient no longer authorizes new sends. */
  async settleReply(id: string, state: ReplyState, admit: () => void): Promise<void> {
    if (!positiveId(id) || (state !== 'sent' && state !== 'failed' && state !== 'unknown')) {
      throw new Error('Invalid Telegram SMS feedback settlement');
    }
    admit();
    await transaction(this.pool, async client => {
      await client.query('SET LOCAL synchronous_commit = on');
      await client.query(`UPDATE telegram_sms_reply SET state=$2,settled_at=clock_timestamp()
        WHERE id=$1::bigint AND state='sending'`, [id, state]);
    }, admit);
  }

  /** Run under exclusive Core ownership before admitting any feedback work. */
  async recoverInterrupted(admit: () => void): Promise<void> {
    admit();
    await transaction(this.pool, async client => {
      await client.query('SET LOCAL synchronous_commit = on');
      await client.query(`UPDATE telegram_sms_reply SET state='unknown',settled_at=clock_timestamp() WHERE state='sending'`);
    }, admit);
  }
}
