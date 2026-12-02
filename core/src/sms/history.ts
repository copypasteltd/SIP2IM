import type pg from 'pg';
import {validPgTimestamp} from '../util/cursor.js';
import {projectSmsForwardResult} from '../channels/sms-forward-results.js';
import {readEmailForwardProjection} from '../email/repo.js';

// Accept PostgreSQL's timestamp text and ISO UTC cursors while retaining the original precision.
const validCursorTime=(value:unknown):value is string => typeof value==='string' && validPgTimestamp(value.endsWith('Z') ? value.slice(0,-1)+'+00' : value);
// `to` includes the complete millisecond shown in occurredAt; `toExclusive` remains an exact boundary.
export interface SmsFilters {deviceId?:string;simId?:string;peer?:string;from?:number;to?:number;toExclusive?:number;cursor?:string;limit:number}
export interface SmsThreadIdentity {deviceId:string;simId:string|null;peer:string}
type ThreadCursor = SmsThreadIdentity & {time:string};

// Existing keys join the tuple with two colons. Null SIM has an empty segment;
// the peer is the entire remaining text (including any further colons).
export function parseSmsThreadKey(key:string):SmsThreadIdentity|null {
  if(key.length>65_794 || key.includes('\0')) return null;
  const first=key.indexOf(':');
  const second=key.indexOf(':',first+1);
  if(first<1 || second<0) return null;
  const deviceId=key.slice(0,first), simId=key.slice(first+1,second), peer=key.slice(second+1);
  if(!/^[A-Za-z0-9_-]{1,128}$/.test(deviceId) || (simId && (simId==='null' || !/^[A-Za-z0-9_-]{1,128}$/.test(simId))) || peer.length>65_536) return null;
  return {deviceId,simId:simId||null,peer};
}

// These labels describe retained metadata at read time, not observations at message time.
// A SIM referenced by a row for another device cannot contribute attribution.
const threadAttribution=`
  CASE WHEN d.id IS NULL THEN NULL ELSE json_build_object('id',d.id,'name',d.name,'revoked',d.revoked_at IS NOT NULL) END AS device,
  CASE WHEN s.id IS NULL THEN NULL ELSE json_build_object('id',s.id,'deviceId',s.device_id,'slot',s.slot,'number',n.number,'retired',s.retired_at IS NOT NULL) END AS sim`;
const threadAttributionJoins=`
  LEFT JOIN device d ON d.id=page."deviceId"
  LEFT JOIN sim s ON s.id=page."simId" AND s.device_id=page."deviceId"
  LEFT JOIN sim_number n ON n.sim_id=s.id`;
const threadOrder=`"cursorTime"::timestamptz DESC,"deviceId" DESC,COALESCE("simId",'') DESC,peer DESC`;
const threadPreview=`device_id AS "deviceId",sim_id AS "simId",peer,peer_kind AS "peerKind",body AS "lastBody",direction AS "lastDirection",
  floor(extract(epoch from occurred_at)*1000) AS "lastAt"`;

function projectThread(row:Record<string,unknown>) {
  return {...row,cursorTime:undefined,key:[row.deviceId,row.simId,row.peer].join(':'),lastAt:Number(row.lastAt)};
}

export class SmsHistory {
  constructor(private readonly pool:pg.Pool) {}

  async list(f:SmsFilters):Promise<{data:unknown[];nextCursor:string|null}> {
    let cursor:{time:string;id:string}|null=null;
    if(f.cursor){
      try{cursor=JSON.parse(Buffer.from(f.cursor,'base64url').toString('utf8')) as {time:string;id:string};}catch{throw new Error('BAD_CURSOR');}
      if(!cursor||!validCursorTime(cursor.time)||typeof cursor.id!=='string'||cursor.id.length>100)throw new Error('BAD_CURSOR');
    }
    const r=await this.pool.query(`SELECT m.id,(to_char(m.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US') || '+00') AS "cursorTime",
      m.device_id AS "deviceId",m.sim_id AS "simId",m.direction,m.peer,m.peer_kind AS "peerKind",m.body,m.parts,
      floor(extract(epoch from m.occurred_at)*1000) AS "occurredAt",
      (SELECT n.state FROM telegram_notification n WHERE n.sms_message_id=m.id AND n.kind='sms') AS "telegramForwardState",
      m.qq_forward_result AS "qqForwardResult",m.telegram_forward_result AS "telegramForwardResult",m.email_forward_result AS "emailForwardResult",
      CASE WHEN t.id IS NULL THEN NULL ELSE json_build_object('id',t.id,'state',t.state,'errorCode',t.error_code,'origin',t.origin,'updatedAt',floor(extract(epoch from t.updated_at)*1000)) END AS task
      FROM sms_message m LEFT JOIN LATERAL (SELECT * FROM sms_task WHERE sms_message_id=m.id ORDER BY created_at,id LIMIT 1) t ON true
      WHERE ($1::text IS NULL OR m.device_id=$1) AND ($2::text IS NULL OR ($2='null' AND m.sim_id IS NULL) OR ($2<>'null' AND m.sim_id=$2))
      AND ($3::text IS NULL OR m.peer=$3) AND ($4::timestamptz IS NULL OR m.occurred_at >= $4)
      AND ($5::timestamptz IS NULL OR m.occurred_at < $5::timestamptz + interval '1 millisecond') AND ($9::timestamptz IS NULL OR m.occurred_at < $9)
      AND ($6::timestamptz IS NULL OR (m.occurred_at,m.id)<($6,$7)) ORDER BY m.occurred_at DESC,m.id DESC LIMIT $8`,
      [f.deviceId??null,f.simId??null,f.peer??null,f.from===undefined?null:new Date(f.from),f.to===undefined?null:new Date(f.to),cursor?.time??null,cursor?.id??null,f.limit+1,f.toExclusive===undefined?null:new Date(f.toExclusive)]);
    const rows=r.rows as Record<string,unknown>[];
    const data=rows.slice(0,f.limit).map(row=>{
      const {qqForwardResult,telegramForwardResult,emailForwardResult,...message}=row;
      return {...message,cursorTime:undefined,occurredAt:Number(row.occurredAt),forwarding:{
        qq:projectSmsForwardResult(qqForwardResult),telegram:projectSmsForwardResult(telegramForwardResult),email:readEmailForwardProjection(emailForwardResult)}};
    });
    const last=rows[f.limit-1];
    return {data,nextCursor:rows.length>f.limit&&last?Buffer.from(JSON.stringify({time:last.cursorTime,id:last.id})).toString('base64url'):null};
  }

  async findThread({deviceId,simId,peer}:SmsThreadIdentity):Promise<unknown|null> {
    const simFilter=simId===null?'sim_id IS NULL':'sim_id=$3';
    // Read just the newest row for this exact tuple, independently of thread-list pages.
    const r=await this.pool.query(`SELECT page.*,${threadAttribution} FROM (
      SELECT ${threadPreview} FROM sms_message WHERE device_id=$1 AND peer=$2 AND ${simFilter}
      ORDER BY occurred_at DESC,id DESC LIMIT 1
    ) page ${threadAttributionJoins}`,simId===null?[deviceId,peer]:[deviceId,peer,simId]);
    const row=r.rows[0] as Record<string,unknown>|undefined;
    return row?projectThread(row):null;
  }

  async threads(deviceId:string|undefined,limit:number,cursor?:string):Promise<{data:unknown[];nextCursor:string|null}> {
    let decoded:ThreadCursor|null=null;
    if(cursor){
      try{decoded=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8')) as ThreadCursor;}catch{throw new Error('BAD_CURSOR');}
      if(!decoded||typeof decoded.deviceId!=='string'||(decoded.simId!==null&&typeof decoded.simId!=='string')||typeof decoded.peer!=='string'||!validCursorTime(decoded.time))throw new Error('BAD_CURSOR');
    }
    const r=await this.pool.query(`WITH threads AS (
      SELECT DISTINCT ON (device_id,sim_id,peer) ${threadPreview},
        (to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US') || '+00') AS "cursorTime",
        count(*) OVER (PARTITION BY device_id,sim_id,peer)::int AS count
      FROM sms_message WHERE ($1::text IS NULL OR device_id=$1)
      ORDER BY device_id,sim_id,peer,occurred_at DESC,id DESC
    ), page AS (
      SELECT * FROM threads WHERE ($2::text IS NULL OR ("cursorTime"::timestamptz,"deviceId",COALESCE("simId",''),peer)<($6::timestamptz,$2,COALESCE($3,''),$4))
      ORDER BY ${threadOrder} LIMIT $5
    ) SELECT page.*,${threadAttribution} FROM page ${threadAttributionJoins} ORDER BY ${threadOrder}`,
      [deviceId??null,decoded?.deviceId??null,decoded?.simId??null,decoded?.peer??null,limit+1,decoded?.time??null]);
    const rows=r.rows as Record<string,unknown>[];
    const data=rows.slice(0,limit).map(projectThread);
    const last=rows[limit-1];
    return {data,nextCursor:rows.length>limit&&last?Buffer.from(JSON.stringify({deviceId:last.deviceId,simId:last.simId,peer:last.peer,time:last.cursorTime})).toString('base64url'):null};
  }
}
