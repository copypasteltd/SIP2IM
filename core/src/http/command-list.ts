import type {FastifyInstance} from 'fastify';
import type pg from 'pg';
import {z} from 'zod';
import {validPgTimestamp} from '../util/cursor.js';

const requestIdPattern=/^req_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const querySchema = z.object({
  platform: z.enum(['qq', 'telegram']).optional(),
  kind: z.enum(['call', 'sms']).optional(),
  requestId:z.string().length(30).regex(requestIdPattern).optional(),
  limit: z.string().regex(/^[0-9]+$/).transform(Number).pipe(z.number().int().min(1).max(200)).prefault('50'),
  cursor: z.string().min(1).max(512).optional(),
}).strict();
const failure = (code:string) => ({error:{code,message:code,details:null}});

type Cursor = {time:string; id:string};
function decodeCursor(encoded:string):Cursor {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(encoded) || Buffer.from(encoded,'base64url').toString('base64url') !== encoded) throw new Error();
    const value:unknown = JSON.parse(Buffer.from(encoded,'base64url').toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    const c = value as Record<string,unknown>;
    if (Object.keys(c).length !== 2 || !validPgTimestamp(c.time) || typeof c.id !== 'string' || !requestIdPattern.test(c.id)) throw new Error();
    return {time:c.time,id:c.id};
  } catch { throw new Error('BAD_CURSOR'); }
}

export async function listCommands(pool:pg.Pool, filters:{platform?:'qq'|'telegram';kind?:'call'|'sms';requestId?:string;limit:number;cursor?:string}) {
  const cursor = filters.cursor === undefined ? undefined : decodeCursor(filters.cursor);
  // One snapshot and no row locks: readers do not participate in writer lock ordering.
  const result = await pool.query(`SELECT r.id,r.kind,r.platform,r.paired_user_id AS "pairedUserId",r.raw_text AS "rawText",
    r.from_number AS "fromNumber",r.from_sim_id AS "fromSimId",r.to_number AS "toNumber",r.to_kind AS "toKind",
    r.body,CASE WHEN r.telegram_account_id IS NOT NULL AND r.sms_task_id IS NOT NULL
      THEN COALESCE(task.state,'unknown') ELSE r.state END AS state,r.reject_code AS "rejectCode",r.session_id AS "sessionId",r.sms_task_id AS "smsTaskId",
    to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US') || '+00' AS "cursorTime",floor(extract(epoch from r.created_at)*1000)::double precision AS "createdAt"
    FROM outbound_request r LEFT JOIN sms_task task ON task.id=r.sms_task_id AND task.origin='command' AND task.origin_ref=r.id
      AND r.platform='telegram' AND r.kind='sms' AND r.telegram_account_id IS NOT NULL
    WHERE ($1::text IS NULL OR r.platform=$1) AND ($2::text IS NULL OR r.kind=$2)
      AND ($3::timestamptz IS NULL OR (r.created_at,r.id)<($3::timestamptz,$4::text))
      AND ($6::text IS NULL OR r.id=$6)
    ORDER BY r.created_at DESC,r.id DESC LIMIT $5`,
    [filters.platform ?? null,filters.kind ?? null,cursor?.time ?? null,cursor?.id ?? null,filters.limit+1,filters.requestId??null]);
  const rows = result.rows as Record<string,unknown>[];
  const data = rows.slice(0,filters.limit).map(({cursorTime: _cursorTime,...row}) => row);
  const last = rows[filters.limit-1];
  const nextCursor = rows.length > filters.limit && last
    ? Buffer.from(JSON.stringify({time:last.cursorTime,id:last.id})).toString('base64url') : null;
  // Reply intents and adapter ACKs are not represented as received messages.
  return {data,nextCursor};
}

export function registerCommandList(app:FastifyInstance,pool:pg.Pool,authenticate:(token:string)=>Promise<string|null>):void {
  app.get('/api/commands',async(req,reply)=>{
    reply.header('Cache-Control','no-store');
    const token=/^Bearer (.+)$/.exec(req.headers.authorization??'')?.[1];
    const actor=token?await authenticate(token):null;
    if(!token||!actor)return reply.code(401).send(failure('UNAUTHORIZED'));
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send(failure('BAD_REQUEST'));
    try {
      const page=await listCommands(pool,parsed.data);
      if(await authenticate(token)!==actor)return reply.code(401).send(failure('UNAUTHORIZED'));
      return page;
    }
    catch (error) { if (error instanceof Error && error.message === 'BAD_CURSOR') return reply.code(400).send(failure('BAD_REQUEST')); throw error; }
  });
}
