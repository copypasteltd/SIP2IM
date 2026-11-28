import type pg from 'pg';
import {expect,it,vi} from 'vitest';
import type {SmsCommandAck} from '../src/sms/dispatch.js';
import {sendAuthorizedTelegramSms} from '../src/sms/telegram-command-authority.js';

const original={taskId:'fixture-task',deviceId:'fixture-device',simId:'fixture-sim',slot:0,subId:1,commandId:'fixture-command'};
const scope={accountId:'42',isCurrent:()=>true};
function fixture(paired=true){
  const events:string[]=[];
  let channelLocked=false;
  const query=vi.fn(async(sql:string,_params?:unknown[])=>{
    if(sql.startsWith('SET '))return {rows:[],rowCount:0};
    if(sql==='BEGIN'||sql==='COMMIT'||sql==='ROLLBACK'){
      events.push(sql);
      if(sql!=='BEGIN')channelLocked=false;
      return {command:sql,rows:[],rowCount:0};
    }
    if(sql.startsWith('SELECT state,self_id FROM channel')){
      channelLocked=true;events.push('channel-lock');
      return {rows:[{state:'logged_in',self_id:'42'}],rowCount:1};
    }
    if(sql.startsWith('SELECT id FROM device')||sql.startsWith('SELECT id FROM sim')||sql.startsWith('SELECT t.id FROM sms_task'))return {rows:[{}],rowCount:1};
    if(sql.startsWith('SELECT 1 FROM sms_task'))return {rows:paired?[{}]:[],rowCount:paired?1:0};
    if(sql.startsWith('UPDATE sms_task SET state=')||sql.startsWith('INSERT INTO sms_maintenance_admin_invalidation'))return {rows:[],rowCount:1};
    throw new Error('unexpected fixture SQL');
  });
  const pool={connect:async()=>({query,release:()=>{events.push('release');}})} as unknown as pg.Pool;
  return {pool,events,query,locked:()=>channelLocked};
}

it('writes the captured device command while revocation is serialized but does not hold SQL locks for the ACK',async()=>{
  const f=fixture();
  let ack!: (value:SmsCommandAck)=>void;
  const pending=new Promise<SmsCommandAck>(resolve=>{ack=resolve;});
  const send=vi.fn(()=>{expect(f.locked()).toBe(true);f.events.push('write');return pending;});
  const result=sendAuthorizedTelegramSms(f.pool,original,scope,()=>{},send);
  try{
    await vi.waitFor(()=>expect(f.events.at(-1)).toBe('release'));
    expect(f.events).toEqual(['BEGIN','channel-lock','write','COMMIT','release']);
    expect(send).toHaveBeenCalledOnce();
  }finally{ack({ok:true,error:null});}
  await expect(result).resolves.toEqual({ok:true,error:null});
});

it('does not write the socket for a replaced pairing, and records a local failure rather than a device ACK',async()=>{
  const f=fixture(false),send=vi.fn(async()=>({ok:true,error:null}));
  await expect(sendAuthorizedTelegramSms(f.pool,original,scope,()=>{},send)).rejects.toThrow('Original Telegram pairing');
  expect(send).not.toHaveBeenCalled();
  const failure=f.query.mock.calls.find(([sql])=>sql.startsWith('UPDATE sms_task SET state='));
  expect(failure?.[0]).toContain("error_code='NOT_PAIRED',local_failure=true");
  expect(failure?.[1]).toEqual([original.taskId,'dispatched']);
  expect(f.events.at(-1)).toBe('release');
});
