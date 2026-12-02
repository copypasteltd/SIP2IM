import type pg from 'pg';
import { transaction } from '../db/pool.js';
import type { SmsCommandAck } from '../sms/dispatch.js';
import { replaySmsResults } from '../sms/results.js';
import type { EmailIntent, EmailScope } from './types.js';

/** The original store capture. isCurrent must include its synchronous save/ownership fence. */
export interface EmailSmsAuthority {
  scope: EmailScope;
  isCurrent(): boolean;
}
export interface EmailSmsIdentity {
  taskId: string;
  deviceId: string;
  simId: string;
  slot: number;
  subId: number | null;
  commandId: string;
}
interface EmailConfigurationRow {
  installation_id: string;
  epoch: string;
  key_id: string;
  revision: string | number;
  config: { enabled?: unknown; smsCommandsEnabled?: unknown } | null;
}

export function emailTaskScope(scope: EmailScope): EmailIntent {
  return { installationId: scope.installationId, epoch: scope.epoch, revision: scope.revision };
}

/** Internal SQL aliases only; never interpolate user-controlled names or values. */
export function scopedEmailTask(alias: 'q' | 't' = 'q'): string {
  return `EXISTS (
    SELECT 1 FROM email_configuration c WHERE c.id=true
      AND c.config->'enabled'='true'::jsonb AND c.config->'smsCommandsEnabled'='true'::jsonb
      AND ${alias}.email_scope=jsonb_build_object('installationId',c.installation_id::text,'epoch',c.epoch::text,'revision',c.revision)
  )`;
}

/** Acquire before device → SIM → task. Do not hold this lock while awaiting an ACK. */
export async function lockEmailConfiguration(client: pg.PoolClient): Promise<EmailConfigurationRow | undefined> {
  const row = await client.query<EmailConfigurationRow>(
    'SELECT installation_id,epoch,key_id,revision,config FROM email_configuration WHERE id=true FOR SHARE',
  );
  return row.rowCount === 1 ? row.rows[0] : undefined;
}

export function emailConfigurationMatches(row: EmailConfigurationRow | undefined, scope: EmailScope): boolean {
  return !!row && row.installation_id === scope.installationId && row.epoch === scope.epoch
    && row.key_id === scope.keyId && Number.isSafeInteger(scope.revision) && scope.revision >= 0
    && String(row.revision) === String(scope.revision)
    && row.config?.enabled === true && row.config.smsCommandsEnabled === true;
}

/** Fresh statement after every downstream lock wait; compare the exact original three-field JSON. */
export async function hasCurrentEmailTask(client: pg.PoolClient, taskId: string, scope: EmailScope): Promise<boolean> {
  const row = await client.query(`SELECT 1 FROM sms_task t JOIN email_configuration c ON c.id=true
    WHERE t.id=$1 AND t.origin='email' AND t.email_scope=$2::jsonb
      AND c.installation_id=$3::uuid AND c.epoch=$4::uuid AND c.revision=$5 AND c.key_id=$6::uuid
      AND ${scopedEmailTask('t')}
      AND t.created_at<=clock_timestamp() AND t.created_at>clock_timestamp()-interval '24 hours'
      AND t.expires_at>clock_timestamp()`,
    [taskId, JSON.stringify(emailTaskScope(scope)), scope.installationId, scope.epoch, scope.revision, scope.keyId]);
  return row.rowCount === 1;
}

/** Only the original task is retired; neither a device ACK nor a replacement request is manufactured. */
export async function refuseEmailTask(client: pg.PoolClient, taskId: string, state: 'queued' | 'dispatched'): Promise<boolean> {
  const update = await client.query(`UPDATE sms_task SET state='failed',
      error_code=CASE WHEN expires_at<=clock_timestamp() OR created_at<=clock_timestamp()-interval '24 hours'
        THEN 'EXPIRED' ELSE 'EMAIL_CONFIG_CHANGED' END,local_failure=true,updated_at=clock_timestamp()
    WHERE id=$1 AND origin='email' AND state=$2`, [taskId, state]);
  if (update.rowCount !== 1) return false;
  await replaySmsResults(client, taskId, true);
  return true;
}

/** The final device write, never an alternate sender. No await may separate the last store fence and send().
 * Supported config changes go through EmailConfigStore, which fences captures at save START.
 * Direct out-of-store SQL writes cannot revoke an already-started socket write and are unsupported.
 */
export async function sendAuthorizedEmailSms(pool: pg.Pool, input: EmailSmsIdentity, authority: EmailSmsAuthority,
  admit: () => void, send: () => Promise<SmsCommandAck>): Promise<SmsCommandAck> {
  admit();
  if (!authority.isCurrent()) throw new Error('Email SMS authority unavailable');
  const result = await transaction(pool, async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await client.query('SET LOCAL synchronous_commit = on');
    await client.query("SET LOCAL lock_timeout='2s'");
    const configuration = await lockEmailConfiguration(client);
    const device = await client.query(`SELECT id FROM device WHERE id=$1 AND online=true AND enabled=true
      AND paused=false AND revoked_at IS NULL FOR SHARE`, [input.deviceId]);
    if (device.rowCount !== 1) throw new Error('Email SMS device no longer eligible');
    const sim = await client.query(`SELECT id FROM sim WHERE id=$1 AND device_id=$2 AND retired_at IS NULL AND needs_review=false
      AND state='ready' AND last_seen_at BETWEEN clock_timestamp()-interval '2 hours' AND clock_timestamp()
      AND slot=$3 AND sub_id IS NOT DISTINCT FROM $4 FOR SHARE`, [input.simId, input.deviceId, input.slot, input.subId]);
    if (sim.rowCount !== 1) throw new Error('Email SMS SIM no longer eligible');
    const claimed = await client.query(`SELECT t.id FROM sms_task t JOIN sms_message m ON m.id=t.sms_message_id
      JOIN sms_dispatch_attempt a ON a.task_id=t.id AND a.device_id=m.device_id
      JOIN command_namespace_reservation r ON r.command_id=a.command_id AND r.command_type='sms.send'
        AND r.owner_type='sms_task' AND r.owner_id=t.id AND r.device_id=m.device_id
      WHERE t.id=$1 AND m.device_id=$2 AND m.sim_id=$3 AND m.direction='out' AND t.origin='email'
        AND a.command_id=$4 AND t.state='dispatched' FOR UPDATE OF t`,
      [input.taskId, input.deviceId, input.simId, input.commandId]);
    if (claimed.rowCount !== 1) throw new Error('Original email SMS attempt no longer dispatchable');
    const current = await hasCurrentEmailTask(client, input.taskId, authority.scope);
    if (!emailConfigurationMatches(configuration, authority.scope) || !current || !authority.isCurrent()) {
      await refuseEmailTask(client, input.taskId, 'dispatched');
      return null;
    }
    admit();
    if (!authority.isCurrent()) {
      await refuseEmailTask(client, input.taskId, 'dispatched');
      return null;
    }
    // send reaches the original captured device socket synchronously. Boxing, rather than
    // awaiting or returning the ACK itself, releases all SQL locks before waiting for it.
    const ack = send();
    void ack.catch(() => {});
    return { ack };
  }, admit);
  if (!result) throw new Error('Original email SMS authority no longer current');
  return result.ack;
}

/** Bounded original-row settlement also covers offline devices that queue discovery excludes. */
export async function failRetiredEmailSms(pool: pg.Pool, admit: () => void = () => {}): Promise<number> {
  return transaction(pool, async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await client.query('SET LOCAL synchronous_commit = on');
    await client.query("SET LOCAL lock_timeout='2s'");
    await lockEmailConfiguration(client);
    const selected = await client.query<{ id: string }>(`SELECT t.id FROM sms_task t
      WHERE t.state='queued' AND t.origin='email' AND NOT ${scopedEmailTask('t')}
      ORDER BY t.created_at,t.id FOR UPDATE OF t SKIP LOCKED LIMIT 100`);
    let count = 0;
    for (const { id } of selected.rows) if (await refuseEmailTask(client, id, 'queued')) count++;
    return count;
  }, admit);
}
