import type pg from 'pg';
import { ulid } from 'ulid';
import { z } from 'zod';

export interface ApiCallRecordInput {
  accountId?: string | null; accountName?: string | null; attemptedLogin?: string | null;
  protocol: 'smpp' | 'sip'; operation: string; direction: 'in' | 'out';
  sourceIp?: string | null; sourcePort?: number | null; peerNumber?: string | null; simId?: string | null;
  result: 'ok' | 'error'; resultCode?: string | null;
  smsTaskId?: string | null; smsMessageId?: string | null; callSessionId?: string | null;
  durationMs?: number | null; detail?: string | null;
}
export interface ApiCallRecord extends Required<Omit<ApiCallRecordInput, 'direction' | 'protocol' | 'operation' | 'result'>> {
  id: string; occurredAt: number; protocol: 'smpp' | 'sip'; operation: string; direction: 'in' | 'out'; result: 'ok' | 'error';
}

export const recordQuerySchema = z.object({
  from: z.coerce.number().int().nonnegative().optional(),
  to: z.coerce.number().int().nonnegative().optional(),
  accountId: z.string().max(40).optional(),
  protocol: z.enum(['smpp', 'sip']).optional(),
  operation: z.string().max(32).optional(),
  result: z.enum(['ok', 'error']).optional(),
  number: z.string().max(32).optional(),
  cursor: z.string().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
}).strict();
export type RecordQuery = z.infer<typeof recordQuerySchema>;

const clip = (v: string | null | undefined, n: number) => v == null ? null : v.slice(0, n);
const columns = `id,floor(extract(epoch from occurred_at)*1000) AS "occurredAt",account_id AS "accountId",account_name AS "accountName",
  attempted_login AS "attemptedLogin",protocol,operation,direction,source_ip AS "sourceIp",source_port AS "sourcePort",peer_number AS "peerNumber",
  sim_id AS "simId",result,result_code AS "resultCode",sms_task_id AS "smsTaskId",sms_message_id AS "smsMessageId",call_session_id AS "callSessionId",
  duration_ms AS "durationMs",detail`;

/** SIP / SMPP call records (D15). Writes never throw into protocol handling. */
export class ApiCallRecords {
  constructor(private readonly pool: pg.Pool) {}

  async write(input: ApiCallRecordInput): Promise<string | null> {
    const id = 'rec_' + ulid();
    try {
      await this.pool.query(
        `INSERT INTO api_call_record(id,account_id,account_name,attempted_login,protocol,operation,direction,source_ip,source_port,peer_number,sim_id,
          result,result_code,sms_task_id,sms_message_id,call_session_id,duration_ms,detail)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
        [id, input.accountId ?? null, clip(input.accountName, 64), clip(input.attemptedLogin, 64), input.protocol, input.operation.slice(0, 32), input.direction,
          clip(input.sourceIp, 64), input.sourcePort ?? null, clip(input.peerNumber, 32), input.simId ?? null, input.result, clip(input.resultCode, 32),
          input.smsTaskId ?? null, input.smsMessageId ?? null, input.callSessionId ?? null,
          input.durationMs == null ? null : Math.min(2_147_483_647, Math.max(0, Math.round(input.durationMs))), clip(input.detail, 300)]);
      return id;
    } catch { return null; }
  }

  async list(q: RecordQuery): Promise<{ data: ApiCallRecord[]; nextCursor: string | null }> {
    const where: string[] = [], args: unknown[] = [];
    const add = (sql: string, value: unknown) => { args.push(value); where.push(sql.replace('?', '$' + args.length)); };
    if (q.from !== undefined) add('occurred_at>=to_timestamp(?/1000.0)', q.from);
    if (q.to !== undefined) add('occurred_at<to_timestamp(?/1000.0)', q.to);
    if (q.accountId) add('account_id=?', q.accountId);
    if (q.protocol) add('protocol=?', q.protocol);
    if (q.operation) add('operation=?', q.operation);
    if (q.result) add('result=?', q.result);
    if (q.number) add("peer_number LIKE '%' || ? || '%'", q.number.replace(/[%_\\]/g, ''));
    if (q.cursor) {
      const [ms, id] = q.cursor.split('.');
      if (!/^\d+$/.test(ms ?? '') || !/^rec_[0-9A-Z]{26}$/.test(id ?? '')) throw new Error('BAD_CURSOR');
      args.push(Number(ms), id);
      where.push(`(occurred_at,id)<(to_timestamp($${args.length - 1}/1000.0),$${args.length})`);
    }
    args.push(q.limit + 1);
    const rows = await this.pool.query<ApiCallRecord>(
      `SELECT ${columns} FROM api_call_record ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY occurred_at DESC,id DESC LIMIT $${args.length}`, args);
    const data = rows.rows.slice(0, q.limit).map(r => ({ ...r, occurredAt: Number(r.occurredAt) }));
    const last = data.at(-1);
    return { data, nextCursor: rows.rows.length > q.limit && last ? last.occurredAt + '.' + last.id : null };
  }

  async purge(retentionDays: number): Promise<number> {
    const r = await this.pool.query(`DELETE FROM api_call_record WHERE id IN (SELECT id FROM api_call_record
      WHERE occurred_at < clock_timestamp() - make_interval(days => $1) LIMIT 5000)`, [retentionDays]);
    return r.rowCount ?? 0;
  }
}

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  // Neutralize spreadsheet formulas and quote every cell.
  return '"' + (/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""') + '"';
};
export const CSV_COLUMNS = ['occurredAt', 'protocol', 'operation', 'direction', 'accountName', 'attemptedLogin', 'sourceIp', 'sourcePort',
  'peerNumber', 'simId', 'result', 'resultCode', 'smsTaskId', 'smsMessageId', 'callSessionId', 'durationMs', 'detail'] as const;
export function toCsv(rows: ApiCallRecord[]): string {
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of rows) lines.push(CSV_COLUMNS.map(c => c === 'occurredAt' ? csvCell(new Date(r.occurredAt).toISOString()) : csvCell(r[c])).join(','));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
