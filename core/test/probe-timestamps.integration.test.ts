import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import pg from 'pg';
import {expect,it} from 'vitest';
import {migrate} from '../src/db/migrate.js';
import {DeviceEvents} from '../src/devices/events.js';
import {MAX_PROBE_CLOCK_SKEW_MS,permissionsStatusSql,probeStatusParameters,probeStatusSql} from '../src/devices/probe-timestamps.js';
import {assessSmsPermissions} from '../src/devices/sms-permissions.js';

// Explicit opt-in: synthetic fixtures in a dedicated loopback database only.
// Migrations are idempotent; this test never drops or edits existing fixtures.
const text=process.env.VOIPGW_TEST_DATABASE_URL;
it.skipIf(process.env.VOIPGW_TEST_PROBE_TIMESTAMPS!=='1'||!text)('bounds probe and permission clocks using original receipts on real PostgreSQL',async()=>{
 const url=new URL(text!);if(!['postgres:','postgresql:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||!new RegExp('^/(?:voipgw_test_|sip2im_015_test_)[a-z0-9_]+$').test(url.pathname)||url.search||url.hash)throw Error('Dedicated loopback timestamp test database required');
 const pool=new pg.Pool({connectionString:text,max:4,connectionTimeoutMillis:5000,statement_timeout:10000});
 const prefix='clock_'+randomUUID().replaceAll('-',''),base=Date.parse('2026-01-10T12:00:00Z'),allow=[{name:'SEND_SMS',granted:true},{name:'RECEIVE_SMS',granted:true}],deny=[{name:'SEND_SMS',granted:true},{name:'RECEIVE_SMS',granted:false}];let index=0;
 const newDevice=async()=>{const id=prefix+'_'+index++;await pool.query('INSERT INTO device(id,name) VALUES($1,$2)',[id,'Synthetic clock fixture']);return id;};
 const stored=async(device:string,raw:number,snapshot=raw,receipt=base,permissions=allow)=>{const id=prefix+'_evt_'+index++,value={result:'ok',probedAt:raw,detail:null},payload={sims:[],capabilityLevel:'L1',probes:{smsReceive:value},permissions};await pool.query("INSERT INTO device_event(id,device_id,type,payload,device_ts,received_at) VALUES($1,$2,'status.snapshot',$3,$4,$5)",[id,device,JSON.stringify(payload),new Date(snapshot),new Date(receipt)]);return {id,value,payload,snapshot};};
 const project=async(device:string,event:Awaited<ReturnType<typeof stored>>,ingress=base)=>{const args=probeStatusParameters(device,'smsReceive',event.value,event.snapshot,event.id,ingress);return args?await pool.query(probeStatusSql,args):null;};
 const status=async(device:string,field='probe.smsReceive')=>(await pool.query('SELECT value,observed_at,received_at,ttl_sec FROM device_status WHERE device_id=$1 AND field=$2',[device,field])).rows[0];
 const permission=async(device:string,event:Awaited<ReturnType<typeof stored>>,ingress=base)=>pool.query(permissionsStatusSql,[device,JSON.stringify(event.payload.permissions),new Date(event.snapshot),event.id,new Date(ingress),MAX_PROBE_CLOCK_SKEW_MS]);
 try{
  expect((await pool.query('SELECT current_database() AS name')).rows[0]?.name).toBe(decodeURIComponent(url.pathname.slice(1)));await migrate(pool,resolve('migrations'));
  await pool.query("INSERT INTO sms_message(id,device_id,direction,peer,peer_kind,body,event_id,occurred_at) VALUES($1,$2,'in','synthetic','unknown','historical fixture',$3,$4)",[prefix+'_sms',await newDevice(),prefix+'_sms_evt',new Date(base)]);const smsBefore=(await pool.query('SELECT * FROM sms_message WHERE id=$1',[prefix+'_sms'])).rows;
  for(const skew of [0,783,5000,5001]){const device=await newDevice(),event=await stored(device,base+skew);expect((await project(device,event))?.rowCount).toBe(skew<=5000?1:0);expect((await permission(device,event)).rowCount).toBe(skew<=5000?1:0);const row=await status(device);if(skew<=5000){expect(row.value.probedAt).toBe(base+skew);expect(row.observed_at.getTime()).toBe(base);expect(row.received_at.getTime()).toBe(base);const p=await status(device,'permissions');expect(assessSmsPermissions({value:p.value,observedAt:p.observed_at,receivedAt:p.received_at,ttlSec:p.ttl_sec},base)).toBe('granted');}else expect(row).toBeUndefined();expect((await pool.query('SELECT payload,device_ts FROM device_event WHERE id=$1',[event.id])).rows[0]).toEqual({payload:event.payload,device_ts:new Date(base+skew)});}
  const device=await newDevice(),first=await stored(device,base+783);await project(device,first);const original=await status(device);
  const cached=await stored(device,base+783,base+10000,base+10000);expect((await project(device,cached,base+10000))?.rowCount).toBe(0);expect(await status(device)).toEqual(original);
  const newer=await stored(device,base+1000);newer.value.result='fail';expect((await project(device,newer))?.rowCount).toBe(1);expect((await status(device)).value.result).toBe('fail');expect((await status(device)).observed_at.getTime()).toBe(base);
  expect((await project(device,first,base+20000))?.rowCount).toBe(0);
  const backwards=await stored(device,base+2000,base+2000,base-100);expect((await project(device,backwards,base-100))?.rowCount).toBe(0);
  for(const [raw,snapshot,receipt,ingress,accepted] of [[base-8*86400000,base,base,base,true],[base+500,base+499,base,base,false],[base-1,base+300001,base,base,false],[base+6000,base+6000,base+10000,base,false]]){const d=await newDevice(),e=await stored(d,raw as number,snapshot as number,receipt as number);expect((await project(d,e,ingress as number))?.rowCount).toBe(accepted?1:0);if(accepted)expect((await status(d)).observed_at.getTime()).toBe(raw);}
  for(const observed of [base+86400000,base-1000]){const d=await newDevice();await pool.query("INSERT INTO device_status(device_id,field,value,observed_at,received_at,ttl_sec) VALUES($1,'probe.smsReceive',$2,$3,$4,604800)",[d,JSON.stringify({result:'ok',probedAt:base+86400000}),new Date(observed),new Date(base-1000)]);const e=await stored(d,base-2000,base);await project(d,e);expect((await status(d)).value.probedAt).toBe(base-2000);}
  const pdev=await newDevice(),pfirst=await stored(pdev,base+500,base+500);await permission(pdev,pfirst);const pdeny=await stored(pdev,base+783,base+783,base,deny);expect((await permission(pdev,pdeny)).rowCount).toBe(1);let p=await status(pdev,'permissions');expect(p.observed_at.getTime()).toBe(base);expect(assessSmsPermissions({value:p.value,observedAt:p.observed_at,receivedAt:p.received_at,ttlSec:p.ttl_sec},base)).toBe('missing');const ptie=await stored(pdev,base+783,base+783);expect((await permission(pdev,ptie)).rowCount).toBe(0);expect((await status(pdev,'permissions')).value).toEqual(deny);
  const poison=await newDevice();await stored(poison,base+240000,base+240000);const corrected=await stored(poison,base+1000,base+1000,base,deny);expect((await permission(poison,corrected)).rowCount).toBe(1);expect((await status(poison,'permissions')).value).toEqual(deny);
  const duplicateDevice=await newDevice(),service=new DeviceEvents(pool),ts=Date.now()+783,event={id:prefix+'_live',type:'status.snapshot',ts,payload:{sims:[],capabilityLevel:'L1',probes:{smsReceive:{result:'ok',probedAt:ts,detail:null}},permissions:allow}};expect(await service.handle(duplicateDevice,event)).toBe('inserted');const before=await status(duplicateDevice);expect(await service.handle(duplicateDevice,event)).toBe('duplicate');expect(await status(duplicateDevice)).toEqual(before);
  const precise=(await pool.query("SELECT s.observed_at<=e.received_at AS safe,s.received_at=e.received_at AS anchored FROM device_status s JOIN device_event e ON e.id=$2 WHERE s.device_id=$1 AND s.field='probe.smsReceive'",[duplicateDevice,event.id])).rows[0];expect(precise).toEqual({safe:true,anchored:true});
  expect((await pool.query('SELECT * FROM sms_message WHERE id=$1',[prefix+'_sms'])).rows).toEqual(smsBefore);
 }finally{await pool.end();}
},60000);
