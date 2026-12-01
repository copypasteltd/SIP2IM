import { createReadStream } from 'node:fs';
import { stat, unlink } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';

const error = (code: string) => ({ error: { code, message: code, details: null } });
const sessionId = z.string().regex(/^ses_[0-9A-HJKMNP-TV-Z]{26}$/);
const listQuery = z.object({
  from: z.coerce.number().int().nonnegative().optional(), to: z.coerce.number().int().nonnegative().optional(),
  number: z.string().max(32).optional(), cursor: z.string().max(80).optional(), limit: z.coerce.number().int().min(1).max(200).default(50),
}).strict();

/** Call recording management (D25): list, play, download and delete; nothing is deleted automatically. */
export function registerRecordingRoutes(app: FastifyInstance, deps: { authenticate(token: string): Promise<string | null>; pool: pg.Pool; dir: string }): void {
  const root = resolve(deps.dir) + sep;
  const authorized = async (header?: string) => { const t = /^Bearer (.+)$/.exec(header ?? '')?.[1]; return t ? await deps.authenticate(t) : null; };
  app.get('/api/recordings', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!await authorized(req.headers.authorization)) return reply.code(401).send(error('UNAUTHORIZED'));
    const q = listQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send(error('BAD_REQUEST'));
    const where = ['s.recording_path IS NOT NULL'], args: unknown[] = [];
    const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replace('?', '$' + args.length)); };
    if (q.data.from !== undefined) add('s.started_at>=to_timestamp(?/1000.0)', q.data.from);
    if (q.data.to !== undefined) add('s.started_at<to_timestamp(?/1000.0)', q.data.to);
    if (q.data.number) add("s.peer LIKE '%' || ? || '%'", q.data.number.replace(/[%_\\]/g, ''));
    if (q.data.cursor) {
      const [ms, id] = q.data.cursor.split('.');
      if (!/^\d+$/.test(ms ?? '') || !sessionId.safeParse(id).success) return reply.code(400).send(error('BAD_REQUEST'));
      args.push(Number(ms), id); where.push(`(s.started_at,s.id)<(to_timestamp($${args.length - 1}/1000.0),$${args.length})`);
    }
    args.push(q.data.limit + 1);
    const rows = await deps.pool.query<Record<string, unknown>>(
      `SELECT s.id,s.kind,s.platform,s.peer,s.device_id AS "deviceId",d.name AS "deviceName",s.sim_id AS "simId",
         floor(extract(epoch from s.started_at)*1000) AS "startedAt",floor(extract(epoch from s.answered_at)*1000) AS "answeredAt",
         floor(extract(epoch from s.ended_at)*1000) AS "endedAt",s.recording_bytes AS "bytes",s.recording_complete AS "complete",a.name AS "apiAccount"
       FROM call_session s JOIN device d ON d.id=s.device_id LEFT JOIN api_account a ON a.id=s.api_account_id
       WHERE ${where.join(' AND ')} ORDER BY s.started_at DESC,s.id DESC LIMIT $${args.length}`, args);
    const data = rows.rows.slice(0, q.data.limit).map(r => ({ ...r, id: String(r.id), startedAt: Number(r.startedAt), answeredAt: r.answeredAt == null ? null : Number(r.answeredAt),
      endedAt: r.endedAt == null ? null : Number(r.endedAt), bytes: r.bytes == null ? null : Number(r.bytes),
      durationSec: r.bytes == null ? null : Math.max(0, Math.round((Number(r.bytes) - 44) / 64000)) }));
    const last = data.at(-1);
    return { data, nextCursor: rows.rows.length > q.data.limit && last ? last.startedAt + '.' + last.id : null };
  });
  app.get('/api/recordings/:id/audio', async (req, reply) => {
    if (!await authorized(req.headers.authorization)) return reply.code(401).send(error('UNAUTHORIZED'));
    const id = sessionId.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send(error('BAD_REQUEST'));
    const row = (await deps.pool.query<{ p: string | null }>('SELECT recording_path AS p FROM call_session WHERE id=$1', [id.data])).rows[0];
    const path = row?.p ? resolve(row.p) : null;
    if (!path || !path.startsWith(root)) return reply.code(404).send(error('NOT_FOUND'));
    const size = await stat(path).then(s => s.size, () => null);
    if (size === null) return reply.code(404).send(error('NOT_FOUND'));
    return reply.header('Cache-Control', 'no-store').header('Content-Type', 'audio/wav').header('Content-Length', size)
      .header('Content-Disposition', 'attachment; filename="' + id.data + '.wav"').send(createReadStream(path));
  });
  app.post('/api/recordings/delete', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!await authorized(req.headers.authorization)) return reply.code(401).send(error('UNAUTHORIZED'));
    const body = z.object({ ids: z.array(sessionId).min(1).max(200) }).strict().safeParse(req.body);
    if (!body.success) return reply.code(400).send(error('BAD_REQUEST'));
    let deleted = 0;
    for (const id of new Set(body.data.ids)) {
      const row = (await deps.pool.query<{ p: string | null }>('SELECT recording_path AS p FROM call_session WHERE id=$1', [id])).rows[0];
      if (!row?.p) continue;
      const path = resolve(row.p);
      if (path.startsWith(root)) await unlink(path).catch(e => { if ((e as { code?: string }).code !== 'ENOENT') throw e; });
      const r = await deps.pool.query('UPDATE call_session SET recording_path=NULL,recording_deleted_at=now(),updated_at=now() WHERE id=$1 AND recording_path=$2', [id, row.p]);
      deleted += r.rowCount ?? 0;
    }
    return { data: { deleted } };
  });
}
