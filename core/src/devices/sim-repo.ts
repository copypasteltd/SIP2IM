import type pg from 'pg';
import {ulid} from 'ulid';
import {transaction} from '../db/pool.js';
import {normalizeNumber} from '../sms/create.js';

export type SimNumberMatch = { kind:'none' } | { kind:'unique'; simId:string; deviceId:string } | { kind:'ambiguous' };
export interface SimWriteAuthority {actor:string;tokenHash:Buffer;ip:string}
export class SimWriteSessionChanged extends Error {}

async function requireSimWriteSession(client:pg.PoolClient,authority:SimWriteAuthority):Promise<void> {
  const identity=[authority.tokenHash,authority.actor];
  const locked=await client.query('SELECT 1 FROM admin_session WHERE token_hash=$1 AND admin_id=$2 FOR SHARE',identity);
  if(locked.rowCount===0)throw new SimWriteSessionChanged('Administrator session no longer authorizes the SIM write');
  if(locked.rowCount!==1)throw new Error('Could not identify the SIM write session');
  // Check the wall clock after waiting for the SIM and the session locks.
  const live=await client.query('SELECT 1 FROM admin_session WHERE token_hash=$1 AND admin_id=$2 AND expires_at>clock_timestamp()',identity);
  if(live.rowCount===0)throw new SimWriteSessionChanged('Administrator session expired while waiting');
  if(live.rowCount!==1)throw new Error('Could not confirm SIM write authority');
}

const auditFields={'sim.number.update':['number'],'sim.review':['needsReview']} as const;
async function recordSimWriteAudit(client:pg.PoolClient,id:string,authority:SimWriteAuthority,action:keyof typeof auditFields):Promise<void> {
  // Fixed field names only: no new/expected/current number, field value, or token hash.
  const saved=await client.query(
    "INSERT INTO audit_log(id,action,target_type,target_id,detail,ip) VALUES($1,$2,'sim',$3,jsonb_build_object('actor',$4::text,'fields',to_jsonb($5::text[])),$6)",
    ['aud_'+ulid(),action,id,authority.actor,auditFields[action],authority.ip]);
  if(saved.rowCount!==1)throw new Error('SIM write audit was not recorded');
}

export class SimRepository {
  constructor(private readonly pool:pg.Pool){}
  /** Inventory selection only: callers must still check readiness and reacquire the target for dispatch. */
  async matchByNumber(raw: string): Promise<SimNumberMatch> {
    const normalized = normalizeNumber(raw);
    if (!normalized) return {kind:'none'};
    const {rows} = await this.pool.query<{id:string; device_id:string}>(`
      SELECT s.id,s.device_id
        FROM sim_number n JOIN sim s ON s.id=n.sim_id JOIN device d ON d.id=s.device_id
       WHERE n.number=$1 AND n.number_kind=$2 AND s.retired_at IS NULL AND d.revoked_at IS NULL
       ORDER BY s.id LIMIT 2`, [normalized.number,normalized.kind]);
    if (rows.length > 1) return {kind:'ambiguous'};
    const row = rows[0];
    return row ? {kind:'unique',simId:row.id,deviceId:row.device_id} : {kind:'none'};
  }
  async review(id:string,authority:SimWriteAuthority):Promise<boolean>{
    return transaction(this.pool,async c=>{
      await c.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      // Same parent row as the old non-key UPDATE; do not acquire a device/default lock after it.
      const locked=await c.query('SELECT id FROM sim WHERE id=$1 AND retired_at IS NULL FOR NO KEY UPDATE',[id]);
      await requireSimWriteSession(c,authority);
      if(locked.rowCount===0)return false;
      if(locked.rowCount!==1)throw new Error('Could not identify the SIM for review');
      const updated=await c.query('UPDATE sim SET needs_review=false,updated_at=now() WHERE id=$1 AND retired_at IS NULL',[id]);
      if(updated.rowCount===0)return false;
      if(updated.rowCount!==1)throw new Error('SIM review update did not affect exactly one row');
      await recordSimWriteAudit(c,id,authority,'sim.review');
      return true;
    });
  }
  async setNumber(id:string,number:string,kind:'e164'|'short',expectedNumber:string|null|undefined,authority:SimWriteAuthority):Promise<unknown|null>{
    return transaction(this.pool,async c=>{
      await c.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      // Every SIM number writer locks its parent SIM first, including snapshots.
      const r=await c.query('SELECT id,device_id,slot,sub_id,carrier,state,needs_review,last_seen_at FROM sim WHERE id=$1 AND retired_at IS NULL FOR UPDATE',[id]);
      const row=r.rows[0] as {id:string;device_id:string;slot:number;sub_id:number|null;carrier:string|null;state:string;needs_review:boolean;last_seen_at:Date}|undefined;
      const current=row&&expectedNumber!==undefined
        ? await c.query<{number:string}>('SELECT number FROM sim_number WHERE sim_id=$1 FOR UPDATE',[id])
        : undefined;
      await requireSimWriteSession(c,authority);
      if(!row)return null;
      if(current){
        const currentNumber=current.rows[0]?.number??null;
        if(currentNumber!==expectedNumber)return {conflict:true,currentNumber};
      }
      const updated=await c.query(`INSERT INTO sim_number(sim_id,number,number_kind,source) VALUES($1,$2,$3,'manual') ON CONFLICT(sim_id) DO UPDATE SET number=excluded.number,number_kind=excluded.number_kind,source='manual',updated_at=now()`,[id,number,kind]);
      if(updated.rowCount!==1)throw new Error('Manual SIM number update did not affect exactly one row');
      await recordSimWriteAudit(c,id,authority,'sim.number.update');
      return {id:row.id,deviceId:row.device_id,slot:row.slot,subId:row.sub_id,carrier:row.carrier,state:row.state,number,numberKind:kind,numberSource:'manual',needsReview:row.needs_review,lastSeenAt:row.last_seen_at.getTime()};
    });
  }
}
