import type pg from 'pg';
import {describe,expect,it,vi} from 'vitest';
import {SmsAttemptRepository,type SmsAttemptClaim} from '../src/sms/attempt-repo.js';
import {SmsQueueRepository} from '../src/sms/queue-repo.js';
import type {SmsCommandAck} from '../src/sms/dispatch.js';
import {TransactionCommitUnknown} from '../src/db/pool.js';
import {emailTaskScope,failRetiredEmailSms,scopedEmailTask,sendAuthorizedEmailSms} from '../src/email/dispatch-authority.js';
import {defaultEmailConfig,emptyEmailHealth,type EmailScope,type EmailConfig,type EmailSecrets} from '../src/email/types.js';
import {EmailConfigStore,EmailConfigUnknown} from '../src/email/config.js';

const scope:EmailScope={installationId:'11111111-1111-4111-8111-111111111111',epoch:'22222222-2222-4222-8222-222222222222',keyId:'33333333-3333-4333-8333-333333333333',revision:7};
const target={taskId:'original-task',deviceId:'original-device',simId:'original-sim',slot:0,subId:3,commandId:'cmd_7ZZZZZZZZZ0000000000000001'};
const accepted:SmsCommandAck={ok:true,error:null};
const deferred=<T>()=>{let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve};};
type ConfigRow={installation_id:string;epoch:string;key_id:string;revision:number|string;config:{enabled:unknown;smsCommandsEnabled:unknown}};
type State={task:string;code:string|null;localFailure:boolean;reservation?:string;command?:string;invalidations:number};

// Offline scripted state fixture, not a PostgreSQL lock or query-execution emulator.
function fixture(initial:'queued'|'dispatched'='dispatched') {
  let state:State={task:initial,code:null,localFailure:false,invalidations:0,...(initial==='dispatched'?{reservation:target.commandId,command:target.commandId}:{})};
  let draft:State|undefined;
  let config:ConfigRow|undefined={installation_id:scope.installationId,epoch:scope.epoch,key_id:scope.keyId,revision:'7',config:{enabled:true,smsCommandsEnabled:true}};
  let taskScope:unknown=emailTaskScope(scope);
  let current=true;
  let expired=false;
  let futureTask=false;
  let simReady=true;
  let locked=false;
  let commitUnknown=false;
  let failInvalidation=false;
  let claimExpired=false;
  let eligibility=target;
  let hook:((sql:string)=>Promise<void>|void)|undefined;
  const events:string[]=[];
  const row=(value:object={})=>({rows:[value],rowCount:1});
  const none=()=>({rows:[],rowCount:0});
  const query=vi.fn(async(sql:string,args:unknown[]=[])=>{
    await hook?.(sql);
    if(sql==='BEGIN'){draft=structuredClone(state);events.push(sql);return {...none(),command:sql};}
    if(sql==='ROLLBACK'){draft=undefined;locked=false;events.push(sql);return {...none(),command:sql};}
    if(sql==='COMMIT'){state=draft!;draft=undefined;locked=false;events.push(sql);if(commitUnknown)throw new Error('synthetic lost COMMIT');return {...none(),command:sql};}
    if(sql.startsWith('SET '))return none();
    if(sql.startsWith('SELECT installation_id')){locked=!!config;events.push('config');return config?row(structuredClone(config)):none();}
    if(sql.startsWith('SELECT id FROM device')){events.push('device');return args[0]===eligibility.deviceId?row():none();}
    if(sql.startsWith('SELECT id FROM sim')){events.push('sim');return simReady&&args[0]===eligibility.simId&&args[1]===eligibility.deviceId&&args[2]===eligibility.slot&&args[3]===eligibility.subId?row():none();}
    if(sql.startsWith('SELECT t.id FROM sms_task')){
      events.push('task');
      const expectedState=sql.includes("t.state='queued'")?'queued':'dispatched';
      return args[0]===target.taskId&&args[1]===eligibility.deviceId&&args[2]===eligibility.simId&&draft?.task===expectedState?row():none();
    }
    if(sql.startsWith('SELECT 1 FROM sms_task')){
      events.push('authority');
      expect(args).toEqual([target.taskId,JSON.stringify(emailTaskScope(scope)),scope.installationId,scope.epoch,scope.revision,scope.keyId]);
      const exact=JSON.stringify(taskScope)===JSON.stringify(emailTaskScope(scope));
      return config&&exact&&config.installation_id===scope.installationId&&config.epoch===scope.epoch&&String(config.revision)===String(scope.revision)&&config.key_id===scope.keyId&&config.config.enabled===true&&config.config.smsCommandsEnabled===true&&!expired&&!futureTask?row():none();
    }
    if(sql.startsWith("UPDATE sms_task SET state='failed'")){
      if(!draft||draft.task!==args[1])return none();
      draft.task='failed';draft.code=expired?'EXPIRED':'EMAIL_CONFIG_CHANGED';draft.localFailure=true;return row();
    }
    if(sql.startsWith('SELECT e.payload'))return none();
    if(sql.startsWith('INSERT INTO sms_maintenance_admin_invalidation')){if(failInvalidation)throw new Error('synthetic unavailable invalidation');draft!.invalidations++;return row();}
    if(sql.startsWith('SELECT 1 FROM call_outbound_attempt'))return draft?.command?row():none();
    if(sql.startsWith('INSERT INTO command_namespace_reservation')){draft!.reservation=String(args[0]);return row();}
    if(sql.startsWith('INSERT INTO sms_dispatch_attempt')){draft!.command=String(args[2]);return row();}
    if(sql.startsWith("UPDATE sms_task SET state='dispatched'")){if(claimExpired)return none();draft!.task='dispatched';return row();}
    if(sql==='SELECT pg_current_xact_id()::text AS xid')return row({xid:'42'});
    if(sql.startsWith('SELECT t.id FROM sms_task t\n'))return none();
    throw new Error('Unexpected scripted SQL');
  });
  const release=vi.fn(()=>{events.push('release');});
  const pool={connect:async()=>({query,release})} as unknown as pg.Pool;
  const authority={scope,isCurrent:()=>current};
  const input:SmsAttemptClaim={...target,origin:'email',email:authority};
  return {pool,query,events,release,authority,input,locked:()=>locked,state:()=>state,
    config(patch:Partial<ConfigRow>|undefined){config=patch===undefined?undefined:{...config!,...patch};},
    taskScope(value:unknown){taskScope=value;},current(value:boolean){current=value;},expired(value=true){expired=value;},
    futureTask(value=true){futureTask=value;},simReady(value:boolean){simReady=value;},retarget(){eligibility={...target,deviceId:'replacement-device'};},
    hook(value:(sql:string)=>Promise<void>|void){hook=value;},commitUnknown(){commitUnknown=true;},failInvalidation(){failInvalidation=true;},claimExpired(){claimExpired=true;}};
}

describe('email final device-write authority',()=>{
  it('writes only the original target under config/device/SIM/task locks, then releases before awaiting ACK',async()=>{
    const f=fixture(),ack=deferred<SmsCommandAck>(),released=deferred<void>();
    f.release.mockImplementation(()=>{f.events.push('release');released.resolve();});
    const send=vi.fn(()=>{expect(f.locked()).toBe(true);f.events.push('write');return ack.promise;});
    let settled=false;
    const pending=sendAuthorizedEmailSms(f.pool,target,f.authority,()=>{},send).then(value=>{settled=true;return value;});
    await released.promise;
    expect(settled).toBe(false);
    expect(f.events).toEqual(['BEGIN','config','device','sim','task','authority','write','COMMIT','release']);
    expect(f.locked()).toBe(false);
    expect(send).toHaveBeenCalledOnce();
    const sim=f.query.mock.calls.find(([sql])=>sql.startsWith('SELECT id FROM sim'))!;
    expect(sim[0]).toContain('needs_review=false');expect(sim[0]).toContain("BETWEEN clock_timestamp()-interval '2 hours' AND clock_timestamp()");
    const claimed=f.query.mock.calls.find(([sql])=>sql.startsWith('SELECT t.id FROM sms_task'))!;
    expect(claimed[0]).toContain('JOIN command_namespace_reservation');expect(claimed[1]).toEqual([target.taskId,target.deviceId,target.simId,target.commandId]);
    ack.resolve(accepted);await expect(pending).resolves.toEqual(accepted);
  });

  const configPatches:Partial<ConfigRow>[]=[{installation_id:'different-installation'},{epoch:'different-epoch'},{revision:8},{key_id:'different-key'},
    {config:{enabled:false,smsCommandsEnabled:true}},{config:{enabled:true,smsCommandsEnabled:false}},{config:{enabled:'true',smsCommandsEnabled:true}}];
  it.each(configPatches)('refuses stale/disabled persisted config without sending or creating an ACK: %j',async patch=>{
    const f=fixture(),send=vi.fn(async()=>accepted);f.config(patch);
    await expect(sendAuthorizedEmailSms(f.pool,target,f.authority,()=>{},send)).rejects.toThrow('Original email SMS authority');
    expect(send).not.toHaveBeenCalled();expect(f.state()).toMatchObject({task:'failed',code:'EMAIL_CONFIG_CHANGED',localFailure:true,invalidations:1});
    expect(f.query.mock.calls.some(([sql])=>sql.includes('INSERT INTO sms_dispatch_ack'))).toBe(false);
  });
  it('treats a missing current config as refusal rather than default authority',async()=>{
    const f=fixture(),send=vi.fn(async()=>accepted);f.config(undefined);
    await expect(sendAuthorizedEmailSms(f.pool,target,f.authority,()=>{},send)).rejects.toThrow('authority no longer current');
    expect(send).not.toHaveBeenCalled();expect(f.state().task).toBe('failed');
  });
  it.each([{...emailTaskScope(scope),installationId:'other'},{...emailTaskScope(scope),epoch:'other'},{...emailTaskScope(scope),revision:8},
    {...emailTaskScope(scope),keyId:scope.keyId},{installationId:scope.installationId,epoch:scope.epoch},null])('requires the exact original persisted scope %j',async originalScope=>{
    const f=fixture(),send=vi.fn(async()=>accepted);f.taskScope(originalScope);
    await expect(sendAuthorizedEmailSms(f.pool,target,f.authority,()=>{},send)).rejects.toThrow('authority no longer current');
    expect(send).not.toHaveBeenCalled();expect(f.state().task).toBe('failed');
    const check=f.query.mock.calls.find(([sql])=>sql.startsWith('SELECT 1 FROM sms_task'))![0];
    expect(check).toContain('t.email_scope=$2::jsonb');expect(check).toContain("t.email_scope=jsonb_build_object('installationId'");
  });
  it.each(['expired','future-task'] as const)('rechecks database task time after all waits: %s',async reason=>{
    const f=fixture(),send=vi.fn(async()=>accepted);reason==='expired'?f.expired():f.futureTask();
    await expect(sendAuthorizedEmailSms(f.pool,target,f.authority,()=>{},send)).rejects.toThrow('authority no longer current');
    expect(send).not.toHaveBeenCalled();expect(f.state()).toMatchObject({task:'failed',localFailure:true});
    const check=f.query.mock.calls.find(([sql])=>sql.startsWith('SELECT 1 FROM sms_task'))![0];
    expect(check).toContain('t.expires_at>clock_timestamp()');expect(check).toContain('t.created_at<=clock_timestamp()');
  });
  it.each(['config','device','sim','task','authority'])('rechecks a capture invalidated during the %s wait',async where=>{
    const f=fixture(),entered=deferred<void>(),resume=deferred<void>(),send=vi.fn(async()=>accepted);
    const marker=where==='config'?'SELECT installation_id':where==='device'?'SELECT id FROM device':where==='sim'?'SELECT id FROM sim':where==='task'?'SELECT t.id FROM sms_task':'SELECT 1 FROM sms_task';
    f.hook(async sql=>{if(sql.startsWith(marker)){entered.resolve();await resume.promise;}});
    const pending=sendAuthorizedEmailSms(f.pool,target,f.authority,()=>{},send);await entered.promise;
    f.current(false);resume.resolve();await expect(pending).rejects.toThrow('authority no longer current');
    expect(send).not.toHaveBeenCalled();expect(f.state().task).toBe('failed');
  });
  it.each(['save-start','secrets-cleared','commit-unknown'])('last synchronous capture fence refuses %s after the final SQL check',async()=>{
    const f=fixture(),send=vi.fn(async()=>accepted);let admissions=0;
    await expect(sendAuthorizedEmailSms(f.pool,target,f.authority,()=>{if(++admissions===2)f.current(false);},send)).rejects.toThrow('authority no longer current');
    expect(send).not.toHaveBeenCalled();expect(f.state().localFailure).toBe(true);
  });
  it('does not recapture a fenced authority or retarget the frozen device',async()=>{
    const f=fixture(),send=vi.fn(async()=>accepted);f.current(false);
    await expect(sendAuthorizedEmailSms(f.pool,target,f.authority,()=>{},send)).rejects.toThrow('authority unavailable');
    expect(f.query).not.toHaveBeenCalled();f.current(true);f.retarget();
    await expect(sendAuthorizedEmailSms(f.pool,target,f.authority,()=>{},send)).rejects.toThrow('device no longer eligible');
    expect(send).not.toHaveBeenCalled();expect(f.state().task).toBe('dispatched');
  });
  it('does not write for a stale/future/review-required SIM observation',async()=>{
    const f=fixture(),send=vi.fn(async()=>accepted);f.simReady(false);
    await expect(sendAuthorizedEmailSms(f.pool,target,f.authority,()=>{},send)).rejects.toThrow('SIM no longer eligible');
    expect(send).not.toHaveBeenCalled();expect(f.events).toContain('ROLLBACK');
  });
  it('preserves a device NACK and propagates uncertain local commit without resending',async()=>{
    const f=fixture(),send=vi.fn(async()=>({ok:false,error:'SIM_NOT_READY'}));
    await expect(sendAuthorizedEmailSms(f.pool,target,f.authority,()=>{},send)).resolves.toEqual({ok:false,error:'SIM_NOT_READY'});
    const uncertain=fixture(),once=vi.fn(async()=>accepted);uncertain.commitUnknown();
    await expect(sendAuthorizedEmailSms(uncertain.pool,target,uncertain.authority,()=>{},once)).rejects.toBeInstanceOf(TransactionCommitUnknown);
    expect(once).toHaveBeenCalledOnce();
  });
  it('rolls back scope refusal if durable invalidation cannot be saved',async()=>{
    const f=fixture(),send=vi.fn(async()=>accepted);f.taskScope(null);f.failInvalidation();
    await expect(sendAuthorizedEmailSms(f.pool,target,f.authority,()=>{},send)).rejects.toThrow('synthetic unavailable invalidation');
    expect(f.state()).toMatchObject({task:'dispatched',invalidations:0});expect(send).not.toHaveBeenCalled();
  });
});

describe('email durable SMS claim',()=>{
  it('locks config before the original device/SIM/task, rechecks authority and fences COMMIT',async()=>{
    const f=fixture('queued');const attempt=new SmsAttemptRepository(f.pool).prepare(f.input);
    await expect(attempt.claim()).resolves.toBe(true);
    expect(f.events).toEqual(['BEGIN','config','device','sim','task','authority','COMMIT','release']);
    expect(f.state()).toMatchObject({task:'dispatched',reservation:target.commandId,command:target.commandId,invalidations:1});
    const sim=f.query.mock.calls.find(([sql])=>sql.startsWith('SELECT id FROM sim'))!;expect(sim[1]?.at(-1)).toBe(true);
    expect(sim[0]).toContain('needs_review=false AND last_seen_at<=clock_timestamp()');
    const update=f.query.mock.calls.find(([sql])=>sql.startsWith("UPDATE sms_task SET state='dispatched'"))![0];
    expect(update).toContain("origin<>'email' OR (expires_at>clock_timestamp()");
  });
  it.each(['missing-authority','stale-capture','retired-config','cross-scope','expired'] as const)('durably refuses queued %s without a reservation or replacement task',async reason=>{
    const f=fixture('queued');if(reason==='missing-authority')f.input.email=undefined;
    if(reason==='stale-capture')f.current(false);if(reason==='retired-config')f.config({epoch:'new'});
    if(reason==='cross-scope')f.taskScope({...emailTaskScope(scope),revision:8});if(reason==='expired')f.expired();
    const attempt=new SmsAttemptRepository(f.pool).prepare(f.input);await expect(attempt.claim()).resolves.toBe(false);
    await attempt.markUnknown();expect(f.state()).toMatchObject({task:'failed',localFailure:true,invalidations:1});
    expect(f.state().reservation).toBeUndefined();expect(f.state().command).toBeUndefined();
    expect(f.query.mock.calls.some(([sql])=>sql.startsWith('INSERT INTO sms_task'))).toBe(false);
  });
  it('does not claim a SIM with missing, stale, future or review-required evidence',async()=>{
    const f=fixture('queued');f.simReady(false);
    await expect(new SmsAttemptRepository(f.pool).prepare(f.input).claim()).resolves.toBe(false);
    expect(f.state()).toEqual({task:'queued',code:null,localFailure:false,invalidations:0});
  });
  it('rechecks epoch/config after a device lock wait rather than trusting a prior capture',async()=>{
    const f=fixture('queued'),entered=deferred<void>(),resume=deferred<void>();
    f.hook(async sql=>{if(sql.startsWith('SELECT id FROM device')){entered.resolve();await resume.promise;}});
    const pending=new SmsAttemptRepository(f.pool).prepare(f.input).claim();await entered.promise;f.current(false);resume.resolve();
    await expect(pending).resolves.toBe(false);expect(f.state().task).toBe('failed');
  });
  it.each(['save-start','clear','unknown'])('runs synchronous isCurrent at final claim COMMIT for %s',async()=>{
    const f=fixture('queued');f.hook(sql=>{if(sql==='SELECT pg_current_xact_id()::text AS xid')f.current(false);});
    await expect(new SmsAttemptRepository(f.pool).prepare(f.input).claim()).resolves.toBe(false);
    expect(f.state()).toEqual({task:'queued',code:null,localFailure:false,invalidations:0});
    expect(f.events).toContain('ROLLBACK');expect(f.events).not.toContain('COMMIT');
  });
  it('also checks request expiry in the dispatch transition after namespace/reservation waits',async()=>{
    const f=fixture('queued');f.claimExpired();await expect(new SmsAttemptRepository(f.pool).prepare(f.input).claim()).resolves.toBe(false);
    expect(f.state()).toEqual({task:'queued',code:null,localFailure:false,invalidations:0});
  });
});


describe('dispatch authority with the real EmailConfigStore fence',()=>{
  function storeFixture(){
    const config=defaultEmailConfig();config.enabled=true;config.smsCommandsEnabled=true;
    config.pop3={...config.pop3,host:'pop.fixture.test',username:'synthetic',mailboxAddress:'commands@fixture.test',allowedSenders:['admin@fixture.test']};
    let row={installation_id:scope.installationId,epoch:scope.epoch,key_id:scope.keyId,revision:'7',config,
      secrets:{smtpPassword:null,pop3Password:'synthetic-not-a-secret',commandKey:Buffer.alloc(32,1).toString('base64url')} as EmailSecrets,health:emptyEmailHealth()};
    const lock=deferred<void>(),waiting=deferred<void>();
    let loseCommit=false;
    const result=(rows:object[]=[])=>({rows,rowCount:rows.length});
    const query=vi.fn(async(sql:string,args:unknown[]=[])=>{
      if(sql.startsWith('INSERT INTO email_configuration'))return result();
      if(sql.startsWith('SELECT c.revision'))return result([structuredClone(row)]);
      if(['BEGIN','COMMIT','ROLLBACK'].includes(sql)){if(sql==='COMMIT'&&loseCommit)throw new Error('synthetic lost config commit');return {...result(),command:sql};}
      if(sql.includes('FROM admin_session'))return result([{}]);
      if(sql.startsWith('SELECT revision')){waiting.resolve();await lock.promise;return result([structuredClone(row)]);}
      if(sql.startsWith('UPDATE email_configuration SET revision')){row={...row,epoch:String(args[0]),key_id:String(args[1]),revision:'8',config:JSON.parse(String(args[2])) as EmailConfig,secrets:JSON.parse(String(args[3])) as EmailSecrets,health:JSON.parse(String(args[4]))};return result([{revision:'8'}]);}
      if(sql.startsWith('INSERT INTO email_mailbox_state'))return result();
      throw new Error('Unexpected store fixture SQL');
    });
    const pool={query,connect:async()=>({query,release(){}})} as unknown as pg.Pool;
    const store=new EmailConfigStore(pool,{assertOwnership:()=>{}});
    return {store,waiting,lock,config,loseCommit(){loseCommit=true;}};
  }
  it.each(['confirmed-clear','unknown-config-commit'] as const)('stops original socket write synchronously at save start for %s',async mode=>{
    const s=storeFixture();await s.store.init();const capture=s.store.capture()!;
    const f=fixture(),entered=deferred<void>(),resume=deferred<void>(),send=vi.fn(async()=>accepted);
    f.hook(async sql=>{if(sql.startsWith('SELECT id FROM device')){entered.resolve();await resume.promise;}});
    const sending=sendAuthorizedEmailSms(f.pool,target,capture,()=>{},send);await entered.promise;
    const disabled={...s.config,enabled:false,smsCommandsEnabled:false};if(mode==='unknown-config-commit')s.loseCommit();
    const saved=s.store.save({expectedRevision:7,config:disabled,secrets:{pop3Password:null,commandKey:null}},{actor:'synthetic-admin',tokenHash:Buffer.alloc(32,7)});
    expect(capture.isCurrent()).toBe(false);expect(capture.signal.aborted).toBe(true);expect(s.store.capture()).toBeNull();
    await s.waiting.promise;resume.resolve();await expect(sending).rejects.toThrow('authority no longer current');
    expect(send).not.toHaveBeenCalled();expect(f.state()).toMatchObject({task:'failed',localFailure:true});
    s.lock.resolve();
    if(mode==='unknown-config-commit'){await expect(saved).rejects.toBeInstanceOf(EmailConfigUnknown);expect(s.store.capture()).toBeNull();await expect(s.store.read()).rejects.toBeInstanceOf(EmailConfigUnknown);}
    else {const readback=await saved;expect(readback.secrets.commandKeySet).toBe(false);expect(readback.health.delivery).toBe('unobserved');expect(readback.health.pop3.state).toBe('disabled');}
    expect(capture.isCurrent()).toBe(false);await s.store.stop();
  });
});
describe('email queue SQL and old-scope settlement',()=>{
  it('uses exact JSON current-enabled scope in both queue queries without a new platform parameter',async()=>{
    const queued={...target,id:target.taskId,origin:'email',emailScope:emailTaskScope(scope),createdAt:'42'};
    const query=vi.fn(async(sql:string,_args:unknown[])=>({rows:sql.includes('JOIN LATERAL')?[queued]:[]}));
    const repo=new SmsQueueRepository({query} as unknown as pg.Pool);
    await expect(repo.queued(target.deviceId)).resolves.toEqual([{...queued,createdAt:42}]);await repo.queuedDevices(null);
    for(const [sql,args] of query.mock.calls){
      expect(sql).toContain("q.origin IN ('admin','api')");expect(sql).toContain("q.origin='command'");
      expect(sql).toContain("q.origin='email' AND NOT s.needs_review AND "+scopedEmailTask());
      expect(sql).toContain("c.config->'enabled'='true'::jsonb AND c.config->'smsCommandsEnabled'='true'::jsonb");
      expect(sql).toContain("q.email_scope=jsonb_build_object('installationId',c.installation_id::text,'epoch',c.epoch::text,'revision',c.revision)");
      expect(args).toHaveLength(3);expect(sql).not.toContain("platform='email'");
    }
    expect(query.mock.calls[0]![0]).toContain('t.email_scope AS "emailScope"');
    expect(query.mock.calls[0]![0]).toContain("t.origin='email' AND t.expires_at<=now()");
  });
  it.each(['queue-maintenance','email-only-helper'])('settles only bounded original queued tasks on offline devices through %s',async mode=>{
    const calls:string[]=[];
    const query=vi.fn(async(sql:string,args:unknown[]=[])=>{calls.push(sql);
      if(['BEGIN','COMMIT','ROLLBACK'].includes(sql))return {rows:[],rowCount:0,command:sql};
      if(sql.startsWith('SELECT t.id'))return {rows:[{id:'old-email',errorCode:'EMAIL_CONFIG_CHANGED'},{id:'lost-race',errorCode:'EMAIL_CONFIG_CHANGED'}],rowCount:2};
      if(sql.startsWith("UPDATE sms_task SET state='failed'"))return {rows:[],rowCount:args[0]==='old-email'?1:0};
      return {rows:[],rowCount:0};});
    const pool={connect:async()=>({query,release(){}})} as unknown as pg.Pool;
    await expect(mode==='queue-maintenance'?new SmsQueueRepository(pool).failRetired():failRetiredEmailSms(pool,()=>{})).resolves.toBe(1);
    const selection=calls.find(sql=>sql.startsWith('SELECT t.id'))!;
    expect(selection).toContain("t.state='queued'");expect(selection).toContain("t.origin='email' AND NOT "+scopedEmailTask('t'));
    expect(selection).toContain('FOR UPDATE OF t SKIP LOCKED LIMIT 100');expect(selection).not.toContain('d.online');
    expect(calls.findIndex(sql=>sql.startsWith('SELECT installation_id'))).toBeLessThan(calls.indexOf(selection));
    const failure=query.mock.calls.find(([sql])=>sql.startsWith("UPDATE sms_task SET state='failed'"))!;
    expect(failure[0]).toContain('local_failure=true');expect(failure[1]).toEqual(['old-email',mode==='queue-maintenance'?'EMAIL_CONFIG_CHANGED':'queued']);
    expect(calls.filter(sql=>sql.startsWith('INSERT INTO sms_maintenance_admin_invalidation'))).toHaveLength(1);
    expect(calls.at(-1)).toBe('COMMIT');expect(calls.some(sql=>sql.startsWith('INSERT INTO sms_task'))).toBe(false);
  });
});
