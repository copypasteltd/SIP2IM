import {describe,expect,it,vi} from 'vitest';
import type pg from 'pg';
import type {BusinessResult,BusinessScope} from '@voipgw/protocol';
import {QqText} from '../src/channels/qq-text.js';
import {AdapterAdmissionRejected,type AdapterAck,type AdapterQqTextAttachment} from '../src/channels/adapter-manager.js';
import {projectSmsForwardResult,type SmsForwardResult,type SmsForwardIntentScope} from '../src/channels/sms-forward-results.js';

const scope:BusinessScope={instanceId:'00000000-0000-4000-8000-000000000001',connectionId:'00000000-0000-4000-8000-000000000002',
  accountId:'30003',authEpoch:'00000000-0000-4000-8000-000000000003'};
const operationId='00000000-0000-4000-8000-000000000004';
const original=():SmsForwardResult=>({schemaVersion:1,state:'prepared',scope:{accountId:scope.accountId,authEpoch:scope.authEpoch,scope,
  pairId:'pair_fixture',policyRevision:'2026-12-02 00:00:00.123456+00'},attemptId:null,reason:null,stage:'admission',settledAt:null,noRetry:true});
function ack(outcome:BusinessResult['outcome']='accepted',patch:Partial<BusinessResult>={}):AdapterAck {
  const result:BusinessResult={version:1,scope,operationId,outcome,errorClass:outcome==='accepted'?'none':'auth_required',
    stage:outcome==='accepted'?'upstream_acceptance':'kernel_response',dispatch:outcome==='accepted'?'accepted':'none',
    reason:outcome==='accepted'?'UPSTREAM_ACCEPTED':'QQ_AUTH_REQUIRED',...(outcome==='accepted'?{upstreamMessageId:'fixture_upstream'}:{}),...patch};
  return {refId:operationId,ok:outcome==='accepted',error:outcome==='accepted'?null:'CHANNEL_UNAVAILABLE',result};
}
const message=(text:string,senderId='10001')=>({senderId,text,chatType:'private',forwarded:false,platformMessageId:'fixture_message'});
const clone=<T>(value:T):T=>JSON.parse(JSON.stringify(value));
function fixture(options:{projection?:SmsForwardResult|null;ack?:AdapterAck|Promise<AdapterAck>;commitUnknownAt?:number;
  setting?:boolean;pair?:boolean;ownership?:boolean;taskStates?:string[];maxInflight?:number;afterAck?:()=>void}={}) {
  let durable:SmsForwardResult|null=options.projection===undefined?original():clone(options.projection);
  let eligibility=true,observed:SmsForwardIntentScope={accountId:scope.accountId,authEpoch:scope.authEpoch,scope};
  let commits=0,lockHeld=0,writes=0;
  let tail=Promise.resolve();const order:string[]=[];
  const result=(...rows:Record<string,unknown>[])=>({rows,rowCount:rows.length});
  const queries:Array<[string,unknown[]]>=[];
  const direct=vi.fn(async(sql:string,args:unknown[]=[])=>{
    queries.push([sql,args]);
    if(sql.includes('FROM sms_task WHERE idempotency_key')){const state=options.taskStates?.shift();return state?result({state,error_code:state==='failed'?'CAPABILITY_UNSUPPORTED':null}):result();}
    if(sql.includes('SELECT platform_user_id AS id'))return result({id:'10001'});
    if(sql.includes("x.key='default_device_id'"))return result({id:'sim_fixture'});
    if(sql.includes('SELECT m.peer,m.body'))return result({peer:'fixture_peer',body:'synthetic body',device:'Fixture',slot:null});
    if(sql.includes('SELECT platform_user_id AS "userId"'))return options.pair===false?result():result({userId:'10001'});
    throw new Error('Unexpected read-only query '+sql);
  });
  const pool={query:direct,connect:async()=>{
    let tx:SmsForwardResult|null=null,unlock:(()=>void)|null=null;
    const query=async(sql:string,args:unknown[]=[])=>{
      queries.push([sql,args]);const s=sql.trim();
      if(s==='BEGIN'){const prior=tail;tail=new Promise<void>(resolve=>{unlock=resolve;});await prior;lockHeld++;tx=clone(durable);return {command:'BEGIN',...result()};}
      if(s.startsWith('SET '))return result();
      if(s==='COMMIT'){durable=clone(tx);commits++;order.push('commit:'+commits);lockHeld--;unlock?.();unlock=null;
        if(commits===options.commitUnknownAt)throw new Error('synthetic lost COMMIT response');return {command:'COMMIT',...result()};}
      if(s==='ROLLBACK'){if(unlock){lockHeld--;unlock();unlock=null;}return {command:'ROLLBACK',...result()};}
      if(s.includes("jsonb_set(qq_forward_result,'{attemptId}'")){
        if(!tx||tx.state!=='prepared'||tx.attemptId!==null)return result();
        tx.attemptId=args[1] as string;return result({id:'sms_fixture',projection:clone(tx)});
      }
      if(s.startsWith('SELECT 1 FROM sms_message'))return result({});
      if(s.startsWith('SELECT 1 FROM setting'))return options.setting===false?result():result({});
      if(s.startsWith('SELECT 1 FROM channel'))return result({});
      if(s.startsWith('SELECT 1 FROM paired_user'))return options.pair===false?result():result({});
      if(s.includes('SET qq_forward_result=$3::jsonb')){
        if(!tx||tx.attemptId!==args[1])return result();
        if(s.includes("->'scope'=$4")&&(tx.state!=='prepared'||JSON.stringify(tx.scope)!==args[3]))return result();
        if(s.includes("IN ('prepared','handoff')")&&!['prepared','handoff'].includes(tx.state))return result();
        tx=JSON.parse(args[2] as string);return result({});
      }
      if(s.includes("CASE WHEN qq_forward_result->>'state'='prepared'")){
        if(tx&&['prepared','handoff'].includes(tx.state)){const prepared=tx.state==='prepared';tx={...tx,state:prepared?'suppressed':'unknown',
          reason:prepared?'interrupted_before_handoff':'interrupted_after_handoff',stage:'recovery',settledAt:new Date().toISOString()};return result({});}return result();
      }
      if(s.includes("'reason','commit_unknown'")){
        if(tx&&tx.attemptId===args[1]){tx={...tx,state:'unknown',reason:'commit_unknown',stage:'settled',settledAt:new Date().toISOString()};return result({});}return result();
      }
      if(s.includes("'state','suppressed','reason',$2")){
        if(tx&&tx.state==='prepared'&&tx.attemptId===null){tx={...tx,state:'suppressed',reason:'not_ready',stage:'admission',settledAt:new Date().toISOString()};return result({});}return result();
      }
      throw new Error('Unexpected transaction query '+sql);
    };return {query,release:()=>order.push('release')};
  }} as unknown as pg.Pool;
  const transport=vi.fn(async(_user:string,_text:string,admit:()=>void|Promise<void>)=>{await admit();
    expect(lockHeld).toBe(0);if(_text.startsWith('【短信】'))expect(durable?.state).toBe('handoff');
    writes++;order.push('write');const a=await(options.ack??ack());options.afterAck?.();return a;
  });
  const capture:AdapterQqTextAttachment={accountId:scope.accountId,authEpoch:scope.authEpoch,scope,isCurrent:()=>eligibility,send:transport};
  const createSms=vi.fn(async()=>({deviceId:'dev_fixture',conflict:false})),wakeDevice=vi.fn(),publish=vi.fn(async()=>{});
  const deps={pool,features:{smsCommands:true,smsForward:true},capture:()=>capture,currentScope:()=>observed,
    assertAdmission:()=>{if(options.ownership===false)throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');},
    assertOwnership:()=>{if(options.ownership===false)throw new Error('OWNERSHIP_LOST');},createSms,wakeDevice,publish,
    resultPoll:{intervalMs:5,timeoutMs:20},maxInflight:options.maxInflight};
  const worker=new QqText(deps);
  return {worker,second:()=>new QqText(deps),transport,createSms,wakeDevice,publish,order,queries,projection:()=>clone(durable),writes:()=>writes,
    invalidate:()=>{eligibility=false;},replace:()=>{observed={...observed,authEpoch:'00000000-0000-4000-8000-000000000099',scope:{...scope,authEpoch:'00000000-0000-4000-8000-000000000099'}};}};
}

describe('QQ pinned private replies',()=>{
  it('queues a paired SMS command, replies and follows only the original device result',async()=>{
    vi.useFakeTimers();const f=fixture({taskStates:['dispatched','failed']});
    try {
      expect(await f.worker.accept(message('短信 13800000000 synthetic'))).toBe(true);
      expect(f.createSms).toHaveBeenCalledWith('qq-sms:10001:fixture_message','sim_fixture','+8613800000000','synthetic');
      expect(f.wakeDevice).toHaveBeenCalledWith('dev_fixture');
      await vi.advanceTimersByTimeAsync(10);
      expect(f.transport.mock.calls.some(call=>call[1].includes('CAPABILITY_UNSUPPORTED'))).toBe(true);
      expect(f.createSms).toHaveBeenCalledOnce();
    } finally {await f.worker.stop();vi.useRealTimers();}
  });
  it('routes calls, refuses group/stranger input and replies to unknown commands',async()=>{
    const f=fixture();expect(await f.worker.accept({...message('hello'),chatType:'group'})).toBe(false);
    expect(await f.worker.accept(message('hello','20002'))).toBe(false);
    expect(await f.worker.accept(message('hello'))).toBe(true);await vi.waitFor(()=>expect(f.writes()).toBe(1));
    expect(f.transport.mock.calls[0]?.[1]).toContain('未识别的指令');await f.worker.stop();
  });
  it('consumes resolved ok=false and drains the in-flight reply without retry',async()=>{
    let resolve!:(a:AdapterAck)=>void;const f=fixture({ack:new Promise(r=>{resolve=r;})});
    await f.worker.accept(message('hello'));await vi.waitFor(()=>expect(f.writes()).toBe(1));
    let drained=false;const stop=f.worker.stop().then(()=>{drained=true;});await Promise.resolve();expect(drained).toBe(false);
    resolve({ok:false,error:'CHANNEL_UNAVAILABLE',refId:operationId});await stop;
    expect(f.worker.replyResult()).toMatchObject({state:'unknown',reason:'transport_unknown',noRetry:true});expect(f.writes()).toBe(1);
  });
});

describe('QQ SMS one-way forwarding',()=>{
  it('claims once under parallel duplicate invocations and commits/releases handoff before transport/ACK',async()=>{
    let resolve!:(a:AdapterAck)=>void;const f=fixture({ack:new Promise(r=>{resolve=r;})});
    const calls=Promise.all([f.worker.forward('evt_fixture'),f.worker.forward('evt_fixture'),f.worker.forward('evt_fixture')]);
    await vi.waitFor(()=>expect(f.writes()).toBe(1));expect(f.projection()).toMatchObject({state:'handoff',noRetry:true});
    expect(f.order.slice(0,5)).toEqual(['commit:1','release','commit:2','release','write']);
    expect(f.order.indexOf('write')).toBeGreaterThan(f.order.indexOf('commit:2'));
    resolve(ack());await calls;expect(f.projection()).toMatchObject({state:'accepted',reason:'accepted'});
    await f.worker.forward('evt_fixture');expect(f.writes()).toBe(1);
  });
  it('uses the database CAS across two independent QqText instances',async()=>{
    const f=fixture(),second=f.second();await Promise.all([f.worker.forward('evt_fixture'),second.forward('evt_fixture')]);
    expect(f.writes()).toBe(1);expect(f.projection()?.state).toBe('accepted');
  });
  it('records matching w21 rejection even when its own health latch invalidates further send eligibility',async()=>{
    const f=fixture({ack:ack('rejected')});const send=f.transport.getMockImplementation()!;
    f.transport.mockImplementation(async(...args)=>{const a=await send(...args);f.invalidate();return a;});
    await f.worker.forward('evt_fixture');expect(f.projection()).toMatchObject({state:'rejected',reason:'auth_failed',noRetry:true});
  });
  it.each(['TIMEOUT_UNKNOWN','CHANNEL_UNAVAILABLE','ADAPTER_DISCONNECTED'])('keeps legacy %s NACK unknown/no_retry',async error=>{
    const f=fixture({ack:{refId:operationId,ok:false,error}});await f.worker.forward('evt_fixture');await f.worker.forward('evt_fixture');
    expect(f.projection()).toMatchObject({state:'unknown',noRetry:true});expect(f.writes()).toBe(1);
  });
  it('does not promote legacy positive IPC ACK to upstream acceptance',async()=>{
    const f=fixture({ack:{refId:operationId,ok:true,error:null}});await f.worker.forward('evt_fixture');expect(f.projection()?.state).toBe('unknown');
  });
  it('rejects a mismatched operation or changed authentication epoch as unknown',async()=>{
    const f=fixture({ack:{...ack(),refId:'00000000-0000-4000-8000-000000000099'}});await f.worker.forward('evt_fixture');expect(f.projection()?.state).toBe('unknown');
    const changed=fixture();const send=changed.transport.getMockImplementation()!;changed.transport.mockImplementation(async(...args)=>{const a=await send(...args);changed.replace();return a;});
    await changed.worker.forward('evt_fixture');expect(changed.projection()).toMatchObject({state:'unknown',reason:'identity_changed'});
  });
  it.each([1,2,3])('treats uncertain COMMIT %s as unknown and never retries a send',async commitUnknownAt=>{
    const f=fixture({commitUnknownAt});await f.worker.forward('evt_fixture');await f.worker.forward('evt_fixture');
    expect(f.projection()).toMatchObject({state:'unknown',reason:'commit_unknown',noRetry:true});
    expect(f.writes()).toBe(commitUnknownAt<3?0:1);
  });
  it.each(['setting','pair'] as const)('rechecks the original %s before external handoff',async key=>{
    const f=fixture({[key]:false});await f.worker.forward('evt_fixture');expect(f.writes()).toBe(0);expect(f.projection()?.state).toBe('suppressed');
  });
  it('does not discover or send legacy NULL on explicit invocation or restart',async()=>{
    const f=fixture({projection:null});await f.worker.forward('old_evt');await f.worker.recoverInterrupted();await f.worker.forward('old_evt');
    expect(f.projection()).toBeNull();expect(f.writes()).toBe(0);
    const publicValue=projectSmsForwardResult(f.projection());expect(publicValue).toBeNull();
  });
  it.each(['prepared','handoff'] as const)('recovers crashed %s conservatively without a new send',async state=>{
    const p=original();p.state=state;if(state==='handoff')p.attemptId=operationId;const f=fixture({projection:p});
    await f.worker.recoverInterrupted();await f.worker.forward('evt_fixture');
    expect(f.projection()).toMatchObject({state:state==='prepared'?'suppressed':'unknown',stage:'recovery',noRetry:true});expect(f.writes()).toBe(0);
  });
});
