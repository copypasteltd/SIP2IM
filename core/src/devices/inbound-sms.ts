import type pg from 'pg';
import {ulid} from 'ulid';
import {prepareEmailSmsForward} from '../email/repo.js';
import type {EmailIntent} from '../email/types.js';
import {enqueueTelegramSmsForward} from '../channels/telegram-notification-sms.js';
import {enqueueIncomingSms} from '../sms/incoming-outbox.js';
import {prepareQqSmsForward,prepareTelegramSmsForward,type SmsForwardIntent} from '../channels/sms-forward-results.js';
import {isParsedSmsEnvelope, MAX_STORED_PEER, storableSmsEnvelope, type ParsedSmsEnvelope} from './sms-envelope.js';

export type InboundSmsOutcome = 'inserted' | 'duplicate' | 'rejected';

async function recordBlockedSms(client: pg.PoolClient, deviceId: string, eventId: string): Promise<'rejected'> {
  // One open alert per device: the same event ID arrived with different content.
  const result = await client.query(`INSERT INTO alert(id,type,subject_type,subject_id,severity,state,detail)
    VALUES ($1,'sms_ingestion_blocked','device',$2,'critical','open',$3)
    ON CONFLICT(type,subject_id) WHERE state='open' DO UPDATE SET detail=EXCLUDED.detail,last_at=now()`,
    ['alr_'+ulid(),deviceId,JSON.stringify({eventId,reasons:['event-id-conflict']})]);
  if (result.rowCount !== 1) throw new Error('SMS_INGESTION_ALERT_NOT_WRITTEN');
  return 'rejected';
}

/** Match only the projection INSERT's known PostgreSQL B-tree tuple-width diagnostic. */
function isThreadIndexLimit(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const diagnostic = error as {code?: unknown; routine?: unknown};
  return diagnostic.code === '54000' &&
    (diagnostic.routine === '_bt_check_third_page' || diagnostic.routine === 'index_form_tuple' ||
      diagnostic.routine === 'index_form_tuple_context');
}

/** The received-SMS record already exists with the same content (its device event may have been purged). */
async function sameStoredMessage(client: pg.PoolClient, deviceId: string, event: ParsedSmsEnvelope): Promise<boolean> {
  const p = event.payload;
  const prior = await client.query<{matches: boolean}>(`SELECT (m.device_id=$2 AND m.direction='in'
    AND m.peer COLLATE "C"=$3 AND m.peer_kind COLLATE "C"=$4 AND m.body COLLATE "C"=$5
    AND m.parts=$6 AND m.occurred_at=$7) AS matches FROM sms_message m WHERE m.event_id=$1`,
    [event.id,deviceId,p.from,p.fromKind,p.body,p.parts,new Date(p.receivedAt)]);
  return prior.rows.length === 1 && prior.rows[0]?.matches === true;
}

/**
 * Persist a protocol-parsed v1 SMS under the caller's active device lock. Text that PostgreSQL
 * cannot store is normalised (U+FFFD) instead of being quarantined, so one unusual message never
 * blocks the device queue (D08). Only a genuine event-ID collision with different content is refused.
 */
export async function persistInboundSms(client: pg.PoolClient, deviceId: string, input: unknown,
    telegramForwardAccount?: string, options: {qqForwardIntent?:SmsForwardIntent;emailForwardIntent?:EmailIntent|null} = {}): Promise<InboundSmsOutcome> {
  if (!isParsedSmsEnvelope(input)) return 'rejected';
  const event = storableSmsEnvelope(input);
  const p = event.payload;
  const payload = JSON.stringify(p);
  const deviceTs = new Date(event.ts);
  const pduTime = new Date(p.receivedAt);
  const savepoint = await client.query('SAVEPOINT sms_projection');
  if (savepoint.command !== 'SAVEPOINT') throw new Error('SMS_PROJECTION_SAVEPOINT_NOT_CONFIRMED');
  const stored = await client.query(`INSERT INTO device_event(id,device_id,type,payload,device_ts)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING RETURNING id`,
    [event.id,deviceId,event.type,payload,deviceTs]);
  if (stored.rowCount === 0) {
    const prior = await client.query<{matches: boolean}>(`SELECT (e.device_id=$2 AND e.type=$3
      AND e.payload=$4::jsonb AND e.device_ts=$5) AS matches FROM device_event e WHERE e.id=$1`,
      [event.id,deviceId,event.type,payload,deviceTs]);
    if (prior.rows[0]?.matches === true && await sameStoredMessage(client,deviceId,event)) return 'duplicate';
    return recordBlockedSms(client,deviceId,event.id);
  }
  if (stored.rowCount !== 1) throw new Error('SMS_EVENT_NOT_WRITTEN');

  const insert = (peer: string) => client.query(`INSERT INTO sms_message
      (id,event_id,device_id,sim_id,direction,peer,peer_kind,body,parts,occurred_at)
      VALUES ($1,$2,$3,$4,'in',$5,$6,$7,$8,$9)`,
      [smsId,event.id,deviceId,null,peer,p.fromKind,p.body,p.parts,pduTime]);
  const smsId = 'sms_'+ulid();
  try {
    await client.query('SAVEPOINT sms_message_row');
    const message = await insert(p.from);
    if (message.rowCount !== 1) throw new Error('SMS_HISTORY_NOT_WRITTEN');
  } catch (error) {
    const eventIdConflict = typeof error === 'object' && error !== null &&
      'code' in error && error.code === '23505' && 'constraint' in error && error.constraint === 'sms_message_event_id_key';
    if (eventIdConflict) {
      // The device event was purged after its record was written; an exact replay is a duplicate.
      const rollback = await client.query('ROLLBACK TO SAVEPOINT sms_projection');
      if (rollback.command !== 'ROLLBACK') throw new Error('SMS_PROJECTION_ROLLBACK_NOT_CONFIRMED');
      return await sameStoredMessage(client,deviceId,event) ? 'duplicate' : recordBlockedSms(client,deviceId,event.id);
    }
    if (!isThreadIndexLimit(error)) throw error;
    // An oversized sender exceeds the thread index; keep the message with a shortened sender.
    const rollback = await client.query('ROLLBACK TO SAVEPOINT sms_message_row');
    if (rollback.command !== 'ROLLBACK') throw new Error('SMS_PROJECTION_ROLLBACK_NOT_CONFIRMED');
    const message = await insert(p.from.slice(0, Math.min(64, MAX_STORED_PEER)));
    if (message.rowCount !== 1) throw new Error('SMS_HISTORY_NOT_WRITTEN');
  }
  await enqueueIncomingSms(client,event.id);
  if (options.qqForwardIntent) await prepareQqSmsForward(client,smsId,options.qqForwardIntent);
  if (options.emailForwardIntent) await prepareEmailSmsForward(client,smsId,options.emailForwardIntent);
  if (telegramForwardAccount !== undefined) {
    await enqueueTelegramSmsForward(client,telegramForwardAccount,smsId);
    await prepareTelegramSmsForward(client,smsId);
  }
  return 'inserted';
}
