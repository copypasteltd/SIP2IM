import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import pg from 'pg';
import {expect,it} from 'vitest';
import {migrate} from '../src/db/migrate.js';
import {QqText} from '../src/channels/qq-text.js';
import {prepareQqSmsForward,type SmsForwardResult} from '../src/channels/sms-forward-results.js';
import type {BusinessScope} from '@voipgw/protocol';

// Explicitly dedicated, empty, loopback database only. No cleanup/drop and no real messages.
const urlText=process.env.VOIPGW_TEST_DATABASE_URL;
const enabled=process.env.VOIPGW_TEST_SMS_FORWARD==='1'&&!!urlText;
it.skipIf(!enabled)('validates migration 0038 and serializes a synthetic QQ forward on real PostgreSQL',async()=>{
  const url=new URL(urlText!);
  if(!['postgres:','postgresql:'].includes(url.protocol)||!['localhost','127.0.0.1','[::1]'].includes(url.hostname)
    ||!/^\/voipgw_test_[a-z0-9_]+$/.test(url.pathname)||url.search||url.hash)throw new Error('Dedicated loopback voipgw_test_* database required');
  const pool=new pg.Pool({connectionString:urlText,max:6,connectionTimeoutMillis:5000,statement_timeout:10000});
  try{
    const identity=await pool.query('SELECT current_database() AS name');
    if(identity.rows[0]?.name!==decodeURIComponent(url.pathname.slice(1)))throw new Error('Unexpected database identity');
    const exists=await pool.query("SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')");
    if(exists.rows[0]?.n!==0)throw new Error('Dedicated public schema must be empty; this test never drops existing objects');
    await migrate(pool,resolve('migrations'));
    const migrations=(await readdir(resolve('migrations'))).filter(f=>/^\d{4}_.+\.sql$/.test(f)).sort();
    expect((await pool.query('SELECT version FROM schema_migration ORDER BY version')).rows.map(r=>r.version)).toEqual(migrations.map(f=>Number(f.slice(0,4))));
    const time='2026-12-02T12:00:00.000Z';
    const valid:SmsForwardResult={schemaVersion:1,state:'suppressed',scope:null,attemptId:null,reason:'not_ready',stage:'admission',settledAt:time,noRetry:true};
    const probe=async(value:unknown)=>(await pool.query('SELECT valid_sms_forward_result($1::jsonb) AS ok',[JSON.stringify(value)])).rows[0]?.ok;
    expect((await pool.query('SELECT valid_sms_forward_result(NULL::jsonb) AS ok')).rows[0]?.ok).toBe(true);
    expect(await probe(valid)).toBe(true);
    for(const key of Object.keys(valid)){const missing={...valid} as Record<string,unknown>;delete missing[key];expect(await probe(missing),key).toBe(false);}
    const malformed=[null,{},[],{...valid,state:null},{...valid,schemaVersion:null},{...valid,noRetry:null},{...valid,noRetry:false},
      {...valid,state:'pending'},{...valid,reason:'token body'},{...valid,body:'forbidden copy'},{...valid,settledAt:null},
      {...valid,settledAt:'2026-02-30T12:00:00Z'},{...valid,scope:{}},{...valid,scope:{accountId:'a',authEpoch:null,scope:null,pairId:null}},
      {...valid,scope:{accountId:null,authEpoch:null,scope:null,pairId:null,policyRevision:null}}];
    for(const value of malformed)expect(await probe(value),JSON.stringify(value)).toBe(false);
    await pool.query("INSERT INTO device(id,name,online) VALUES('dev_forward_fixture','Synthetic',true)");
    await pool.query("UPDATE channel SET state='logged_in',self_id='30003' WHERE platform='qq'");
    await pool.query("INSERT INTO paired_user(id,platform,platform_user_id) VALUES('pair_forward_fixture','qq','10001')");
    await pool.query("INSERT INTO sms_message(id,event_id,device_id,direction,peer,peer_kind,body,parts,occurred_at) VALUES('sms_old_fixture','evt_old_fixture','dev_forward_fixture','in','synthetic','unknown','synthetic body',1,now())");
    const scope:BusinessScope={instanceId:'00000000-0000-4000-8000-000000000001',connectionId:'00000000-0000-4000-8000-000000000002',accountId:'30003',authEpoch:'00000000-0000-4000-8000-000000000003'};
    const intent={accountId:scope.accountId,authEpoch:scope.authEpoch,scope};
    let writes=0;const operationId='00000000-0000-4000-8000-000000000004';
    const worker=new QqText({pool,features:{smsForward:true,smsCommands:false},capture:()=>({...intent,isCurrent:()=>true,
      send:async(_user,_text,admit)=>{await admit();
        const state=await pool.query("SELECT qq_forward_result->>'state' AS state FROM sms_message WHERE id='sms_new_fixture'");expect(state.rows[0]?.state).toBe('handoff');
        // A different connection can lock the row before the ACK; the sender holds no SQL lock.
        const check=await pool.connect();try{await check.query('BEGIN');await check.query("SET LOCAL lock_timeout='250ms'");
          await check.query("SELECT id FROM sms_message WHERE id='sms_new_fixture' FOR UPDATE");await check.query('ROLLBACK');}finally{check.release();}
        writes++;return {ok:true,refId:operationId,error:null,result:{version:1,scope,operationId,outcome:'accepted',errorClass:'none',stage:'upstream_acceptance',dispatch:'accepted',reason:'UPSTREAM_ACCEPTED',upstreamMessageId:'synthetic_upstream'}};}}),
      currentScope:()=>intent,assertAdmission:()=>{},assertOwnership:()=>{},createSms:async()=>null,wakeDevice:()=>{}});
    await worker.forward('evt_old_fixture');expect(writes).toBe(0);
    const client=await pool.connect();try{await client.query('BEGIN');
      await client.query("INSERT INTO sms_message(id,event_id,device_id,direction,peer,peer_kind,body,parts,occurred_at) VALUES('sms_new_fixture','evt_new_fixture','dev_forward_fixture','in','synthetic','unknown','synthetic body',1,now())");
      await prepareQqSmsForward(client,'sms_new_fixture',intent);await client.query('COMMIT');}finally{client.release();}
    await Promise.all([worker.forward('evt_new_fixture'),worker.forward('evt_new_fixture')]);expect(writes).toBe(1);
    expect((await pool.query("SELECT qq_forward_result->>'state' AS state FROM sms_message WHERE id='sms_new_fixture'")).rows[0]?.state).toBe('accepted');
    await worker.recoverInterrupted();await worker.forward('evt_old_fixture');expect(writes).toBe(1);
    expect((await pool.query("SELECT qq_forward_result FROM sms_message WHERE id='sms_old_fixture'")).rows[0]?.qq_forward_result).toBeNull();
    expect(await readFile(resolve('migrations/0038_sms_forward_results.sql'),'utf8')).not.toMatch(/CREATE TABLE|INSERT INTO sms_message/i);
    await worker.stop();
  }finally{await pool.end();}
},60000);
