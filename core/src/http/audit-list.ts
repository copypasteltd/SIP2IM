import {createHash} from 'node:crypto';
import type pg from 'pg';
import {validPgTimestamp} from '../util/cursor.js';

export interface AuditFilters {
  action?:string;
  targetType?:string;
  targetId?:string;
  since?:number;
  until?:number;
}

type Cursor = {time:string;id:string};
function readCursor(encoded:string, scope:string, filtered:boolean):Cursor {
  let value:unknown;
  try {
    if (encoded.length>512 || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error('BAD_CURSOR');
    value=JSON.parse(Buffer.from(encoded,'base64url').toString('utf8'));
  } catch { throw new Error('BAD_CURSOR'); }
  if (!value || typeof value!=='object' || Array.isArray(value)) throw new Error('BAD_CURSOR');
  const {time,id,scope:encodedScope}=value as Record<string,unknown>;
  if (!validPgTimestamp(time) || typeof id!=='string' || !/^aud_[0-9A-HJKMNP-TV-Z]{26}$/.test(id) ||
      (encodedScope!==scope && (filtered || encodedScope!==undefined))) throw new Error('BAD_CURSOR');
  return {time,id};
}

/** Times are UTC epoch milliseconds in a half-open interval. Cursors keep database precision. */
export async function listAudit(pool:pg.Pool,limit:number,encoded?:string,filters:AuditFilters={}):Promise<{data:unknown[];nextCursor:string|null}> {
  const selection=[filters.action??null,filters.targetType??null,filters.targetId??null,filters.since??null,filters.until??null];
  const scope=createHash('sha256').update(JSON.stringify(selection)).digest('base64url');
  const cursor=encoded===undefined?null:readCursor(encoded,scope,selection.some(item=>item!==null));
  const result=await pool.query(`SELECT id,ts::text AS "cursorTime",action,target_type AS "targetType",target_id AS "targetId",detail,ip,extract(epoch from ts)*1000 AS ts
      FROM audit_log
     WHERE ($1::timestamptz IS NULL OR (ts,id)<($1,$2))
       AND ($4::text IS NULL OR action=$4)
       AND ($5::text IS NULL OR target_type=$5)
       AND ($6::text IS NULL OR target_id=$6)
       AND ($7::timestamptz IS NULL OR ts >= $7)
       AND ($8::timestamptz IS NULL OR ts < $8)
     ORDER BY ts DESC,id DESC LIMIT $3`,[cursor?.time??null,cursor?.id??null,limit+1,
    filters.action??null,filters.targetType??null,filters.targetId??null,
    filters.since===undefined?null:new Date(filters.since),filters.until===undefined?null:new Date(filters.until)]);
  const rows=result.rows as Record<string,unknown>[];
  const data=rows.slice(0,limit).map(({cursorTime: _cursorTime,...row})=>({...row,ts:Number(row.ts)}));
  const last=rows[limit-1];
  const nextCursor=rows.length>limit&&last?Buffer.from(JSON.stringify({time:last.cursorTime,id:last.id,scope})).toString('base64url'):null;
  return {data,nextCursor};
}
