import {describe,it,expect,vi} from 'vitest';
import type pg from 'pg';
import {randomUUID} from 'node:crypto';
import {BusinessHealthStore,projectBusinessHealth,persistedBusinessHealth,type PersistedBusinessHealth} from '../src/channels/business-health.js';
import {AdapterAdmissionRejected} from '../src/channels/adapter-manager.js';
import {TransactionCommitUnknown} from '../src/db/pool.js';
import {IpcDecoder,decodeAdapterJson,encodeAdapterJson,encodeIpcFrame,type BusinessScope,type BusinessHealthObservation,type BusinessResult} from '@voipgw/protocol';
import {AdapterRuntime,type AdapterRuntimeRepository} from '../src/channels/adapter-runtime.js';
import {QqText} from '../src/channels/qq-text.js';
import {prepareQqSmsForward,type SmsForwardResult} from '../src/channels/sms-forward-results.js';
import {PersistentLoginOperations,type LoginOperationRepository} from '../src/channels/login-persistent.js';
import type {AdapterTransportHandlers,AdapterTransportSocket} from '../src/adapters/ipc-listener.js';

const clone=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
function database() {
  const rows=new Map<string,PersistedBusinessHealth|null>([['qq',null],['telegram',null]]);
  const writes:PersistedBusinessHealth[]=[];
  const faults={beforeSelect:undefined as undefined|(()=>Promise<void>),commit:false,afterCommit:undefined as undefined|(()=>void),beforeUpdate:undefined as undefined|(()=>Promise<void>)};
  const statements:string[]=[];
  const connect=async()=>{
    let staged=new Map(rows);
    const query=vi.fn(async(sql:string,params:unknown[]=[])=>{
      statements.push(sql);
      if (sql==='BEGIN') {staged=new Map([...rows].map(([k,v])=>[k,clone(v)]));return {command:'BEGIN',rows:[]};}
      if (sql==='COMMIT') {for(const [key,value] of staged)rows.set(key,clone(value));faults.afterCommit?.();if(faults.commit)throw new Error('lost commit reply');return {command:'COMMIT',rows:[]};}
      if (sql==='ROLLBACK')return {command:'ROLLBACK',rows:[]};
      if (sql.startsWith('SET '))return {rows:[]};
      if (sql.startsWith('SELECT business_health')){await faults.beforeSelect?.();return {rowCount:1,rows:[{businessHealth:clone(staged.get(String(params[0]))??null)}]};}
      if (sql.startsWith('UPDATE channel SET business_health')) {
        await faults.beforeUpdate?.();
        const before=staged.get(String(params[0]))??null;
        expect(params[2]===null?null:JSON.parse(String(params[2]))).toEqual(before);
        expect(params.slice(3)).toEqual(before?[before.revision,before.authRevision,before.accountId,before.generation]:[0,0,null,0]);
        writes.push(JSON.parse(String(params[1])) as PersistedBusinessHealth);staged.set(String(params[0]),JSON.parse(String(params[1])) as PersistedBusinessHealth);return {rowCount:1,rows:[]};
      }
      throw Error('unexpected SQL: '+sql);
    });
    return {query,release:vi.fn()};
  };
  return {pool:{connect} as unknown as pg.Pool,rows,faults,statements,writes};
}
const command='ipc_00000000000000000000000010';
const scope=():BusinessScope=>({instanceId:randomUUID(),connectionId:randomUUID(),accountId:'42',authEpoch:randomUUID()});
const report=(s:BusinessScope,sequence:number,now:number,extra:Partial<BusinessHealthObservation>={},state='logged_in')=>({state,selfId:s.accountId,businessHealth:{version:1 as const,scope:s,operationId:command,sequence,observedAt:now,source:'status_probe' as const,authentication:'needs_revalidation' as const,reason:'STATUS_UNVERIFIED' as const,...extra}});
const rejected=(s:BusinessScope):BusinessResult=>({version:1,scope:s,operationId:command,outcome:'rejected',errorClass:'auth_required',stage:'kernel_response',dispatch:'none',reason:'QQ_AUTH_REQUIRED',httpStatus:200,retcode:200,kernelResult:-10003});
const accepted=(s:BusinessScope):BusinessResult=>({version:1,scope:s,operationId:command,outcome:'accepted',errorClass:'none',stage:'upstream_acceptance',dispatch:'accepted',reason:'UPSTREAM_ACCEPTED',upstreamMessageId:'123'});
const fence=(generation=1,isCurrent=()=>true)=>({generation,isCurrent});
async function setup() {const db=database();let now=100_000,owned=true;const store=new BusinessHealthStore(db.pool,{ownsDatabase:()=>owned,now:()=>now});await store.init();store.attach('qq',1);const s=scope();await store.observe('qq',report(s,1,now),fence());return {db,store,s,clock:(n:number)=>now=n,owns:(v:boolean)=>owned=v,now:()=>now};}

describe('business health durable current projection',()=>{
  it('keeps w21 sticky across weak online, same QQ reconnect, restart, and legacy downgrade',async()=>{
    const {db,store,s,now}=await setup();await store.result('qq',rejected(s),'text',fence());
    await store.observe('qq',report(s,2,now(),{authentication:'recently_accepted'}),fence());
    expect(store.current('qq')).toMatchObject({authLatched:true,authentication:'reauth_required',evidence:{kernelResult:-10003,reason:'QQ_AUTH_REQUIRED'}});
    store.attach('qq',2);const reconnected={...s,instanceId:randomUUID(),connectionId:randomUUID(),authEpoch:randomUUID()};
    await store.observe('qq',report(reconnected,1,now()),fence(2));
    expect(()=>store.admit('qq',reconnected,'42')).toThrow(AdapterAdmissionRejected);
    const restarted=new BusinessHealthStore(db.pool,{ownsDatabase:()=>true,now});await restarted.init();restarted.attach('qq',1);
    await restarted.observe('qq',{state:'logged_in',selfId:'42'},fence());
    expect(restarted.current('qq')).toMatchObject({authLatched:true,evidence:{kernelResult:-10003}});
    expect(()=>restarted.admit('qq',null,'42')).toThrow(AdapterAdmissionRejected);
    expect(db.rows.size).toBe(2);
  });
  it('retires only matching explicit fresh QR false->true and never across sockets or a newer failure',async()=>{
    const {store,s,now}=await setup();await store.result('qq',rejected(s),'text',fence());
    const operationId=randomUUID();await store.beginRecovery('qq',{version:1,scope:s,operationId},fence());
    await store.observe('qq',report(s,2,now(),{operationId,source:'reauthentication',authentication:'reauth_required',reason:'AUTHENTICATION_PENDING',publicFreshQr:false},'login_pending'),fence());
    await store.observe('qq',report(s,3,now(),{authentication:'reauth_required',reason:'QQ_AUTH_REQUIRED'}),fence());
    expect(store.current('qq')?.recovery?.sawLoggedOut).toBe(true);
    const next={...s,authEpoch:randomUUID()};
    await store.observe('qq',report(next,4,now(),{operationId,source:'reauthentication',authentication:'needs_revalidation',reason:'AUTHENTICATION_COMPLETED',publicFreshQr:true}),fence());
    expect(store.current('qq')).toMatchObject({authLatched:false,authentication:'needs_revalidation',scope:next,recovery:null});
    expect(()=>store.admit('qq',next,'42')).not.toThrow();
    await store.result('qq',rejected(s),'text',fence());expect(store.current('qq')?.authLatched).toBe(false);
    await store.result('qq',rejected(next),'text',fence());
    const op2=randomUUID();await store.beginRecovery('qq',{version:1,scope:next,operationId:op2},fence());
    await store.observe('qq',report(next,5,now(),{operationId:op2,source:'reauthentication',authentication:'reauth_required',reason:'AUTHENTICATION_PENDING',publicFreshQr:false},'logged_out'),fence());
    store.attach('qq',2);const socket={...next,connectionId:randomUUID(),authEpoch:randomUUID()};
    await store.observe('qq',report(socket,6,now(),{operationId:op2,source:'reauthentication',reason:'AUTHENTICATION_COMPLETED',publicFreshQr:true}),fence(2));
    expect(store.current('qq')?.authLatched).toBe(true);
  });
  it.each([{point:'before_update',reportOnly:false},{point:'after_commit',reportOnly:false},{point:'before_update',reportOnly:true},{point:'after_commit',reportOnly:true}] as const)('a later admitted w21 wins recovery $point reportOnly=$reportOnly and survives restart',async({point,reportOnly})=>{
    const {db,store,s,now}=await setup();await store.result('qq',rejected(s),'text',fence());
    const operationId=randomUUID();await store.beginRecovery('qq',{version:1,scope:s,operationId},fence());
    await store.observe('qq',report(s,2,now(),{operationId,source:'reauthentication',authentication:'reauth_required',reason:'AUTHENTICATION_PENDING',publicFreshQr:false},'login_pending'),fence());
    let release!:()=>void,entered!:()=>void;const held=new Promise<void>(r=>release=r),started=new Promise<void>(r=>entered=r);
    let negative:Promise<boolean>|undefined;
    const acceptNegative=()=>{
      if(reportOnly)store.noteFailure('qq',report(s,4,now(),{operationId:'ipc_00000000000000000000000011',source:'kernel_response',authentication:'reauth_required',reason:'QQ_AUTH_REQUIRED',kernelResult:-10003}).businessHealth,fence());
      else negative=store.result('qq',{...rejected(s),operationId:'ipc_00000000000000000000000011'},'text',fence());
    };
    if(point==='before_update')db.faults.beforeUpdate=async()=>{db.faults.beforeUpdate=undefined;entered();await held;};
    else db.faults.afterCommit=()=>{db.faults.afterCommit=undefined;acceptNegative();};
    const next={...s,authEpoch:randomUUID()};
    const completion=store.observe('qq',report(next,3,now(),{operationId,source:'reauthentication',reason:'AUTHENTICATION_COMPLETED',publicFreshQr:true}),fence());
    const settled=completion.catch(error=>error);
    if(point==='before_update'){await started;acceptNegative();release();}
    const outcome=await settled;if(point==='before_update')expect(outcome).toBe(false);else expect(outcome).toBeInstanceOf(Error);
    await negative;await store.drain();expect(store.current('qq')?.authLatched).toBe(true);expect(()=>store.admit('qq',next,'42')).toThrow();
    const restarted=new BusinessHealthStore(db.pool,{ownsDatabase:()=>true,now});await restarted.init();expect(restarted.current('qq')?.authLatched).toBe(true);
  });
  it('does not serialize a cleared latch when a newer negative arrives before recovery SELECT returns',async()=>{
    const {db,store,s,now}=await setup();await store.result('qq',rejected(s),'text',fence());
    const operationId=randomUUID();await store.beginRecovery('qq',{version:1,scope:s,operationId},fence());
    await store.observe('qq',report(s,2,now(),{operationId,source:'reauthentication',authentication:'reauth_required',reason:'AUTHENTICATION_PENDING',publicFreshQr:false},'login_pending'),fence());
    let enter!:()=>void,release!:()=>void;const started=new Promise<void>(r=>enter=r),hold=new Promise<void>(r=>release=r);
    db.faults.beforeSelect=async()=>{db.faults.beforeSelect=undefined;enter();await hold;};
    const start=db.writes.length,next={...s,authEpoch:randomUUID()};
    const completion=store.observe('qq',report(next,3,now(),{operationId,source:'reauthentication',reason:'AUTHENTICATION_COMPLETED',publicFreshQr:true}),fence());
    await started;const negative=store.result('qq',{...rejected(s),operationId:'ipc_00000000000000000000000011'},'text',fence());release();
    await completion;await negative;expect(db.writes.slice(start).every(value=>value.authLatched)).toBe(true);
    const restarted=new BusinessHealthStore(db.pool,{ownsDatabase:()=>true,now});await restarted.init();expect(restarted.current('qq')?.authLatched).toBe(true);
  });
  it('never clears a recovery latch with login start ACK or stale/future/status true evidence',async()=>{
    const {store,s,now}=await setup();await store.result('qq',rejected(s),'text',fence());const operationId=randomUUID();
    await store.beginRecovery('qq',{version:1,scope:s,operationId},fence());
    const next={...s,authEpoch:randomUUID()};
    await store.observe('qq',report(next,2,now(),{operationId,source:'status_probe',publicFreshQr:true,reason:'AUTHENTICATION_COMPLETED'}),fence());
    expect(store.current('qq')?.authLatched).toBe(true);
    expect(await store.observe('qq',report(next,3,now()-30_001),fence())).toBe(false);
    expect(await store.observe('qq',report(next,4,now()+5_001),fence())).toBe(false);
    expect(store.current('qq')?.authLatched).toBe(true);
  });
  it('fences immediately on COMMIT unknown, preserving safe failure in memory and on restart when committed',async()=>{
    const {db,store,s,now}=await setup();db.faults.commit=true;
    await expect(store.result('qq',rejected(s),'text',fence())).rejects.toBeInstanceOf(TransactionCommitUnknown);
    expect(store.current('qq')).toMatchObject({fenced:true,authLatched:true,evidence:{reason:'QQ_AUTH_REQUIRED',kernelResult:-10003}});
    expect(()=>store.admit('qq',s,'42')).toThrow();
    db.faults.commit=false;const after=new BusinessHealthStore(db.pool,{ownsDatabase:()=>true,now});await after.init();
    expect(after.current('qq')?.authLatched).toBe(true);
  });
  it('fences a scope change after COMMIT, and rejects ownership loss before any update',async()=>{
    const {db,store,s,owns}=await setup();db.faults.afterCommit=()=>store.attach('qq',2);
    await expect(store.result('qq',accepted(s),'text',fence())).rejects.toBeInstanceOf(Error);
    expect(store.current('qq')?.fenced).toBe(true);
    const before=db.statements.length;owns(false);expect(await store.observe('qq',report(s,2,100_000),fence(2))).toBe(false);
    expect(db.statements.length).toBe(before);expect(()=>store.admit('qq',s,'42')).toThrow();
  });
  it('expires positive evidence at handoff and never turns refresh into renewed acceptance or delivery',async()=>{
    const {store,s,clock}=await setup();await store.result('qq',accepted(s),'text',fence());
    const project=()=>projectBusinessHealth({snapshot:store.current('qq'),transport:'connected',reportedState:'logged_in',isCurrent:true,smsCommandsEnabled:true,smsForwardingEnabled:true,paired:true,consent:true,now:130_001});
    clock(130_001);expect(()=>store.admit('qq',s,'42')).toThrow();
    expect(project()).toMatchObject({account:{authentication:'needs_revalidation'},smsCommands:{state:'stale'},evidence:{stale:true,expiresAt:130_000},delivery:'unobserved'});
    expect(project().evidence.expiresAt).toBe(130_000);
  });
  it('legacy remains unknown; different accounts and old results cannot inherit success',async()=>{
    const {store,s,now}=await setup();await store.result('qq',accepted(s),'text',fence());
    await store.observe('qq',{state:'logged_in',selfId:'99'},fence());expect(store.current('qq')).toMatchObject({accountId:'99',authentication:'unknown',scope:null,textAcceptedAt:null});
    await store.observe('qq',{state:'logged_in',selfId:'42'},fence());expect(store.current('qq')).toMatchObject({authentication:'unknown',scope:null,textAcceptedAt:null});
    expect(()=>store.admit('qq',null,'42')).not.toThrow();
    await store.result('qq',accepted(s),'text',fence());expect(store.current('qq')?.authentication).toBe('unknown');
    expect(persistedBusinessHealth.safeParse({...store.current('qq'),rawText:'secret'}).success).toBe(false);
    expect(now()).toBe(100_000);
  });
});

const frame=(type:string,payload:unknown,n:number)=>encodeIpcFrame({type:1,data:encodeAdapterJson({v:1,type,id:'ipc_'+String(n).padStart(26,'0'),ts:100_000,payload})});
const read=(bytes:Uint8Array)=>{const f=new IpcDecoder().push(bytes)[0]!;if(f.type!==1)throw Error();return decodeAdapterJson(f.data);};
const tick=()=>new Promise<void>(done=>setImmediate(done));
async function runtimeFixture() {
  let owned=true;const stopping=new AbortController();
  const db=database(),store=new BusinessHealthStore(db.pool,{ownsDatabase:()=>owned,now:()=>100_000});
  const repo:AdapterRuntimeRepository={list:vi.fn(async()=>[]),adapterOffline:vi.fn(async()=>{}),adapterState:vi.fn(async()=>{}),adapterCapabilities:vi.fn(async()=>{})};
  let attach!:(socket:AdapterTransportSocket)=>AdapterTransportHandlers;
  const listener={start:vi.fn(async()=>{}),close:vi.fn(async()=>{})};
  const runtime=new AdapterRuntime({businessHealth:store,repository:repo,ownsDatabase:()=>owned,stopping:stopping.signal,publish:vi.fn(async()=>{}),adapters:{qq:{enabled:true,socket:'fixture'},telegram:{enabled:false,socket:'unused'}},listenerFactory:opts=>{attach=opts.onConnection;return listener;}});
  await runtime.start();
  async function peer(s:BusinessScope) {
    const writes:Uint8Array[]=[],socket={write:(bytes:Uint8Array)=>writes.push(bytes),destroy:vi.fn()},link=attach(socket);
    link.data(frame('adapter.hello',{platform:'qq',adapterVersion:'fixture',protocol:1},1));
    link.data(frame('capabilities',{login:true,sendMessage:true,receiveMessage:true,dial:true,receiveAudio:true,sendAudio:true,maxConcurrentCalls:1,businessHealthV1:1},2));
    await tick();link.data(frame('account.state',{alias:null,detail:null,...report(s,1,100_000)},3));await tick();await tick();
    return {link,writes,socket};
  }
  const s=scope(),client=await peer(s);return {db,store,runtime,repo,peer,s,client,listener,stopping,loseOwnership:()=>{owned=false;}};
}

/** Real QqText + manager/runtime/store; only PostgreSQL and IPC peer are synthetic. */
function forwardingFixture(f:Awaited<ReturnType<typeof runtimeFixture>>) {
  let durable:SmsForwardResult={schemaVersion:1,state:'prepared',scope:{accountId:f.s.accountId,authEpoch:f.s.authEpoch,scope:f.s,
    pairId:'pair_fixture',policyRevision:'2026-12-02 00:00:00.123456+00'},attemptId:null,reason:null,stage:'admission',settledAt:null,noRetry:true};
  let lockHeld=0;const faults={beforeSql:undefined as undefined|((sql:string)=>Promise<void>),pair:true,policy:true};
  const result=(...rows:Record<string,unknown>[])=>({rows,rowCount:rows.length});
  const pool={query:async(sql:string)=>{
    if(sql.includes('SELECT m.peer,m.body'))return result({peer:'synthetic_sender',body:'synthetic body',device:'Fixture',slot:null});
    if(sql.includes('SELECT platform_user_id AS "userId"'))return result({userId:'10001'});
    throw Error('unexpected read');
  },connect:async()=>{let tx=clone(durable);return {release:()=>{},query:async(sql:string,args:unknown[]=[])=>{
    const s=sql.trim();if(s==='BEGIN'){lockHeld++;return {command:'BEGIN',...result()};}
    if(s==='COMMIT'){durable=clone(tx);lockHeld--;return {command:'COMMIT',...result()};}
    if(s==='ROLLBACK'){lockHeld--;return {command:'ROLLBACK',...result()};}
    if(s.startsWith('SET '))return result();
    await faults.beforeSql?.(s);
    if(s.includes("jsonb_set(qq_forward_result,'{attemptId}'")){
      if(tx.state!=='prepared'||tx.attemptId!==null)return result();tx.attemptId=String(args[1]);return result({id:'sms_fixture',projection:clone(tx)});
    }
    if(s.startsWith('SELECT 1 FROM setting'))return faults.policy?result({}):result();
    if(s.startsWith('SELECT 1 FROM paired_user'))return faults.pair?result({}):result();
    if(s.startsWith('SELECT 1 FROM'))return result({});
    if(s.includes('SET qq_forward_result=$3::jsonb')){
      if(tx.attemptId!==args[1])return result();
      if(s.includes("->'scope'=$4")&&(tx.state!=='prepared'||JSON.stringify(tx.scope)!==args[3]))return result();
      if(s.includes("IN ('prepared','handoff')")&&!['prepared','handoff'].includes(tx.state))return result();
      tx=JSON.parse(String(args[2]));return result({});
    }
    throw Error('unexpected SQL '+s);
  }};}} as unknown as pg.Pool;
  const q=new QqText({pool,features:{smsCommands:true,smsForward:true},capture:()=>f.runtime.captureQqText(),currentScope:()=>f.runtime.qqForwardIntentScope(),
    assertAdmission:()=>{if(f.stopping.signal.aborted)throw new AdapterAdmissionRejected('CHANNEL_UNAVAILABLE');},assertOwnership:()=>{},
    createSms:async()=>null,wakeDevice:()=>{}});
  return {q,faults,locks:()=>lockHeld,projection:()=>clone(durable)};
}
function holdProbe(f:Awaited<ReturnType<typeof runtimeFixture>>,sequence=2) {
  let enter!:()=>void,release!:()=>void;const started=new Promise<void>(r=>enter=r),hold=new Promise<void>(r=>release=r);
  f.db.faults.beforeSelect=async()=>{f.db.faults.beforeSelect=undefined;enter();await hold;};
  f.client.link.data(frame('account.state',{alias:null,detail:null,...report(f.s,sequence,100_000)},sequence+10));
  return {started,release};
}

describe('runtime health handoff integration',()=>{
  it.each(['capture','sql'] as const)('new SMS waits for same-scope probe at %s and performs exactly one wire handoff',async window=>{
    const f=await runtimeFixture(),sms=forwardingFixture(f);let release=()=>{};
    try {
      if(window==='capture'){
        const probe=holdProbe(f);release=probe.release;await probe.started;
        expect(f.store.current('qq')).toMatchObject({busy:true,fenced:false,authLatched:false});
        expect(()=>f.store.admit('qq',f.s,'42')).toThrow(AdapterAdmissionRejected);
        const intent=f.runtime.qqForwardIntentScope()!;expect(intent).not.toHaveProperty('blockedReason');
        // The actual ingress preparation would retain a new intent, not permanently suppress it.
        let captured:unknown[]=[];await prepareQqSmsForward({query:async(_sql:string,args:unknown[])=>{captured=args;return {rowCount:1};}} as unknown as pg.PoolClient,'sms_fixture',intent);
        expect(captured[3]).toBeNull();
      } else {
        sms.faults.beforeSql=async sql=>{if(!sql.startsWith('SELECT 1 FROM channel'))return;sms.faults.beforeSql=undefined;
          const probe=holdProbe(f);release=probe.release;await probe.started;};
      }
      const forwarding=sms.q.forward('evt_new');
      await vi.waitFor(()=>{expect(sms.locks()).toBe(0);if(window==='sql')expect(sms.projection().state).toBe('handoff');});
      expect(f.client.writes.map(read).filter(m=>m.type==='message.send')).toHaveLength(0);
      release();await vi.waitFor(()=>expect(f.client.writes.map(read).filter(m=>m.type==='message.send')).toHaveLength(1));
      const command=f.client.writes.map(read).find(m=>m.type==='message.send')!;
      f.client.link.data(frame('ack',{refId:command.id,ok:true,error:null,result:{...accepted(f.s),operationId:command.id}},30));
      await forwarding;expect(sms.projection()).toMatchObject({state:'accepted',noRetry:true});
      await sms.q.forward('evt_new');expect(f.client.writes.map(read).filter(m=>m.type==='message.send')).toHaveLength(1);
    } finally {release();await sms.q.stop();await f.runtime.close();}
  });
  it.each(['w21','account','epoch','offline','disconnect','shutdown','ownership','commit_unknown','pair','policy'] as const)('new SMS never wires through %s in the SQL window',async kind=>{
    const f=await runtimeFixture(),sms=forwardingFixture(f);
    try {
      sms.faults.beforeSql=async sql=>{if(!sql.startsWith(kind==='policy'?'SELECT 1 FROM setting':'SELECT 1 FROM channel'))return;sms.faults.beforeSql=undefined;
        if(kind==='pair'){sms.faults.pair=false;return;}if(kind==='policy'){sms.faults.policy=false;return;}
        if(kind==='disconnect'){f.client.link.close();return;}if(kind==='shutdown'){f.stopping.abort();return;}
        if(kind==='ownership'){f.loseOwnership();return;}
        if(kind==='commit_unknown'){f.db.faults.commit=true;await f.store.observe('qq',report(f.s,2,100_000),fence()).catch(()=>{});f.db.faults.commit=false;return;}
        const s=kind==='account'?{...f.s,accountId:'99'}:kind==='epoch'?{...f.s,authEpoch:randomUUID()}:f.s;
        f.client.link.data(frame('account.state',{alias:null,detail:null,...report(s,2,100_000,kind==='w21'?{source:'kernel_response',authentication:'reauth_required',reason:'QQ_AUTH_REQUIRED',kernelResult:-10003}:{},kind==='offline'?'offline':'logged_in')},20));
      };
      await sms.q.forward('evt_new');await sms.q.forward('evt_new').catch(()=>{});
      expect(f.client.writes.map(read).filter(m=>m.type==='message.send')).toHaveLength(0);expect(sms.projection().state).toBe('suppressed');
      if(kind==='w21'){await f.store.drain();expect(f.store.current('qq')?.authLatched).toBe(true);}
      if(kind==='commit_unknown')expect(f.store.current('qq')).toMatchObject({busy:false,fenced:true});
    } finally {await sms.q.stop();await f.runtime.close();}
  });

  it('records correlated w21 before settling send and blocks replies and supported voice despite later online/reconnect',async()=>{
    const f=await runtimeFixture();try {
      const captured=f.runtime.captureQqText()!;expect(captured.scope).toEqual(f.s);
      const sent=f.runtime.sendText('qq','9','synthetic');await tick();const command=read(f.client.writes.at(-1)!);
      const result={...rejected(f.s),operationId:command.id};
      f.client.link.data(frame('ack',{refId:command.id,ok:false,error:'CHANNEL_UNAVAILABLE',result},4));
      expect((await sent).result).toEqual(result);
      expect(f.runtime.captureQqText()).toBeNull();expect(f.runtime.qqForwardIntentScope()).toMatchObject({scope:f.s,blockedReason:'reauth_required'});
      expect(f.store.current('qq')).toMatchObject({authLatched:true,evidence:{kernelResult:-10003}});
      await expect(f.runtime.sendText('qq','9','blocked')).rejects.toBeInstanceOf(AdapterAdmissionRejected);
      expect(f.runtime.voice('qq').ready()).toBe(false);
      await expect(f.runtime.voice('qq').call('call.dial',{callId:'cal_00000000000000000000000001',userId:'9',audioChannel:1})).rejects.toBeInstanceOf(AdapterAdmissionRejected);
      f.client.link.data(frame('account.state',{alias:null,detail:null,...report(f.s,2,100_000)},5));await tick();await tick();expect(f.runtime.captureQqText()).toBeNull();
      const next={...f.s,connectionId:randomUUID(),authEpoch:randomUUID()};await f.peer(next);expect(f.runtime.captureQqText()).toBeNull();expect(f.store.current('qq')?.authLatched).toBe(true);
    } finally {await f.runtime.close();}
  });
  it('preserves a safe negative when DB commit is unknown and never hands off another command',async()=>{
    const f=await runtimeFixture();try {
      const sent=f.runtime.sendText('qq','9','synthetic');await tick();const command=read(f.client.writes.at(-1)!);f.db.faults.commit=true;
      const rejectedSend=expect(sent).rejects.toThrow('health persistence unconfirmed');
      f.client.link.data(frame('ack',{refId:command.id,ok:false,error:'CHANNEL_UNAVAILABLE',result:{...rejected(f.s),operationId:command.id}},4));await rejectedSend;
      expect(f.runtime.qqForwardIntentScope()?.blockedReason).toBe('reauth_required');expect(f.store.current('qq')?.fenced).toBe(true);
      await expect(f.runtime.sendText('qq','9','blocked')).rejects.toBeInstanceOf(AdapterAdmissionRejected);
      expect(f.client.writes.map(read).filter(m=>m.type==='message.send')).toHaveLength(1);
      f.db.faults.commit=false;
    } finally {await f.runtime.close();}
  });
  it('ties recovery to PersistentLoginOperations reservation token and start ACK is not authentication completion',async()=>{
    const f=await runtimeFixture();try {
      await f.store.result('qq',rejected(f.s),'text',fence());
      const token=randomUUID();
      const repository={reserve:vi.fn(async()=>token),inspect:vi.fn(async()=>null),recordTerminal:vi.fn(async()=>true),releaseTerminal:vi.fn(async()=>true)} as unknown as LoginOperationRepository;
      const login=new PersistentLoginOperations(f.runtime.manager,repository);
      const request=login.execute('qq','account.login',{});await tick();await tick();const command=read(f.client.writes.at(-1)!);
      expect(command.type).toBe('account.login');expect(command.payload).toHaveProperty('businessContext.operationId',token);
      expect(f.store.current('qq')?.recovery?.operationId).toBe(token);
      f.client.link.data(frame('ack',{refId:command.id,ok:true,error:null},4));expect(await request).toMatchObject({kind:'ack'});
      expect(f.runtime.captureQqText()).toBeNull();expect(f.store.current('qq')?.authLatched).toBe(true);
      f.client.link.data(frame('account.state',{alias:null,detail:null,...report(f.s,2,100_000,{operationId:token,source:'reauthentication',authentication:'reauth_required',reason:'AUTHENTICATION_PENDING',publicFreshQr:false},'error')},5));await tick();await tick();
      const next={...f.s,authEpoch:randomUUID()};f.client.link.data(frame('account.state',{alias:null,detail:null,...report(next,3,100_000,{operationId:token,source:'reauthentication',reason:'AUTHENTICATION_COMPLETED',publicFreshQr:true})},6));await tick();await tick();
      expect(f.store.current('qq')).toMatchObject({authentication:'needs_revalidation',authLatched:false,scope:next});
      expect(f.runtime.captureQqText()?.scope).toEqual(next);
      expect(f.client.writes.map(read).some(m=>m.type==='message.send')).toBe(false);
    } finally {await f.runtime.close();}
  });
});
