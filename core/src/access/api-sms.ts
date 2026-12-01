import type pg from 'pg';
import { ulid } from 'ulid';
import { transaction } from '../db/pool.js';
import { enqueueSmsTaskInvalidation } from '../sms/task-invalidation.js';

/** SMS task view used by SMPP query_sm / delivery receipts. */
export interface ApiSmsTask {
  id: string; accountId: string | null; state: string; errorCode: string | null; simId: string | null; deviceId: string;
  to: string; body: string; scheduled: boolean; dueAt: number; createdAt: number; updatedAt: number; deliveryReport: boolean;
}
export type SubmitRefusal = 'SIM_UNAVAILABLE' | 'QUEUE_FULL' | 'IDEMPOTENCY_CONFLICT';
export interface ApiSmsSubmit {
  accountId: string; key: string; simId: string; to: string; body: string;
  /** Scheduled delivery time (D21); undefined or past means now. */
  dueAt?: number; expiresAt?: number | null; deliveryReport: boolean; queueLimit: number;
  /** Pre-assigned task id (an SMPP message_id already returned for concatenated parts). */
  taskId?: string;
}

const view = `SELECT t.id,t.origin_ref AS "accountId",t.state,t.error_code AS "errorCode",m.sim_id AS "simId",m.device_id AS "deviceId",
  m.peer AS "to",m.body,t.scheduled,floor(extract(epoch from t.created_at)*1000) AS "dueAt",floor(extract(epoch from m.occurred_at)*1000) AS "createdAt",
  floor(extract(epoch from t.updated_at)*1000) AS "updatedAt",t.delivery_report AS "deliveryReport"
  FROM sms_task t JOIN sms_message m ON m.id=t.sms_message_id`;
const toTask = (r: Record<string, unknown>): ApiSmsTask => ({ ...(r as unknown as ApiSmsTask), dueAt: Number(r.dueAt), createdAt: Number(r.createdAt), updatedAt: Number(r.updatedAt) });
// Counted against the per-SIM limit: due tasks still waiting plus tasks on the phone without a final result (R2).
export const PENDING_ON_SIM = `SELECT count(*)::int AS n FROM sms_task q JOIN sms_message mm ON mm.id=q.sms_message_id
  WHERE mm.sim_id=$1 AND mm.direction='out' AND ((q.state='queued' AND q.created_at<=now()) OR q.state IN ('dispatched','accepted'))`;

/** API (SMPP / SIP MESSAGE) SMS tasks on top of the existing task queue (origin 'api'). */
export class ApiSmsRepository {
  constructor(private readonly pool: pg.Pool) {}

  async submit(input: ApiSmsSubmit): Promise<{ task: ApiSmsTask; created: boolean } | { refused: SubmitRefusal }> {
    const key = 'api:' + input.accountId + ':' + input.key;
    return transaction(this.pool, async c => {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
      const existing = await c.query(view + ' WHERE t.idempotency_key=$1', [key]);
      if (existing.rows[0]) {
        const task = toTask(existing.rows[0]);
        return task.simId === input.simId && task.to === input.to && task.body === input.body ? { task, created: false } : { refused: 'IDEMPOTENCY_CONFLICT' as const };
      }
      const sim = await c.query<{ device_id: string }>(
        `SELECT s.device_id FROM sim s JOIN device d ON d.id=s.device_id AND d.enabled AND d.revoked_at IS NULL
          WHERE s.id=$1 AND s.retired_at IS NULL AND s.state='ready' FOR UPDATE OF s`, [input.simId]);
      const deviceId = sim.rows[0]?.device_id;
      if (!deviceId) return { refused: 'SIM_UNAVAILABLE' as const };
      const due = input.dueAt !== undefined && input.dueAt > Date.now() ? new Date(input.dueAt) : null;
      if (!due && (await c.query<{ n: number }>(PENDING_ON_SIM, [input.simId])).rows[0]!.n >= input.queueLimit) return { refused: 'QUEUE_FULL' as const };
      const msg = 'sms_' + ulid(), task = input.taskId ?? 'tsk_' + ulid();
      await c.query(`INSERT INTO sms_message(id,device_id,sim_id,direction,peer,peer_kind,body,occurred_at) VALUES($1,$2,$3,'out',$4,$5,$6,now())`,
        [msg, deviceId, input.simId, input.to, input.to.startsWith('+') ? 'e164' : 'short', input.body]);
      await c.query(`INSERT INTO sms_task(id,sms_message_id,origin,origin_ref,state,idempotency_key,created_at,scheduled,expires_at,delivery_report)
        VALUES($1,$2,'api',$3,'queued',$4,coalesce($5,now()),$6,$7,$8)`,
        [task, msg, input.accountId, key, due, due !== null, input.expiresAt ? new Date(input.expiresAt) : null, input.deliveryReport]);
      await enqueueSmsTaskInvalidation(c, task);
      return { task: toTask((await c.query(view + ' WHERE t.id=$1', [task])).rows[0]!), created: true };
    });
  }

  async get(id: string): Promise<ApiSmsTask | null> {
    const r = await this.pool.query(view + ' WHERE t.id=$1', [id]);
    return r.rows[0] ? toTask(r.rows[0]) : null;
  }

  /** Cancels a task that has not reached the phone; anything already dispatched is left alone (C08). */
  async cancel(id: string, accountId: string): Promise<'cancelled' | 'not_found' | 'too_late'> {
    return transaction(this.pool, async c => {
      const r = await c.query<{ state: string; origin_ref: string | null }>("SELECT state,origin_ref FROM sms_task WHERE id=$1 AND origin='api' FOR UPDATE", [id]);
      const row = r.rows[0];
      if (!row || row.origin_ref !== accountId) return 'not_found';
      if (row.state !== 'queued') return 'too_late';
      await c.query("UPDATE sms_task SET state='failed',error_code='CANCELLED',local_failure=true,updated_at=now() WHERE id=$1", [id]);
      await enqueueSmsTaskInvalidation(c, id);
      return 'cancelled';
    });
  }

  /** Replaces the text (and optionally the schedule) of a task that is still queued. */
  async replace(id: string, accountId: string, body: string, dueAt?: number): Promise<'replaced' | 'not_found' | 'too_late'> {
    return transaction(this.pool, async c => {
      const r = await c.query<{ state: string; origin_ref: string | null; sms_message_id: string }>(
        "SELECT state,origin_ref,sms_message_id FROM sms_task WHERE id=$1 AND origin='api' FOR UPDATE", [id]);
      const row = r.rows[0];
      if (!row || row.origin_ref !== accountId) return 'not_found';
      if (row.state !== 'queued') return 'too_late';
      await c.query('UPDATE sms_message SET body=$2 WHERE id=$1', [row.sms_message_id, body]);
      if (dueAt !== undefined) {
        const due = dueAt > Date.now() ? new Date(dueAt) : null;
        await c.query('UPDATE sms_task SET created_at=coalesce($2,now()),scheduled=$3,updated_at=now() WHERE id=$1', [id, due, due !== null]);
      } else await c.query('UPDATE sms_task SET updated_at=now() WHERE id=$1', [id]);
      await enqueueSmsTaskInvalidation(c, id);
      return 'replaced';
    });
  }

  /** Devices holding scheduled API tasks that are now due, so the dispatcher can be woken. */
  async dueScheduledDevices(): Promise<string[]> {
    const r = await this.pool.query<{ device_id: string }>(
      `SELECT DISTINCT m.device_id FROM sms_task t JOIN sms_message m ON m.id=t.sms_message_id
        WHERE t.origin='api' AND t.scheduled AND t.state='queued' AND t.created_at<=now() LIMIT 64`);
    return r.rows.map(x => x.device_id);
  }

  /** Final or changed states of API tasks after a point in time, for receipts. */
  async changedSince(sinceMs: number, limit = 200): Promise<ApiSmsTask[]> {
    const r = await this.pool.query(view + ` WHERE t.origin='api' AND t.updated_at>to_timestamp($1/1000.0) ORDER BY t.updated_at,t.id LIMIT $2`, [sinceMs, limit]);
    return r.rows.map(toTask);
  }
}
