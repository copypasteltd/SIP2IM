import { createHash, randomInt } from 'node:crypto';
import type pg from 'pg';
import { ulid } from 'ulid';
import { adapterPayloads } from '@voipgw/protocol';
import { transaction } from '../db/pool.js';

const inbound = adapterPayloads['message.received'].strict();
const pairingCommand = /^\s*(?:绑定\s*)?([0-9]{8})\s*$/;
const maxId = '9223372036854775807';
function positiveId(id: unknown): id is string {
  return typeof id === 'string' && /^[1-9][0-9]{0,18}$/.test(id) && (id.length < 19 || id <= maxId);
}

type Decision = 'paired' | 'invalid' | 'lock_started' | 'locked';
type ReplyState = 'sent' | 'failed' | 'unknown';
type Reply = { id: string; userId: string; text: string };
type IssueAuthority = { actor: string; tokenHash: Buffer };
const replyText = {
  'zh-CN': { paired: 'Telegram 配对成功。', invalid: '配对码无效或已过期。', locked: '配对失败次数过多，请 30 分钟后再试。', replaced: '你的 Telegram 配对已被替换。' },
  'zh-HK': { paired: 'Telegram 配對成功。', invalid: '配對碼無效或已過期。', locked: '配對失敗次數過多，請 30 分鐘後再試。', replaced: '你的 Telegram 配對已被取代。' },
  en: { paired: 'Telegram pairing successful.', invalid: 'The pairing code is invalid or expired.', locked: 'Too many pairing attempts. Please try again in 30 minutes.', replaced: 'Your Telegram pairing has been replaced.' },
} as const;

export class TelegramPairingAccountUnavailable extends Error {
  constructor() { super('Telegram pairing account is not available'); this.name = 'TelegramPairingAccountUnavailable'; }
}
export class TelegramPairingSessionChanged extends Error {
  constructor() { super('Administrator session no longer authorizes pairing'); this.name = 'TelegramPairingSessionChanged'; }
}

function codeDigest(accountId: string, code: string): Buffer {
  return createHash('sha256').update(`voipgw:telegram-pairing:v1:${accountId}:${code}`).digest();
}

/** Called only for Root's pinned Telegram peer; account.state alone is not authority. */
export class TelegramPairingStore {
  constructor(private readonly pool: pg.Pool) {}

  private withAccount<T>(accountId: string, admit: () => void, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    return transaction(this.pool, async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await client.query('SET LOCAL synchronous_commit = on');
      // Serialize with channel observation, administrator revocation, and other pairing work.
      const account = await client.query(`SELECT 1 FROM channel
        WHERE platform='telegram' AND state='logged_in' AND self_id=$1 FOR UPDATE`, [accountId]);
      if (account.rowCount !== 1) throw new TelegramPairingAccountUnavailable();
      return work(client);
    }, admit); // Synchronous callback immediately before COMMIT, not an asynchronous precheck.
  }

  async issue(accountId: string, admit: () => void, authority?: IssueAuthority): Promise<{ code: string; expiresAt: number }> {
    if (!positiveId(accountId)) throw new TelegramPairingAccountUnavailable();
    return this.withAccount(accountId, admit, async client => {
      const session = authority && [authority.tokenHash, authority.actor];
      if (session) {
        const locked = await client.query('SELECT 1 FROM admin_session WHERE token_hash=$1 AND admin_id=$2 FOR SHARE', session);
        if (locked.rowCount !== 1) throw new TelegramPairingSessionChanged();
      }
      const code = randomInt(100_000_000).toString().padStart(8, '0');
      await client.query(`UPDATE pairing_code SET used_at=clock_timestamp()
        WHERE platform='telegram' AND account_id=$1 AND used_at IS NULL`, [accountId]);
      const inserted = await client.query<{ expiresAt: number }>(`INSERT INTO pairing_code(id,platform,account_id,code_hash,expires_at)
        VALUES ($1,'telegram',$2,$3,clock_timestamp()+interval '5 minutes')
        RETURNING floor(extract(epoch from expires_at)*1000)::float8 AS "expiresAt"`, [ulid(), accountId, codeDigest(accountId, code)]);
      if (authority && session) {
        const audit = await client.query(
          `INSERT INTO audit_log(id,action,target_type,target_id,detail)
           VALUES($1,'channel.pairing_code.issue','channel','telegram',jsonb_build_object('actor',$2::text))`,
          ['aud_'+ulid(), authority.actor]);
        if (audit.rowCount !== 1) throw new Error('Telegram pairing issuance audit was not recorded');
        const live = await client.query('SELECT 1 FROM admin_session WHERE token_hash=$1 AND admin_id=$2 AND expires_at>clock_timestamp()', session);
        if (live.rowCount !== 1) throw new TelegramPairingSessionChanged();
      }
      return { code, expiresAt: inserted.rows[0]!.expiresAt };
    });
  }

  /** True = a durably handled pairing command (including exact replay or a negative pairing result). */
  async accept(accountId: string, input: unknown, admit: () => void): Promise<boolean> {
    if (!positiveId(accountId)) return false;
    const parsed = inbound.safeParse(input);
    if (!parsed.success) return false;
    const { identity, chatType, forwarded, senderId, platformMessageId, text, senderName, isContact, ts } = parsed.data;
    if (!identity || identity.accountId !== accountId || identity.peer.type !== 'user' || chatType !== 'private' || forwarded ||
        !positiveId(senderId) || senderId === accountId || identity.peer.id !== senderId ||
        !positiveId(platformMessageId) || identity.messageId !== platformMessageId) return false;
    const code = pairingCommand.exec(text)?.[1];
    if (code === undefined) return false;

    // Retain replay evidence, not the command text or the bearer code, in the inbox.
    const receipt = createHash('sha256')
      .update(JSON.stringify([accountId, senderId, platformMessageId, text, senderName, isContact, ts])).digest('hex');
    return this.withAccount(accountId, admit, async client => {
      // Before this contact gate existed, a completed receipt could carry false or null.
      // Acknowledge only the exact prior durable decision; never create a new one.
      if (isContact !== true) {
        const previous = await client.query(`SELECT 1 FROM platform_inbox_v1
          WHERE platform='telegram' AND account_id=$1 AND peer_type='user' AND peer_id=$2 AND namespace='server' AND message_id=$3
            AND state='completed' AND NOT collision_detected AND telegram_pairing_result IS NOT NULL
            AND payload=jsonb_build_object('telegramPairingReceipt',$4::text)`,
        [accountId, senderId, platformMessageId, receipt]);
        return previous.rowCount === 1;
      }
      // Unscoped legacy messages cannot safely be attributed to this account or peer.
      const legacy = await client.query(`SELECT 1 FROM platform_inbox WHERE platform='telegram' AND platform_message_id=$1
        UNION ALL SELECT 1 FROM platform_message WHERE platform='telegram' AND direction='in' AND platform_message_id=$1 LIMIT 1`,
      [platformMessageId]);
      if (legacy.rowCount !== 0) return false;

      const key = [accountId, senderId, platformMessageId, receipt];
      const inserted = await client.query(`INSERT INTO platform_inbox_v1
        (platform, account_id, peer_type, peer_id, namespace, message_id, payload, state, completed_at)
        VALUES ('telegram',$1,'user',$2,'server',$3,jsonb_build_object('telegramPairingReceipt',$4::text),'completed',clock_timestamp())
        ON CONFLICT (platform,account_id,peer_type,peer_id,namespace,message_id) DO NOTHING`, key);
      if (inserted.rowCount !== 1) {
        const previous = await client.query(`SELECT 1 FROM platform_inbox_v1
          WHERE platform='telegram' AND account_id=$1 AND peer_type='user' AND peer_id=$2 AND namespace='server' AND message_id=$3
            AND state='completed' AND NOT collision_detected AND telegram_pairing_result IS NOT NULL
            AND payload=jsonb_build_object('telegramPairingReceipt',$4::text)`, key);
        return previous.rowCount === 1;
      }

      const activeLock = await client.query(`SELECT 1 FROM platform_inbox_v1
        WHERE platform='telegram' AND account_id=$1 AND peer_type='user' AND peer_id=$2 AND namespace='server'
          AND telegram_pairing_result IN ('invalid','lock_started') AND telegram_pairing_result='lock_started'
          AND completed_at>statement_timestamp()-interval '30 minutes' LIMIT 1`, [accountId, senderId]);
      let decision: Decision = 'locked';
      let replaced: string | null = null;
      if (activeLock.rowCount === 0) {
        const consumed = await client.query(`UPDATE pairing_code SET used_at=clock_timestamp(),used_by=$2
          WHERE platform='telegram' AND account_id=$1 AND code_hash=$3 AND used_at IS NULL AND expires_at>clock_timestamp()`,
        [accountId, senderId, codeDigest(accountId, code)]);
        if (consumed.rowCount === 1) {
          decision = 'paired';
          // Keep the existing per-platform invariant/history. An old or other-account row is
          // at most retired; only an already scoped binding for this same account can be notified.
          const prior = await client.query<{ account_id: string | null; platform_user_id: string }>(`UPDATE paired_user
            SET revoked_at=clock_timestamp(),revoke_reason='replaced' WHERE platform='telegram' AND revoked_at IS NULL
            RETURNING account_id,platform_user_id`);
          const old = prior.rows[0];
          if (old?.account_id === accountId && positiveId(old.platform_user_id) && old.platform_user_id !== senderId) replaced = old.platform_user_id;
          const displayName = senderName && senderName.length <= 128 && !/[\u0000-\u001f\u007f]/.test(senderName) ? senderName : null;
          await client.query(`INSERT INTO paired_user(id,platform,account_id,platform_user_id,display_name,paired_at)
            VALUES ($1,'telegram',$2,$3,$4,clock_timestamp())`, [ulid(), accountId, senderId, displayName]);
        } else {
          if (consumed.rowCount !== 0) throw new Error('Unexpected Telegram pairing code result');
          const failures = await client.query(`SELECT 1 FROM platform_inbox_v1
            WHERE platform='telegram' AND account_id=$1 AND peer_type='user' AND peer_id=$2 AND namespace='server'
              AND telegram_pairing_result IN ('invalid','lock_started')
              AND completed_at>statement_timestamp()-interval '10 minutes' ORDER BY completed_at DESC LIMIT 4`, [accountId, senderId]);
          decision = failures.rowCount === 4 ? 'lock_started' : 'invalid';
        }
      }
      const recorded = await client.query(`UPDATE platform_inbox_v1 SET telegram_pairing_result=$4,completed_at=clock_timestamp()
        WHERE platform='telegram' AND account_id=$1 AND peer_type='user' AND peer_id=$2 AND namespace='server' AND message_id=$3`,
      [accountId, senderId, platformMessageId, decision]);
      if (recorded.rowCount !== 1) throw new Error('Telegram pairing decision was not recorded');

      const locale = (await client.query<{ value: unknown }>("SELECT value FROM setting WHERE key='bot_locale'")).rows[0]?.value;
      const messages = replyText[locale === 'en' || locale === 'zh-HK' ? locale : 'zh-CN'];
      // One authenticated scope for each reply. A re-pair never sends the incoming code back.
      if (replaced !== null) await this.enqueue(client, accountId, replaced, messages.replaced);
      await this.enqueue(client, accountId, senderId, messages[decision === 'lock_started' ? 'locked' : decision]);
      return true;
    });
  }

  private async enqueue(client: pg.PoolClient, accountId: string, userId: string, text: string): Promise<void> {
    await client.query('INSERT INTO telegram_pairing_reply(account_id,user_id,text) VALUES ($1,$2,$3)', [accountId, userId, text]);
  }

  async nextReply(accountId: string, admit: () => void): Promise<Reply | null> {
    if (!positiveId(accountId)) throw new TelegramPairingAccountUnavailable();
    return this.withAccount(accountId, admit, async client => {
      const result = await client.query<Reply>(`UPDATE telegram_pairing_reply SET state='sending',claimed_at=clock_timestamp()
        WHERE account_id=$1 AND state='pending' AND id=(
          SELECT id FROM telegram_pairing_reply WHERE account_id=$1 AND state='pending' ORDER BY id LIMIT 1)
        RETURNING id::text AS id,user_id AS "userId",text`, [accountId]);
      return result.rows[0] ?? null;
    });
  }

  async settleReply(id: string, state: ReplyState, admit?: () => void): Promise<void> {
    if (!positiveId(id) || (state !== 'sent' && state !== 'failed' && state !== 'unknown')) throw new Error('Invalid Telegram pairing reply settlement');
    await transaction(this.pool, async client => {
      await client.query('SET LOCAL synchronous_commit = on');
      await client.query(`UPDATE telegram_pairing_reply SET state=$2,settled_at=clock_timestamp()
        WHERE id=$1::bigint AND state='sending'`, [id, state]);
    }, admit);
  }

  /** Invoke only under exclusive Core DB ownership, before starting the adapter/runtime. */
  async recoverInterrupted(admit: () => void): Promise<void> {
    await transaction(this.pool, async client => {
      await client.query('SET LOCAL synchronous_commit = on');
      await client.query(`UPDATE telegram_pairing_reply SET state='unknown',settled_at=clock_timestamp() WHERE state='sending'`);
    }, admit);
  }
}
