import { createHash } from 'node:crypto';
import type pg from 'pg';
import { ulid } from 'ulid';
import { adapterPayloads } from '@voipgw/protocol';
import { transaction } from '../db/pool.js';
import { normalizeNumber } from '../sms/create.js';
import {enqueueSmsTaskInvalidation} from '../sms/task-invalidation.js';

const inbound = adapterPayloads['message.received'].strict();
const maxCommandLength = 5000;
const maxPendingPerPair = 8;
const maxId = '9223372036854775807';
const commandPattern = /^(?:短信|sms|SMS)[ \t\r\n]+(\+?[0-9()（）－-]{1,32})(?:[/／](\+?[0-9()（）－-]{1,32}))?[ \t\r\n]+(\S[\s\S]*)$/u;

function positiveId(id: unknown): id is string {
  return typeof id === 'string' && /^[1-9][0-9]{0,18}$/.test(id) && (id.length < 19 || id <= maxId);
}

function parseCommand(text: string): { from: string | null; to: string; body: string } | null {
  // Unicode mode matches unpaired surrogates here, not valid supplementary characters.
  if (text.length > maxCommandLength || /[\u0000\uD800-\uDFFF]/u.test(text)) return null;
  const match = commandPattern.exec(text.replace(/^[ \t\r\n]+/, ''));
  if (!match) return null;
  const [, first, second, body] = match;
  if (!first || !/[0-9]/.test(first) || (second !== undefined && !/[0-9]/.test(second)) || !body?.trim()) return null;
  return { from: second === undefined ? null : first, to: second ?? first, body };
}

type Normalized = NonNullable<ReturnType<typeof normalizeNumber>>;
type Target = { simId: string; deviceId: string };
type RejectCode = 'SIM_NOT_FOUND' | 'SIM_NOT_READY' | 'DEVICE_OFFLINE' | 'QUEUE_FULL';
type TargetResult = { target: Target } | { reject: RejectCode };
type Stage = 'queued' | 'rejected';

const replyText = {
  'zh-CN': { queued: '短信请求已排队，尚未确认发送。', rejected: '短信请求未获受理，未进入发送队列。' },
  'zh-HK': { queued: '短訊請求已排隊，尚未確認發送。', rejected: '短訊請求未獲受理，未進入發送隊列。' },
  en: { queued: 'SMS request queued. Sending has not been confirmed.', rejected: 'SMS request rejected. No SMS was queued.' },
} as const;

class SmsCommandConflict extends Error {}

async function matchingSims(client: pg.PoolClient, from: Normalized): Promise<Target[]> {
  const matched = await client.query<Target>(`SELECT s.id AS "simId", s.device_id AS "deviceId"
    FROM sim_number n JOIN sim s ON s.id=n.sim_id JOIN device d ON d.id=s.device_id
    WHERE n.number=$1 AND n.number_kind=$2 AND s.retired_at IS NULL AND d.revoked_at IS NULL
    ORDER BY s.id LIMIT 2`, [from.number, from.kind]);
  return matched.rows;
}

async function selectTarget(client: pg.PoolClient, from: Normalized | null): Promise<TargetResult> {
  let selected: Target | null = null;
  let deviceId: string;
  if (from) {
    const matches = await matchingSims(client, from);
    if (matches.length !== 1 || !matches[0]) return { reject: 'SIM_NOT_FOUND' };
    selected = matches[0];
    deviceId = selected.deviceId;
  } else {
    const setting = await client.query<{ value: unknown }>("SELECT value FROM setting WHERE key='default_device_id'");
    const configured = setting.rows[0]?.value;
    if (typeof configured !== 'string' || !configured) return { reject: 'SIM_NOT_FOUND' };
    deviceId = configured;
  }

  // Lock the device before the SIM, matching the SMS dispatcher and revocation paths.
  const device = await client.query<{ simId: string | null }>(`SELECT default_sim_id AS "simId" FROM device
    WHERE id=$1 AND enabled AND online AND NOT paused AND revoked_at IS NULL FOR UPDATE`, [deviceId]);
  const readyDevice = device.rows[0];
  if (device.rowCount !== 1 || !readyDevice) return { reject: 'DEVICE_OFFLINE' };
  if (!selected) {
    // The settings writers that coordinate with device revocation also lock device first.
    const current = await client.query(`SELECT 1 FROM setting
      WHERE key='default_device_id' AND value=to_jsonb($1::text) FOR SHARE`, [deviceId]);
    if (current.rowCount !== 1 || !readyDevice.simId) return { reject: 'SIM_NOT_FOUND' };
    selected = { simId: readyDevice.simId, deviceId };
  }
  const target = selected;
  const key = [target.simId, target.deviceId];
  const locked = await client.query('SELECT 1 FROM sim WHERE id=$1 AND device_id=$2 FOR UPDATE', key);
  if (locked.rowCount !== 1) return { reject: 'SIM_NOT_FOUND' };
  if (from) {
    // A number selection is provisional until the original SIM is locked and the
    // same unique match is observed again. Never switch targets while admitting.
    const current = await matchingSims(client, from);
    if (current.length !== 1 || current[0]?.simId !== target.simId || current[0]?.deviceId !== deviceId) {
      return { reject: 'SIM_NOT_FOUND' };
    }
  }
  // Recheck freshness with the database clock after the row-lock wait.
  const ready = await client.query(`SELECT 1 FROM sim WHERE id=$1 AND device_id=$2
    AND retired_at IS NULL AND state='ready' AND NOT needs_review
    AND last_seen_at BETWEEN clock_timestamp()-interval '2 hours' AND clock_timestamp()`, key);
  return ready.rowCount === 1 ? { target } : { reject: 'SIM_NOT_READY' };
}

/** Accepts only a pinned Telegram text attachment; it never sends a device command directly. */
export class TelegramSmsCommandStore {
  constructor(private readonly pool: pg.Pool) {}

  /** True means a committed scoped disposition or its exact replay, not device acceptance. */
  async accept(accountId: string, input: unknown, admit: () => void): Promise<boolean> {
    const parsed = inbound.safeParse(input);
    if (!parsed.success || !positiveId(accountId)) return false;
    const { identity, chatType, forwarded, senderId, platformMessageId, text, senderName, isContact, ts } = parsed.data;
    if (!identity || identity.version !== 1 || identity.accountId !== accountId || identity.namespace !== 'server' ||
        identity.peer.type !== 'user' || identity.peer.id !== senderId || identity.messageId !== platformMessageId ||
        chatType !== 'private' || forwarded || senderId === accountId ||
        !positiveId(senderId) || !positiveId(platformMessageId)) return false;
    const command = parseCommand(text);
    if (!command) return false;
    const destination = normalizeNumber(command.to);
    const from = command.from === null ? null : normalizeNumber(command.from);
    if (destination?.kind !== 'e164' || (command.from !== null && from === null)) return false;
    const messageKey = ['tg-sms-v1', accountId, senderId, platformMessageId].join(':');
    admit();

    try {
      return await transaction(this.pool, async client => {
        await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
        await client.query('SET LOCAL synchronous_commit = on');
        const account = await client.query(`SELECT 1 FROM channel
          WHERE platform='telegram' AND state='logged_in' AND self_id=$1 FOR UPDATE`, [accountId]);
        if (account.rowCount !== 1) return false;
        // Telegram dates have whole-second precision. A message from the same second
        // as a new pairing cannot establish that it was sent after the pairing.
        const pair = await client.query<{id:string;fresh:boolean}>(`SELECT id,
          (paired_at < date_trunc('second',to_timestamp($3::double precision/1000)) AND
           to_timestamp($3::double precision/1000) BETWEEN clock_timestamp()-interval '10 minutes'
             AND clock_timestamp()+interval '30 seconds') AS fresh
          FROM paired_user WHERE platform='telegram' AND account_id=$1 AND platform_user_id=$2 AND revoked_at IS NULL FOR SHARE`,
          [accountId,senderId,ts]);
        const paired=pair.rows[0];
        if(pair.rowCount!==1||!paired?.id)return false;
        const pairId=paired.id;

        // As in the scoped pairing inbox, never reinterpret an ambiguous legacy receipt.
        const legacy = await client.query(`SELECT 1 FROM platform_inbox WHERE platform='telegram' AND platform_message_id=$1
          UNION ALL SELECT 1 FROM platform_message WHERE platform='telegram' AND direction='in' AND platform_message_id=$1 LIMIT 1`,
        [platformMessageId]);
        if (legacy.rowCount !== 0) return false;

        // Store only a receipt, not the incoming payload. Pair replacement invalidates
        // old receipts even when the same Telegram user later pairs again.
        const receipt = createHash('sha256')
          .update(JSON.stringify([messageKey, pairId, text, senderName, isContact, ts])).digest('hex');
        const replayKey = [accountId, senderId, platformMessageId, receipt];
        const exactReplay=async()=>{
          const replay=await client.query(`SELECT 1 FROM platform_inbox_v1
            WHERE platform='telegram' AND account_id=$1 AND peer_type='user' AND peer_id=$2 AND namespace='server' AND message_id=$3
              AND state='completed' AND NOT collision_detected AND telegram_pairing_result IS NULL AND pairing_outcome IS NULL
              AND payload=jsonb_build_object('telegramSmsCommandReceipt',$4::text)`,replayKey);
          return replay.rowCount===1;
        };
        if(paired.fresh!==true)return exactReplay();
        const inbox = await client.query(`INSERT INTO platform_inbox_v1
          (platform,account_id,peer_type,peer_id,namespace,message_id,payload,state,completed_at)
          VALUES ('telegram',$1,'user',$2,'server',$3,jsonb_build_object('telegramSmsCommandReceipt',$4::text),'completed',clock_timestamp())
          ON CONFLICT (platform,account_id,peer_type,peer_id,namespace,message_id) DO NOTHING`, replayKey);
        if(inbox.rowCount!==1)return exactReplay();

        const locale = (await client.query<{ value: unknown }>("SELECT value FROM setting WHERE key='bot_locale'")).rows[0]?.value;
        const messages = replyText[locale === 'en' || locale === 'zh-HK' ? locale : 'zh-CN'];
        // New admissions for this pair are serialized by the channel lock. SMS
        // state may advance concurrently; counting a just-finished task is safe.
        const pending = await client.query(`SELECT 1 FROM outbound_request r
          JOIN sms_task t ON t.id=r.sms_task_id AND t.origin='command' AND t.origin_ref=r.id
          WHERE r.platform='telegram' AND r.kind='sms' AND r.telegram_account_id=$1 AND r.paired_user_id=$2
            AND t.state IN ('queued','dispatched','accepted')
          ORDER BY r.created_at DESC,r.id DESC LIMIT $3`, [accountId, pairId, maxPendingPerPair]);
        if (pending.rowCount === null) throw new Error('Telegram SMS pending count is unavailable');
        const selection: TargetResult = pending.rowCount >= maxPendingPerPair
          ? { reject: 'QUEUE_FULL' }
          : await selectTarget(client, from);
        const target = 'target' in selection ? selection.target : null;
        const reject = 'reject' in selection ? selection.reject : null;

        const requestId = 'req_' + ulid();
        let taskId: string | null = null;
        if (target) {
          const messageId = 'sms_' + ulid();
          taskId = 'tsk_' + ulid();
          const message = await client.query(`INSERT INTO sms_message (id,device_id,sim_id,direction,peer,peer_kind,body,occurred_at)
            VALUES ($1,$2,$3,'out',$4,'e164',$5,clock_timestamp())`,
          [messageId, target.deviceId, target.simId, destination.number, command.body]);
          if (message.rowCount !== 1) throw new Error('Telegram SMS message was not recorded');
          const task = await client.query(`INSERT INTO sms_task (id,sms_message_id,origin,origin_ref,state,idempotency_key)
            VALUES ($1,$2,'command',$3,'queued',$4) ON CONFLICT (idempotency_key) DO NOTHING`,
          [taskId, messageId, requestId, messageKey]);
          if (task.rowCount !== 1) throw new SmsCommandConflict();
        }
        const stage: Stage = taskId === null ? 'rejected' : 'queued';
        // Operational content lives in sms_message; do not retain the original chat text on the request.
        const request = await client.query(`INSERT INTO outbound_request
          (id,kind,platform,paired_user_id,telegram_account_id,platform_message_id,raw_text,from_number,from_sim_id,to_number,to_kind,state,reject_code,sms_task_id)
          VALUES ($1,'sms','telegram',$2,$3,$4,'[Telegram SMS command]',$5,$6,$7,$8,$9,$10,$11)
          ON CONFLICT (platform,platform_message_id) DO NOTHING`,
        [requestId, pairId, accountId, messageKey, target ? from?.number ?? null : null, target?.simId ?? null,
          target ? destination.number : null, target ? 'e164' : null, stage, reject, taskId]);
        if (request.rowCount !== 1) throw new SmsCommandConflict();
        const reply = await client.query('INSERT INTO telegram_sms_reply (request_id,stage,text) VALUES ($1,$2,$3)',
          [requestId, stage, messages[stage]+' ['+requestId+']']);
        if (reply.rowCount !== 1) throw new Error('Telegram SMS reply was not recorded');
      if(taskId)await enqueueSmsTaskInvalidation(client,taskId);
        return true;
      }, admit);
    } catch (error) {
      // The transaction helper only exposes the marker after ROLLBACK and release.
      // Do not infer success or retry when the COMMIT/cleanup outcome is unknown.
      if (error instanceof SmsCommandConflict) return false;
      throw error;
    }
  }
}
