import {createHash} from 'node:crypto';
import type pg from 'pg';
import {describe,it,expect,vi} from 'vitest';
import {EmailRepository,prepareEmailSmsForward,readEmailForwardProjection,readEmailForwardResult,type EmailForwardResult} from '../src/email/repo.js';
import {defaultEmailConfig,type EmailCapture,type EmailCommand,type EmailIntent} from '../src/email/types.js';

const epoch='00000000-0000-4000-8000-000000000001';
const installationId='00000000-0000-4000-8000-000000000002';
const keyId='00000000-0000-4000-8000-000000000003';
const requestId='00000000-0000-4000-8000-000000000004';
const time='2026-12-03T00:00:00.000Z';
const deviceId='dev_00000000000000000000000001',simId='sim_00000000000000000000000001';
const scope:EmailIntent={installationId,epoch,revision:2};
const result=():EmailForwardResult=>({schemaVersion:1,state:'prepared',scope:{...scope},attemptId:null,reason:'READY',stage:'admission',settledAt:null,createdAt:time});
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
function capture(){let current=true;const config=defaultEmailConfig();config.enabled=true;config.smsForwardEnabled=true;config.smsCommandsEnabled=true;config.alertsEnabled=true;
  config.smtp.from='gateway@example.invalid';config.smtp.recipients=['admin@example.invalid'];
  const c:EmailCapture={scope:{...scope,keyId},config,secrets:{smtpPassword:null,pop3Password:null,commandKey:null},signal:new AbortController().signal,
    isCurrent:()=>current,assertCurrent:()=>{if(!current)throw new Error('CONFIG_CHANGED');}};
  return {c,retire:()=>{current=false;}};
}
function database(handle:(sql:string,args:unknown[])=>Promise<unknown>|unknown){
  const release=vi.fn();const query=vi.fn(async(sql:string,args:unknown[]=[])=>{
    if(['BEGIN','COMMIT','ROLLBACK'].includes(sql))return {command:sql,rows:[],rowCount:0};
    if(sql.startsWith('SET '))return {rows:[],rowCount:0};return handle(sql,args);
  });const pool={query,connect:async()=>({query,release})} as unknown as pg.Pool;
  return {pool,query,release};
}
function delivery(kind:'sms'|'alert'='sms'){
  let saved:EmailForwardResult|null=result();let allowed=true;let open=true;let due=false;let commitFail=false;
  const d=database((sql,args)=>{
    if(sql.startsWith('SELECT 1 FROM email_configuration')||sql.startsWith('SELECT 1 FROM setting')||sql.startsWith('SELECT 1 FROM device'))return {rows:[],rowCount:allowed?1:0};
    if(sql.includes(' AS result'))return {rows:saved?[{result:saved,deviceId,peer:'synthetic',body:'synthetic SMS body',occurredAt:time,
      type:'device_offline',severity:'critical',subjectType:'device',subjectId:deviceId,firstAt:time,lastAt:time,open,due}]:[],rowCount:saved?1:0};
    if(sql.startsWith('UPDATE ')){
      if(sql.includes('WHERE email_forward_result')||sql.includes('WHERE email_result'))return {rows:[],rowCount:0};
      if(sql.includes(' SET email_forward_result=$2')||sql.includes(' SET email_result=$2')){
        if(JSON.stringify(saved)!==args[2])return {rows:[],rowCount:0};saved=JSON.parse(args[1] as string);return {rowCount:1,rows:[]};
      }
      if(sql.includes('"state":"handoff"')){
        if(JSON.stringify(saved)!==args[1]||kind==='alert'&&!open)return {rows:[],rowCount:0};
        saved={...saved!,state:'handoff',stage:'handoff'};return {rows:[],rowCount:1};
      }
      if(sql.includes("->>'attemptId'=$2")){
        if(!saved||saved.attemptId!==args[1]||!['prepared','handoff'].includes(saved.state))return {rows:[],rowCount:0};
        const unknown=saved.state==='handoff'&&args[2]==='suppressed';
        saved={...saved,state:unknown?'unknown':args[2] as EmailForwardResult['state'],reason:unknown?'UNKNOWN_RESULT':args[3] as EmailForwardResult['reason'],
          stage:args[4] as EmailForwardResult['stage'],settledAt:time};return {rows:[],rowCount:1};
      }
      if(sql.includes("'state','suppressed'")){if(saved&&['prepared','accepted'].includes(saved.state))saved={...saved,state:'suppressed',reason:args[1] as EmailForwardResult['reason'],settledAt:time};return {rows:[],rowCount:1};}
    }
    throw new Error('Unexpected synthetic query');
  });
  const original=d.query.getMockImplementation()!;d.query.mockImplementation(async(sql:string,args:unknown[]=[])=>{
    if(sql==='COMMIT'&&commitFail){commitFail=false;throw new Error('lost COMMIT response');}return original(sql,args);
  });
  return {...d,get:()=>saved,set:(r:EmailForwardResult|null)=>{saved=r;},disable:()=>{allowed=false;},close:()=>{open=false;},setDue:()=>{due=true;},failCommit:()=>{commitFail=true;}};
}

describe('fixed original email projections',()=>{
  it('strictly allowlists bounded projections; NULL cannot create a queued state or leak private scope',()=>{
    const accepted={...result(),state:'accepted',attemptId:requestId,reason:'UPSTREAM_ACCEPTED',settledAt:time};
    for(const value of [null,undefined,{},[],{...accepted,body:'forbidden'},{...accepted,scope:{...scope,keyId}},
      {...accepted,reason:'raw password'},{...accepted,attemptId:null},{...accepted,createdAt:'2026-02-30T00:00:00Z'},
      {...accepted,settledAt:null},{...accepted,scope:{...scope,revision:'2'}},{...accepted,stage:'mail body'}])expect(readEmailForwardProjection(value)).toBeNull();
    expect(readEmailForwardProjection(accepted)).toEqual({schemaVersion:1,state:'accepted',reason:'UPSTREAM_ACCEPTED',stage:'admission',settledAt:time,noRetry:true});
    expect(JSON.stringify(readEmailForwardProjection(accepted))).not.toMatch(/epoch|installationId|attemptId|keyId|body|createdAt/);
    expect(readEmailForwardProjection(result())).toMatchObject({state:'not_observed',reason:null});
    expect(readEmailForwardProjection({...result(),state:'handoff',attemptId:requestId})).toMatchObject({state:'unknown',reason:'UNKNOWN_RESULT'});
    for(const key of Object.keys(accepted)){const missing={...accepted} as Record<string,unknown>;delete missing[key];expect(readEmailForwardResult(missing),key).toBeNull();}
  });
  it('snapshots only the same new inbound row and does not invert device/config locks',async()=>{
    const d=database(()=>({rows:[],rowCount:1}));const client={query:d.query} as unknown as pg.PoolClient;
    await prepareEmailSmsForward(client,'sms_new',null);expect(d.query).not.toHaveBeenCalled();
    await prepareEmailSmsForward(client,'sms_new',scope);const [sql,args]=d.query.mock.calls[0]!;
    expect(sql).toContain('email_forward_result IS NULL');expect(sql).toContain("m.direction='in'");expect(sql).toContain("p.key='sms_forward'");
    expect(sql).toContain('c.epoch=$3::uuid');expect(sql).not.toMatch(/FOR (?:UPDATE|SHARE)|m.body|INSERT INTO/);expect(args![4]).toBe(JSON.stringify(scope));
    await expect(prepareEmailSmsForward(client,'sms_new',{...scope,revision:NaN})).rejects.toThrow('EMAIL_INTENT_INVALID');
  });
  it('recovers only existing prepared/handoff states and discovery never fills legacy NULL',async()=>{
    const d=database(sql=>({rows:sql.startsWith('SELECT id')?[{id:'sms_new'}]:[],rowCount:1}));const repo=new EmailRepository(d.pool,{assertOwnership:()=>{}});
    await repo.recoverInterrupted();const updates=d.query.mock.calls.filter(([sql])=>sql.startsWith('UPDATE'));
    expect(updates).toHaveLength(2);for(const [sql] of updates){expect(sql).toContain("IN ('prepared','handoff')");expect(sql).toContain('INTERRUPTED_AFTER_HANDOFF');expect(sql).not.toMatch(/INSERT|COALESCE/);}
    expect(await repo.discoverSms(2000)).toEqual(['sms_new']);const [sql,args]=d.query.mock.calls.at(-1)!;
    expect(sql).toContain("email_forward_result->'attemptId'='null'::jsonb");expect(args).toEqual([64]);
  });
});

describe('one-way SMTP repository claims',()=>{
  it('claims once, commits handoff before returning its gate, settles original after retirement and holds no network lock',async()=>{
    const d=delivery();const {c,retire}=capture();const repo=new EmailRepository(d.pool,{assertOwnership:()=>{}});
    const claim=await repo.claimSms('sms_new',c);expect(claim?.message.text).toContain('synthetic SMS body');
    expect(await repo.claimSms('sms_new',c)).toBeNull();expect(d.get()?.state).toBe('prepared');expect(d.get()?.attemptId).not.toBeNull();
    await claim!.beforeHandoff();expect(d.get()?.state).toBe('handoff');expect(d.query.mock.calls.at(-1)?.[0]).toBe('COMMIT');expect(d.release).toHaveBeenCalled();
    await expect(claim!.beforeHandoff()).rejects.toThrow('EMAIL_HANDOFF_ALREADY_ATTEMPTED');retire();
    await claim!.settle({outcome:'accepted',reason:'UPSTREAM_ACCEPTED',stage:'settled',dispatched:true});expect(d.get()?.state).toBe('accepted');
    await claim!.settle({outcome:'unknown',reason:'UNKNOWN_RESULT',stage:'settled',dispatched:true});expect(d.get()?.state).toBe('accepted');
  });
  it('suppresses disabled policy and refuses a retired capture or second handoff',async()=>{
    const d=delivery();const {c,retire}=capture();const repo=new EmailRepository(d.pool,{assertOwnership:()=>{}});
    const claim=await repo.claimSms('sms_new',c);retire();await expect(claim!.beforeHandoff()).rejects.toThrow('CONFIG_CHANGED');expect(d.get()?.state).toBe('prepared');
    await claim!.settle({outcome:'suppressed',reason:'CONFIG_CHANGED',stage:'admission',dispatched:false});expect(d.get()?.state).toBe('suppressed');
    const e=delivery();e.disable();expect(await new EmailRepository(e.pool,{assertOwnership:()=>{}}).claimSms('sms_new',capture().c)).toBeNull();expect(e.get()?.state).toBe('suppressed');
  });
  it('does not settle from a retired Core ownership generation',async()=>{
    const d=delivery();let owner=true;const repo=new EmailRepository(d.pool,{assertOwnership:()=>{if(!owner)throw new Error('OWNERSHIP_LOST');}});
    const claim=await repo.claimSms('sms_new',capture().c);await claim!.beforeHandoff();owner=false;const count=d.query.mock.calls.length;
    await expect(claim!.settle({outcome:'accepted',reason:'UPSTREAM_ACCEPTED',stage:'settled',dispatched:true})).rejects.toThrow('OWNERSHIP_LOST');
    expect(d.query.mock.calls.length).toBe(count);expect(d.get()?.state).toBe('handoff');
  });
  it('never authorizes network after uncertain handoff commit, and conservatively keeps original unknown',async()=>{
    const d=delivery();const c=capture().c;const claim=await new EmailRepository(d.pool,{assertOwnership:()=>{}}).claimSms('sms_new',c);
    d.failCommit();await expect(claim!.beforeHandoff()).rejects.toThrow('Transaction COMMIT outcome is uncertain');
    await claim!.settle({outcome:'suppressed',reason:'COMMIT_UNKNOWN',stage:'handoff',dispatched:false});expect(d.get()?.state).toBe('unknown');
    await expect(claim!.beforeHandoff()).rejects.toThrow('EMAIL_HANDOFF_ALREADY_ATTEMPTED');
  });
  it('unknown/rejected alerts never remind; accepted due current episodes overwrite one attempt; closed episodes stop',async()=>{
    const d=delivery('alert');const c=capture().c;const repo=new EmailRepository(d.pool,{assertOwnership:()=>{}});
    d.set({...result(),state:'unknown',attemptId:requestId,settledAt:time});d.setDue();expect(await repo.claimAlert('al_fixture',c)).toBeNull();
    d.set({...result(),state:'accepted',attemptId:requestId,settledAt:time});const claim=await repo.claimAlert('al_fixture',c);expect(claim).not.toBeNull();
    expect(d.get()?.attemptId).not.toBe(requestId);expect(claim!.message.text).not.toMatch(/synthetic SMS body|detail|secret/);
    d.close();await expect(claim!.beforeHandoff()).rejects.toThrow('EMAIL_HANDOFF_REFUSED');
  });
});

describe('bounded current mailbox UIDL set',()=>{
  function mailbox(){let initialized=false,seen:string[]=[],blocked:string|null=null;const activated=Date.parse(time);
    const d=database((sql,args)=>{
      if(sql.startsWith('SELECT 1 FROM email_configuration'))return {rows:[],rowCount:1};
      if(sql.startsWith('SELECT initialized')||sql.startsWith('SELECT seen_uidls'))return {rows:[{initialized,seen_uidls:seen,activatedAt:String(activated),blocked_reason:blocked}],rowCount:1};
      if(sql.startsWith('UPDATE email_mailbox_state SET initialized')){initialized=true;seen=JSON.parse(args[1] as string);return {rows:[{activatedAt:String(activated)}],rowCount:1};}
      if(sql.startsWith('UPDATE email_mailbox_state SET seen_uidls')){seen=JSON.parse(args[1] as string);return {rows:[],rowCount:1};}
      if(sql.startsWith('UPDATE email_mailbox_state SET blocked_reason')){blocked=args[1] as string;return {rows:[],rowCount:1};}
      throw new Error('Unexpected synthetic mailbox query');
    });return {...d,seen:()=>seen,blocked:()=>blocked};
  }
  it('first poll baselines without RETR; batches retain unprocessed mail and only mark processed hashes',async()=>{
    const d=mailbox();const c=capture().c;const repo=new EmailRepository(d.pool,{assertOwnership:()=>{}});
    const old=[{number:1,uidl:'old'}];expect(await repo.beginUidl(c,old)).toEqual({baseline:true,activatedAt:Date.parse(time),newItems:[]});
    const list=[...old,...Array.from({length:20},(_,i)=>({number:i+2,uidl:'new-'+i}))];
    const next=await repo.beginUidl(c,list);expect(next.newItems).toHaveLength(16);expect(d.seen()).toEqual([hash('old')]);
    for(const x of next.newItems)await repo.markUidl(c,x.uidl);
    expect((await repo.beginUidl(c,list)).newItems.map(x=>x.uidl)).toEqual(['new-16','new-17','new-18','new-19']);
    expect(d.seen().join('')).not.toMatch(/old|new-/);expect(d.query.mock.calls.map(([sql])=>sql).join(' ')).not.toMatch(/RETR|DELE|INSERT INTO.*mail/i);
    await repo.beginUidl(c,list.slice(1));expect(d.seen()).not.toContain(hash('old'));
  });
  it('blocks duplicates, incomplete/invalid numbering, oversized lists/messages with no truncation or LRU',async()=>{
    for(const [list,reason] of [[[{number:1,uidl:'a'},{number:1,uidl:'b'}],'MAILBOX_INVALID'],
      [[{number:1,uidl:'same'},{number:2,uidl:'same'}],'MAILBOX_INVALID'],[[{number:1,uidl:'x',size:131073}],'MAILBOX_LIMIT'],
      [Array.from({length:2049},(_,i)=>({number:i+1,uidl:String(i)})),'MAILBOX_LIMIT']] as const){
      const d=mailbox();const repo=new EmailRepository(d.pool,{assertOwnership:()=>{}});await expect(repo.beginUidl(capture().c,[...list])).rejects.toThrow(reason);expect(d.blocked()).toBe(reason);
    }
  });
});

function command():EmailCommand{return {installationId,epoch,keyId,requestId,issuedAt:Date.parse(time),expiresAt:Date.parse(time)+60000,deviceId,simId,to:'+8613800138000',body:'synthetic command 🙂'};}
describe('verified command admission on original SMS records',()=>{
  it('locks configuration, exact device then SIM, uses database-clock expiry and caps queued work',async()=>{
    let saved:unknown[]|undefined;const d=database((sql,args)=>{
      if(sql.startsWith('SELECT 1 FROM email_configuration')||sql.startsWith('SELECT id FROM device')||sql.startsWith('SELECT id FROM sim')||sql.startsWith('SELECT 1 FROM sim'))return {rowCount:1,rows:[]};
      if(sql.includes('t.payload_hash AS hash'))return {rowCount:saved?1:0,rows:saved?[{hash:saved[6],deviceId,origin:'email',state:'queued',localFailure:false}]:[]};
      if(sql.startsWith('SELECT value'))return {rows:[{value:500}],rowCount:1};if(sql.startsWith('SELECT count'))return {rows:[{n:9}],rowCount:1};
      if(sql.startsWith('INSERT INTO sms_task')){saved=args;return {rows:[{state:'queued'}],rowCount:1};}return {rows:[],rowCount:1};
    });const repo=new EmailRepository(d.pool,{assertOwnership:()=>{}});const c=capture().c;
    expect(await repo.acceptCommand(c,command())).toEqual({state:'queued',deviceId});expect(saved?.[8]).toBeNull();
    expect(await repo.acceptCommand(c,command())).toEqual({state:'duplicate',deviceId});expect(await repo.acceptCommand(c,{...command(),body:'different'})).toEqual({state:'conflict'});
    const queries=d.query.mock.calls.map(([sql])=>sql);expect(queries.findIndex(s=>s.startsWith('SELECT 1 FROM email_configuration'))).toBeLessThan(queries.findIndex(s=>s.startsWith('SELECT id FROM device')));
    expect(queries.findIndex(s=>s.startsWith('SELECT id FROM device'))).toBeLessThan(queries.findIndex(s=>s.startsWith('SELECT id FROM sim')));
    expect(queries.find(s=>s.startsWith('SELECT 1 FROM sim'))).toContain('clock_timestamp()');expect(saved?.[7]).toBe(command().expiresAt);
  });
  it('persists offline/unready and queue-full UUID rejection; repeated request can never become queued',async()=>{
    for(const offline of [true,false]){let saved:unknown[]|undefined;const d=database((sql,args)=>{
      if(sql.startsWith('SELECT 1 FROM email_configuration')||sql.startsWith('SELECT id FROM device')||sql.startsWith('SELECT id FROM sim'))return {rowCount:1,rows:[]};
      if(sql.startsWith('SELECT 1 FROM sim'))return {rowCount:offline?0:1,rows:[]};
      if(sql.includes('t.payload_hash AS hash'))return {rowCount:saved?1:0,rows:saved?[{hash:saved[6],deviceId,origin:'email',state:'failed',localFailure:true}]:[]};
      if(sql.startsWith('SELECT value'))return {rows:[{value:10}],rowCount:1};if(sql.startsWith('SELECT count'))return {rows:[{n:10}],rowCount:1};
      if(sql.startsWith('INSERT INTO sms_task')){saved=args;return {rows:[{state:'failed'}],rowCount:1};}return {rows:[],rowCount:1};
    });const repo=new EmailRepository(d.pool,{assertOwnership:()=>{}});const c=capture().c;
      expect(await repo.acceptCommand(c,command())).toEqual({state:'rejected',deviceId});expect(saved?.[8]).toBe(offline?'SIM_NOT_READY':'QUEUE_FULL');
      expect(await repo.acceptCommand(c,command())).toEqual({state:'rejected',deviceId});expect(d.query.mock.calls.filter(([sql])=>sql.startsWith('INSERT INTO sms_task'))).toHaveLength(1);
    }
  });
  it('rejects invalid Unicode/NUL/scope/target before SQL and never treats short or emergency codes as E164',async()=>{
    const d=database(()=>{throw new Error('Must not query');});const repo=new EmailRepository(d.pool,{assertOwnership:()=>{}});const c=capture().c;
    for(const x of [{...command(),body:'\0x'},{...command(),body:'\uD800'},{...command(),to:'110'},{...command(),to:'12345'},
      {...command(),epoch:keyId},{...command(),simId:'sim_wrong'},{...command(),body:'x'.repeat(1001)},{...command(),extra:'data'}])expect(await repo.acceptCommand(c,x)).toEqual({state:'rejected'});
    expect(d.query).not.toHaveBeenCalled();
  });
});
