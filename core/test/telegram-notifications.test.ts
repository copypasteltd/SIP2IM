import type pg from 'pg';
import {expect,it,vi} from 'vitest';
import type {AdapterAck} from '../src/channels/adapter-manager.js';
import {TelegramNotifications} from '../src/channels/telegram-notifications.js';

type Kind='sms'|'alert';
const epoch='00000000-0000-4000-8000-000000000001';
const now='2026-01-01 00:00:00.123456+00';
const alertId='alr_'+'0'.repeat(26);
function fixture(kind:Kind,options:{consent?:boolean;samePair?:boolean;ack?:Promise<AdapterAck>;loseSendCommit?:boolean;invalidAlertText?:boolean}={}){
  const order:string[]=[];
  let locked=false,claimed=false,afterClaim=false,handedOff=false;
  const result=(...rows:Record<string,unknown>[])=>({rows,rowCount:rows.length});
  const query=vi.fn(async(sql:string,_args:unknown[]=[])=>{
    const statement=sql.trim();
    if(statement.startsWith('SET '))return result();
    if(['BEGIN','COMMIT','ROLLBACK'].includes(statement)){
      if(statement==='BEGIN')handedOff=false;
      else locked=false;
      if(statement==='COMMIT'&&handedOff&&options.loseSendCommit)throw new Error('fixture commit reply lost');
      return {command:statement,...result()};
    }
    if(statement.startsWith('SELECT state,self_id FROM channel')){locked=true;return result({state:'logged_in',self_id:'42'});}
    if(statement.startsWith('SELECT id,platform_user_id'))return result({id:afterClaim&&options.samePair===false?'replacement':'original',userId:'9'});
    if(statement.startsWith('UPDATE telegram_notification n')){
      if(claimed)return result();
      claimed=true;afterClaim=true;return result({id:'3',paired_user_id:'original'});
    }
    if(statement.startsWith('SELECT sms_message_id,alert_id'))return result({sms_message_id:kind==='sms'?'sms-fixture':null,
      alert_id:kind==='alert'?alertId:null,ordinal:1,policy_epoch:kind==='sms'?epoch:null,
      text:kind==='alert'?(options.invalidAlertText?'unapproved fixture data':'Device offline. ['+alertId+']'):null});
    if(statement.startsWith('SELECT 1 FROM sms_message'))return result({});
    if(statement.startsWith('SELECT 1 FROM setting'))return options.consent===false?result():result({});
    if(statement.startsWith('SELECT m.peer AS sender'))return result({sender:'fixture',body:'body *literal*',deviceName:'fixture-device',simSlot:null,locale:'en'});
    if(statement.startsWith('SELECT a.type FROM alert'))return result({type:'device_offline'});
    if(statement.startsWith('SELECT CASE')&&statement.includes("key='alert_push_interval_sec'"))return result({seconds:1800});
    if(statement.startsWith('UPDATE telegram_notification'))return result({alert_id:kind==='alert'?alertId:null,settled:now});
    if(statement.startsWith('UPDATE alert SET pushed_at'))return result({});
    if(statement.startsWith('UPDATE sms_message m SET telegram_forward_result'))return result({});
    throw new Error('Unexpected notification fixture query');
  });
  const release=vi.fn(()=>{order.push('release');});
  const pool={connect:async()=>({query,release})} as unknown as pg.Pool;
  const publish=vi.fn(async(_kind:Kind)=>{});
  const send=vi.fn((userId:string,text:string,admit:()=>void)=>{
    admit();expect(locked).toBe(true);expect(userId).toBe('9');expect(text.length).toBeGreaterThan(0);
    handedOff=true;order.push('send');
    return options.ack??Promise.resolve({ok:true,refId:'fixture',error:null});
  });
  const worker=new TelegramNotifications(pool,{accountId:'42',sms:kind==='sms',alert:kind==='alert',
    capture:()=>({accountId:'42',isCurrent:()=>true,send}),admit:()=>{},assertOwnership:()=>{},publish});
  const states=()=>query.mock.calls.filter(([sql])=>sql.includes('state=$5')).map(([,args])=>args?.[4]);
  return {worker,query,publish,send,states,order};
}

it('releases the send transaction before waiting for the adapter ACK',async()=>{
  let resolveAck!:(ack:AdapterAck)=>void;
  const f=fixture('sms',{ack:new Promise(resolve=>{resolveAck=resolve;})});
  const dispatched=f.worker.flush('sms');
  try{
    await vi.waitFor(()=>expect(f.order).toEqual(['release','send','release']));
    expect(f.states()).toEqual([]);
    expect(f.send.mock.calls[0]?.[1]).toContain('body *literal*');
  }finally{resolveAck({ok:true,refId:'fixture',error:null});}
  await dispatched;
  expect(f.states()).toEqual(['accepted']);
  expect(f.publish).toHaveBeenCalledWith('sms');
});

it('does not look up SMS content or write to Telegram after consent has changed',async()=>{
  const f=fixture('sms',{consent:false});await f.worker.flush('sms');
  expect(f.send).not.toHaveBeenCalled();
  expect(f.query.mock.calls.some(([sql])=>sql.includes('m.peer AS sender'))).toBe(false);
  expect(f.states()).toEqual(['suppressed']);
});

it('does not send stored alert text outside the original category templates',async()=>{
  const f=fixture('alert',{invalidAlertText:true});await f.worker.flush('alert');
  expect(f.send).not.toHaveBeenCalled();expect(f.states()).toEqual(['suppressed']);
});

it('does not transfer a claimed alert to a replacement pairing',async()=>{
  const f=fixture('alert',{samePair:false});await f.worker.flush('alert');
  expect(f.send).not.toHaveBeenCalled();
  expect(f.states()).toEqual(['suppressed']);
  expect(f.query.mock.calls.some(([sql])=>sql.startsWith('UPDATE alert'))).toBe(false);
});

it('does not repeat a notification with an uncertain ACK, or advance its alert cadence',async()=>{
  const f=fixture('alert',{ack:Promise.resolve({ok:false,refId:'fixture',error:'TIMEOUT_UNKNOWN'})});
  await f.worker.flush('alert');await f.worker.flush('alert');
  expect(f.send).toHaveBeenCalledOnce();expect(f.states()).toEqual(['unknown']);
  expect(f.query.mock.calls.some(([sql])=>sql.startsWith('UPDATE alert'))).toBe(false);
});

it('does not repeat a handed-off alert when its post-write transaction outcome is unknown',async()=>{
  const f=fixture('alert',{loseSendCommit:true});
  await f.worker.flush('alert');await f.worker.flush('alert');
  expect(f.send).toHaveBeenCalledOnce();expect(f.states()).toEqual(['unknown']);
  expect(f.query.mock.calls.some(([sql])=>sql.startsWith('UPDATE alert'))).toBe(false);
});

it('suppresses only pending work for a disabled kind or changed account on startup',async()=>{
  const f=fixture('alert');await f.worker.recoverInterrupted();
  const writes=f.query.mock.calls.filter(([sql])=>sql.startsWith('UPDATE telegram_notification'));
  expect(writes[0]?.[0]).toContain("state='unknown'");
  expect(writes[0]?.[0]).toContain("WHERE state='sending'");
  expect(writes[1]?.[0]).toContain("WHERE state='pending' AND (account_id IS DISTINCT FROM $1::text");
  expect(writes[1]?.[1]).toEqual(['42',false,true]);
  expect(f.send).not.toHaveBeenCalled();
});

it('commits the alert acceptance timestamp with the original ledger settlement',async()=>{
  const f=fixture('alert');await f.worker.flush('alert');
  expect(f.states()).toEqual(['accepted']);
  expect(f.query.mock.calls.find(([sql])=>sql.startsWith('UPDATE alert SET pushed_at'))?.[1]).toEqual([alertId,now]);
});
