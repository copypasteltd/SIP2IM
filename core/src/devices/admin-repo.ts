import type pg from 'pg';
import {ulid} from 'ulid';
import {transaction} from '../db/pool.js';
import {revokeBoundDevice,type DeviceRevocation,type DeviceRevokeAuthority} from './device-revocation.js';
import {validPgTimestamp} from '../util/cursor.js';
import {DeviceRenameSessionChanged,type DevicePatch,type DeviceRenameAuthority} from './admin-operations.js';

async function requireRenameSession(client:pg.PoolClient,authority:DeviceRenameAuthority):Promise<void> {
  const identity=[authority.tokenHash,authority.actor];
  const locked=await client.query('SELECT 1 FROM admin_session WHERE token_hash=$1 AND admin_id=$2 FOR SHARE',identity);
  if (locked.rowCount===0) throw new DeviceRenameSessionChanged('Administrator session no longer authorizes the rename');
  if (locked.rowCount!==1) throw new Error('Could not identify the device rename session');
  // Waiting on either lock can consume the remaining session lifetime.
  const live=await client.query('SELECT 1 FROM admin_session WHERE token_hash=$1 AND admin_id=$2 AND expires_at>clock_timestamp()',identity);
  if (live.rowCount===0) throw new DeviceRenameSessionChanged('Administrator session expired while waiting');
  if (live.rowCount!==1) throw new Error('Could not confirm device rename authority');
}

async function recordRenameAudit(client:pg.PoolClient,id:string,authority:DeviceRenameAuthority,patch:DevicePatch):Promise<void> {
  // One record also accounts for any non-name fields in this same successful PATCH.
  const fields=(['callEnabled','defaultSimId','enabled','name'] as const).filter(field=>patch[field]!==undefined);
  const saved=await client.query(
    "INSERT INTO audit_log(id,action,target_type,target_id,detail,ip) VALUES($1,'device.update','device',$2,jsonb_build_object('actor',$3::text,'fields',to_jsonb($4::text[])),$5)",
    ['aud_'+ulid(),id,authority.actor,fields,authority.ip]);
  if (saved.rowCount!==1) throw new Error('Device rename audit was not recorded');
}

export class DeviceAdminRepository { constructor(private readonly pool:pg.Pool) {} async list(filters?:{online?:boolean;q?:string;limit:number;time?:string;id?:string;deviceId?:string}):Promise<unknown[]> { const r=await this.pool.query(`SELECT d.id,d.created_at::text AS "cursorTime",d.name,d.enabled,d.paused,d.call_enabled AS "callEnabled",d.online,floor(extract(epoch from d.last_seen_at)*1000) AS "lastSeenAt",d.manufacturer,d.model,d.api_level AS "apiLevel",CASE WHEN d.capability_observed_at BETWEEN now()-interval '2 hours' AND now() THEN d.capability_level ELSE NULL END AS "capabilityLevel",d.apk_version AS "apkVersion",d.default_sim_id AS "defaultSimId",EXISTS(SELECT 1 FROM call_session c WHERE c.device_id=d.id AND c.state<>'ended') AS "inCall",COALESCE((SELECT json_agg(json_build_object('id',s.id,'deviceId',s.device_id,'slot',s.slot,'subId',s.sub_id,'carrier',s.carrier,'state',CASE WHEN s.last_seen_at BETWEEN now()-interval '2 hours' AND now() THEN s.state ELSE 'unknown' END,'number',n.number,'numberKind',COALESCE(n.number_kind,'unknown'),'numberSource',n.source,'needsReview',s.needs_review,'lastSeenAt',floor(extract(epoch from s.last_seen_at)*1000)) ORDER BY s.slot) FROM sim s LEFT JOIN sim_number n ON n.sim_id=s.id WHERE s.device_id=d.id AND s.retired_at IS NULL),'[]'::json) AS sims FROM device d WHERE d.revoked_at IS NULL AND ($6::text IS NULL OR d.id=$6) AND ($1::boolean IS NULL OR d.online=$1) AND ($2::text IS NULL OR strpos(lower(d.name),lower($2))>0) AND ($3::timestamptz IS NULL OR (d.created_at,d.id)<($3,$4)) ORDER BY d.created_at DESC,d.id DESC LIMIT $5`,[filters?.online??null,filters?.q??null,filters?.time??null,filters?.id??null,filters?filters.limit+1:null,filters?.deviceId??null]); const ids=(r.rows as {id:string}[]).map(x=>x.id);const statuses=ids.length?await this.pool.query('SELECT device_id,field,value,observed_at,received_at,ttl_sec FROM device_status WHERE device_id=ANY($1) AND field=ANY($2)',[ids,['battery','charging','network','signalDbm','shizuku']]):{rows:[]}; return r.rows.map((row:Record<string,unknown>)=>{const status:Record<string,unknown>={};for(const field of ['battery','charging','network','signalDbm','shizuku']){const v=(statuses.rows as {device_id:string;field:string;value:unknown;observed_at:Date;received_at:Date;ttl_sec:number}[]).find(x=>x.device_id===row.id&&x.field===field);const at=v?.observed_at.getTime()??null;status[field]={value:v?.value??null,observedAt:at,stale:at===null||at>(v?.received_at.getTime()??0)||at>Date.now()||Date.now()>at+(v?.ttl_sec??0)*1000};}return {...row,lastSeenAt:row.lastSeenAt===null?null:Number(row.lastSeenAt),status};});} async get(id:string):Promise<Record<string,unknown>|null>{const rows=await this.list({limit:1,deviceId:id});return (rows[0] as Record<string,unknown>|undefined)??null;} async page(filters:{online?:boolean;q?:string;limit:number;cursor?:string}):Promise<{data:unknown[];nextCursor:string|null}>{let cursor:{time:string;id:string}|undefined;if(filters.cursor){try{cursor=JSON.parse(Buffer.from(filters.cursor,'base64url').toString('utf8')) as {time:string;id:string};}catch{throw new Error('BAD_CURSOR');}if(!cursor||!validPgTimestamp(cursor.time)||typeof cursor.id!=='string'||!/^dev_[0-9A-HJKMNP-TV-Z]{26}$/.test(cursor.id))throw new Error('BAD_CURSOR');}const rows=await this.list({...filters,time:cursor?.time,id:cursor?.id}) as {id:string;cursorTime:string}[];const selected=rows.slice(0,filters.limit);const last=selected.at(-1);return {data:selected.map(d=>({...d,cursorTime:undefined})),nextCursor:rows.length>filters.limit&&last?Buffer.from(JSON.stringify({time:last.cursorTime,id:last.id})).toString('base64url'):null};}
 async update(id:string,patch:DevicePatch,authority?:DeviceRenameAuthority):Promise<boolean|'conflict'|{id:string;name:string}> {
   const {name,expectedName,defaultSimId}=patch;
   if (expectedName!==undefined && (name===undefined || patch.enabled!==undefined || patch.callEnabled!==undefined || defaultSimId!==undefined)) {
     throw new Error('Invalid conditional device rename');
   }
   const update = async (client: Pick<pg.PoolClient, 'query'>) => {
     const result=await client.query(`UPDATE device SET name=COALESCE($2,name),enabled=COALESCE($3,enabled),online=CASE WHEN $3::boolean=false THEN false ELSE online END,call_enabled=COALESCE($4,call_enabled),default_sim_id=CASE WHEN $5 THEN $6 ELSE default_sim_id END,updated_at=now() WHERE id=$1 AND revoked_at IS NULL AND (NOT $5 OR $6::text IS NULL OR EXISTS(SELECT 1 FROM sim WHERE sim.id=$6 AND sim.device_id=device.id AND sim.retired_at IS NULL))`,[id,name??null,patch.enabled??null,patch.callEnabled??null,defaultSimId!==undefined,defaultSimId??null]);
     if (name!==undefined && result.rowCount!==0 && result.rowCount!==1) throw new Error('Invalid device update result');
     return result.rowCount===1;
   };
   if (name!==undefined) {
     if (!authority) throw new Error('Device rename authority required');
     return transaction(this.pool,async client=>{
       // Take the device lock before the session, matching the settings/device lock order.
       // A mixed DEFAULT SIM write must check the SIM in a fresh statement after this lock.
       await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
       const current=await client.query<{name:string}>('SELECT name FROM device WHERE id=$1 AND revoked_at IS NULL FOR UPDATE',[id]);
       await requireRenameSession(client,authority);
       if (current.rowCount!==1) return false;
       if (expectedName!==undefined && current.rows[0]!.name!==expectedName) return 'conflict' as const;

       let changed: true|{id:string;name:string}=true;
       if (expectedName===undefined) {
         if (!await update(client)) return false;
       } else {
         const result=await client.query<{id:string;name:string}>(
           'UPDATE device SET name=$2,updated_at=now() WHERE id=$1 AND revoked_at IS NULL RETURNING id,name',[id,name]);
         if (result.rowCount===0) return false;
         const row=result.rows[0];
         if (result.rowCount!==1 || row?.id!==id) throw new Error('Invalid device rename result');
         changed=row;
       }
       await recordRenameAudit(client,id,authority,patch);
       return changed;
     });
   }
   if (defaultSimId===undefined) return update(this.pool);
   // Match snapshot order: lock the device first, then evaluate the SIM in a fresh statement.
   return transaction(this.pool,async client=>{
     await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
     const current=await client.query('SELECT id FROM device WHERE id=$1 AND revoked_at IS NULL FOR UPDATE',[id]);
     return current.rowCount===1 ? update(client) : false;
   });
 }
 async revoke(id:string,authority:DeviceRevokeAuthority,assertAdmission?:()=>void):Promise<DeviceRevocation>{
   return revokeBoundDevice(this.pool,id,authority,assertAdmission);
 }
}
