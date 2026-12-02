import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {expect,it} from 'vitest';
import {migrate} from '../src/db/migrate.js';
import {transaction} from '../src/db/pool.js';
import {EmailConfigStore} from '../src/email/config.js';
import {generateCommand,verifyCommandMail} from '../src/email/command.js';
import {SmsAttemptRepository} from '../src/sms/attempt-repo.js';
import {allocateSmsCommandId} from '../src/sms/attempt-id.js';
import {EmailRepository,prepareEmailSmsForward,type EmailForwardResult} from '../src/email/repo.js';
import {defaultEmailConfig,emptyEmailHealth,type EmailCapture,type EmailCommand} from '../src/email/types.js';

const urlText=process.env.VOIPGW_TEST_DATABASE_URL;
const enabled=process.env.VOIPGW_TEST_EMAIL==='1'&&!!urlText;
// Explicitly dedicated EMPTY loopback database only. No DROP/cleanup and no external mail/SMS.
it.skipIf(!enabled)('upgrades 38 to 40 and verifies current email state and atomic original-SMS admission on PostgreSQL',async()=>{
  const url=new URL(urlText!);
  if(!['postgres:','postgresql:'].includes(url.protocol)||!['localhost','127.0.0.1','[::1]'].includes(url.hostname)
    ||!/^\/voipgw_test_[a-z0-9_]+$/.test(url.pathname)||url.search||url.hash)throw new Error('Dedicated loopback voipgw_test_* database required');
  const pool=new pg.Pool({connectionString:urlText,max:8,connectionTimeoutMillis:5000,statement_timeout:10000});
  try{
    const identity=await pool.query('SELECT current_database() AS name');
    if(identity.rows[0]?.name!==decodeURIComponent(url.pathname.slice(1)))throw new Error('Unexpected database identity');
    const exists=await pool.query("SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')");
    if(exists.rows[0]?.n!==0)throw new Error('Public schema must be empty; test never drops existing objects');
    const directory=resolve('migrations');const files=(await readdir(directory)).filter(f=>/^\d{4}_.+\.sql$/.test(f)).sort();
    // Apply the unchanged baseline first, then create records that must remain unobserved after this upgrade.
    for(const file of files.filter(f=>Number(f.slice(0,4))<=38))await transaction(pool,async client=>{
      await client.query(await readFile(resolve(directory,file),'utf8'));
    });
    await pool.query('CREATE TABLE schema_migration(version int primary key,applied_at timestamptz not null default now())');
    for(const file of files.filter(f=>Number(f.slice(0,4))<=38))await pool.query('INSERT INTO schema_migration(version) VALUES($1)',[Number(file.slice(0,4))]);
    const deviceId='dev_00000000000000000000000001',simId='sim_00000000000000000000000001';
    await pool.query("INSERT INTO device(id,name,online) VALUES($1,'synthetic email fixture',true)",[deviceId]);
    await pool.query("INSERT INTO sim(id,device_id,slot,sub_id,state) VALUES($1,$2,0,1,'ready')",[simId,deviceId]);
    await pool.query("INSERT INTO sms_message(id,device_id,direction,peer,peer_kind,body,occurred_at) VALUES('sms_email_old',$1,'in','synthetic','unknown','synthetic body',clock_timestamp())",[deviceId]);
    await pool.query("INSERT INTO alert(id,type,subject_type,subject_id,severity,state) VALUES('alr_email_old','device_offline','device',$1,'warning','open')",[deviceId]);
    await migrate(pool,directory);
    expect((await pool.query('SELECT version FROM schema_migration ORDER BY version')).rows.map(r=>r.version)).toEqual(files.map(f=>Number(f.slice(0,4))));
    const initial=(await pool.query('SELECT * FROM email_configuration WHERE id=true')).rows[0]!;
    expect(initial.config).toEqual(defaultEmailConfig());expect(initial.health).toEqual(emptyEmailHealth());expect(initial.secrets).toEqual({smtpPassword:null,pop3Password:null,commandKey:null});
    expect((await pool.query("SELECT email_forward_result FROM sms_message WHERE id='sms_email_old'")).rows[0]?.email_forward_result).toBeNull();
    expect((await pool.query("SELECT email_result FROM alert WHERE id='alr_email_old'")).rows[0]?.email_result).toBeNull();
    let scope={installationId:initial.installation_id as string,epoch:initial.epoch as string,revision:0};
    const value:EmailForwardResult={schemaVersion:1,state:'prepared',scope,attemptId:null,reason:'READY',stage:'admission',settledAt:null,createdAt:new Date().toISOString()};
    const probe=async(name:string,v:unknown)=>(await pool.query('SELECT '+name+'($1::jsonb) AS ok',[JSON.stringify(v)])).rows[0]?.ok;
    expect(await probe('valid_email_forward_result',value)).toBe(true);
    for(const key of Object.keys(value)){const missing={...value} as Record<string,unknown>;delete missing[key];expect(await probe('valid_email_forward_result',missing),key).toBe(false);}
    for(const malformed of [{...value,state:null},{...value,state:'pending'},{...value,reason:'raw secret'},{...value,body:'forbidden'},
      {...value,settledAt:'2026-02-30T00:00:00Z',state:'suppressed'},{...value,scope:{}},{...value,scope:{...scope,revision:'x'}},
      {...value,scope:{...scope,revision:null}},{...value,scope:{...scope,epoch:null}}])expect(await probe('valid_email_forward_result',malformed)).toBe(false);
    for(const malformed of [{},null,[],{...initial.config,enabled:null},{...initial.config,smtp:{}},
      {...initial.config,alerts:{minSeverity:'warning',reminderIntervalSec:299}},{...initial.config,pop3:{...initial.config.pop3,pollIntervalSec:null}}])expect(await probe('valid_email_config',malformed)).toBe(false);
    expect(await probe('valid_email_uidls',[])).toBe(true);expect(await probe('valid_email_uidls',['0'.repeat(64),'0'.repeat(64)])).toBe(false);
    expect(await probe('valid_email_health',{...emptyEmailHealth(),smtp:{state:'ready',reason:'READY',observedAt:null,secret:'forbidden'}})).toBe(false);
    const config=defaultEmailConfig();Object.assign(config,{enabled:true,smsForwardEnabled:true,smsCommandsEnabled:true,alertsEnabled:true});
    config.smtp={host:'smtp.example.invalid',port:465,security:'tls',username:'fixture',from:'gateway@example.invalid',recipients:['admin@example.invalid']};
    config.pop3={host:'pop3.example.invalid',port:995,security:'tls',username:'fixture',mailboxAddress:'commands@example.invalid',allowedSenders:['admin@example.invalid'],pollIntervalSec:60};
    const tokenHash=Buffer.alloc(32,1);const actor='adm_email_fixture';
    await pool.query("INSERT INTO admin(id,username,password_hash) VALUES($1,'synthetic-email-admin','synthetic-no-real-login')",[actor]);
    await pool.query("INSERT INTO admin_session(token_hash,admin_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 hour')",[tokenHash,actor]);
    const unauthorized=new EmailConfigStore(pool,{assertOwnership:()=>{}});await unauthorized.init();
    await expect(unauthorized.save({expectedRevision:0,config:defaultEmailConfig()},{actor:'different-admin',tokenHash})).rejects.toThrow('UNAUTHORIZED');
    expect((await pool.query('SELECT revision FROM email_configuration WHERE id=true')).rows[0]?.revision).toBe('0');await unauthorized.drain();
    const store=new EmailConfigStore(pool,{assertOwnership:()=>{}});await store.init();const oldCapture=store.capture()!;
    expect((await store.read()).config).toEqual(defaultEmailConfig());
    const saved=await store.save({expectedRevision:0,config,secrets:{smtpPassword:'synthetic-password',pop3Password:'synthetic-password',commandKey:Buffer.alloc(32,2).toString('base64url')}},{actor,tokenHash});
    expect(saved.revision).toBe(1);expect(saved.scope.epoch).not.toBe(scope.epoch);expect(oldCapture.isCurrent()).toBe(false);
    expect(JSON.stringify(saved)).not.toContain('synthetic-password');expect(saved.secrets).toEqual({smtpPasswordSet:true,pop3PasswordSet:true,commandKeySet:true});
    const c:EmailCapture=store.capture()!;scope={installationId:c.scope.installationId,epoch:c.scope.epoch,revision:c.scope.revision};
    await pool.query("UPDATE setting SET value='true'::jsonb WHERE key='sms_forward'");
    const repo=new EmailRepository(pool,{assertOwnership:()=>{}});
    await transaction(pool,async client=>{
      await client.query("INSERT INTO sms_message(id,device_id,direction,peer,peer_kind,body,occurred_at) VALUES('sms_email_new',$1,'in','synthetic','unknown','synthetic body',clock_timestamp())",[deviceId]);
      await prepareEmailSmsForward(client,'sms_email_new',scope);
    });
    const claims=await Promise.all([repo.claimSms('sms_email_new',c),repo.claimSms('sms_email_new',c)]);
    expect(claims.filter(Boolean)).toHaveLength(1);const claim=claims.find(Boolean)!;
    await claim.beforeHandoff();expect((await pool.query("SELECT email_forward_result->>'state' AS state FROM sms_message WHERE id='sms_email_new'")).rows[0]?.state).toBe('handoff');
    const unlocked=await pool.connect();try{await unlocked.query('BEGIN');await unlocked.query("SET LOCAL lock_timeout='250ms'");await unlocked.query("SELECT id FROM sms_message WHERE id='sms_email_new' FOR UPDATE");await unlocked.query('ROLLBACK');}finally{unlocked.release();}
    await claim.settle({outcome:'accepted',reason:'UPSTREAM_ACCEPTED',stage:'settled',dispatched:true});expect(await repo.claimSms('sms_email_new',c)).toBeNull();
    const baseline=await repo.beginUidl(c,[{number:1,uidl:'old-mail'}]);expect(baseline.baseline).toBe(true);expect(baseline.newItems).toEqual([]);
    const list=[{number:1,uidl:'old-mail'},...Array.from({length:20},(_,i)=>({number:i+2,uidl:'new-mail-'+i}))];
    const next=await repo.beginUidl(c,list);expect(next.newItems).toHaveLength(16);
    for(const item of next.newItems)await repo.markUidl(c,item.uidl);expect((await repo.beginUidl(c,list)).newItems).toHaveLength(4);
    const now=(await pool.query('SELECT floor(extract(epoch from clock_timestamp())*1000) AS now')).rows[0]!.now;
    const generated=generateCommand(c,{deviceId,simId,to:'+8613800138000',body:'synthetic signed command 🙂',expiresInSec:60},Number(now));
    const mail=Buffer.from(['From: admin@example.invalid','To: commands@example.invalid','Content-Type: text/plain; charset=utf-8','',generated.body].join('\r\n'));
    const verified=verifyCommandMail(c,mail,Number(now),baseline.activatedAt);expect(verified).not.toBeNull();const cmd:EmailCommand=verified!;
    const admitted=await Promise.all([repo.acceptCommand(c,cmd),repo.acceptCommand(c,cmd)]);expect(admitted.map(x=>x.state).sort()).toEqual(['duplicate','queued']);
    expect(await repo.acceptCommand(c,{...cmd,body:'conflicting synthetic body'})).toEqual({state:'conflict'});
    expect((await pool.query("SELECT count(*)::integer AS n FROM sms_task WHERE origin='email' AND email_request_id=$1",[cmd.requestId])).rows[0]?.n).toBe(1);
    const task=(await pool.query('SELECT id FROM sms_task WHERE email_request_id=$1',[cmd.requestId])).rows[0]!.id as string;
    const attempts=new SmsAttemptRepository(pool);const attempt=attempts.prepare({taskId:task,deviceId,simId,slot:0,subId:1,commandId:allocateSmsCommandId(),origin:'email',email:c});
    expect(await attempt.claim()).toBe(true);await attempt.markUnknown();
    const repeat=attempts.prepare({taskId:task,deviceId,simId,slot:0,subId:1,commandId:allocateSmsCommandId(),origin:'email',email:c});expect(await repeat.claim()).toBe(false);
    expect((await pool.query('SELECT state FROM sms_task WHERE id=$1',[task])).rows[0]?.state).toBe('unknown');
    await pool.query('UPDATE device SET online=false WHERE id=$1',[deviceId]);
    const refused={...cmd,requestId:randomUUID()};expect((await repo.acceptCommand(c,refused)).state).toBe('rejected');
    await pool.query('UPDATE device SET online=true WHERE id=$1',[deviceId]);expect((await repo.acceptCommand(c,refused)).state).toBe('rejected');
    const failed=(await pool.query("SELECT state,local_failure FROM sms_task WHERE email_request_id=$1",[refused.requestId])).rows[0];expect(failed).toEqual({state:'failed',local_failure:true});
    await pool.query("INSERT INTO alert(id,type,subject_type,subject_id,severity,state,detail) VALUES('alr_email_new','device_offline','device',$1,'warning','open','{\"token\":\"synthetic-do-not-email\"}')",[deviceId+'-new']);
    const alertClaim=await repo.claimAlert('alr_email_new',c);expect(alertClaim).not.toBeNull();expect(alertClaim!.message.text).not.toContain('synthetic-do-not-email');
    await alertClaim!.beforeHandoff();await alertClaim!.settle({outcome:'accepted',reason:'UPSTREAM_ACCEPTED',stage:'settled',dispatched:true});expect(await repo.claimAlert('alr_email_new',c)).toBeNull();
    await pool.query("UPDATE alert SET email_result=jsonb_set(email_result,'{settledAt}',to_jsonb(to_char((clock_timestamp()-interval '1 hour') AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'))) WHERE id='alr_email_new'");
    const reminder=await repo.claimAlert('alr_email_new',c);expect(reminder).not.toBeNull();await reminder!.beforeHandoff();await reminder!.settle({outcome:'unknown',reason:'UNKNOWN_RESULT',stage:'handoff',dispatched:true});expect(await repo.claimAlert('alr_email_new',c)).toBeNull();
    await transaction(pool,async client=>{await client.query("INSERT INTO sms_message(id,device_id,direction,peer,peer_kind,body,occurred_at) VALUES('sms_email_restart',$1,'in','synthetic','unknown','synthetic body',clock_timestamp())",[deviceId]);await prepareEmailSmsForward(client,'sms_email_restart',scope);});
    await repo.recoverInterrupted();expect((await pool.query("SELECT email_forward_result->>'state' AS state FROM sms_message WHERE id='sms_email_restart'")).rows[0]?.state).toBe('suppressed');
    expect((await pool.query("SELECT email_forward_result FROM sms_message WHERE id='sms_email_old'")).rows[0]?.email_forward_result).toBeNull();
    await store.drain();
  }finally{await pool.end();}
},90000);
