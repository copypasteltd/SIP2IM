import {it,expect} from 'vitest';
import {mkdtemp,readdir,copyFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {migrate} from '../src/db/migrate.js';
import {BusinessHealthStore,projectBusinessHealth} from '../src/channels/business-health.js';
import type {BusinessScope,BusinessHealthObservation,BusinessResult} from '@voipgw/protocol';
const text=process.env.VOIPGW_TEST_DATABASE_URL;
it.skipIf(process.env.VOIPGW_TEST_HEALTH_UPGRADE!=='1'||!text)('upgrades 0.1.0 records without replay and preserves authentication failure after process recovery on real PostgreSQL',async()=>{
 const url=new URL(text!);if(!['postgres:','postgresql:'].includes(url.protocol)||!['127.0.0.1','localhost'].includes(url.hostname)||!/^\/sip2im_011_test_upgrade_[a-f0-9]+$/.test(url.pathname)||url.search||url.hash)throw Error('Dedicated empty upgrade test database required');
 const pool=new pg.Pool({connectionString:text,max:4,connectionTimeoutMillis:5000,statement_timeout:10000});const temporary=await mkdtemp(join(tmpdir(),'sip2im-upgrade-'));
 try{
  const count=await pool.query("SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','S','m','f')");expect(count.rows[0].count).toBe(0);
  const files=(await readdir(resolve('migrations'))).filter(n=>/^\d{4}_.+\.sql$/.test(n)).sort();for(const file of files.filter(n=>Number(n.slice(0,4))<=36))await copyFile(resolve('migrations',file),join(temporary,file));
  await migrate(pool,temporary);expect((await pool.query('SELECT count(*)::int AS n FROM schema_migration')).rows[0].n).toBe(36);
  await pool.query("INSERT INTO device(id,name)VALUES('dev_upgrade_fixture','Upgrade fixture')");
  await pool.query("INSERT INTO sms_message(id,device_id,direction,peer,peer_kind,body,event_id,occurred_at)VALUES('sms_upgrade_fixture','dev_upgrade_fixture','in','+12025550111','e164','Synthetic only','evt_upgrade_fixture',now())");
  await migrate(pool,resolve('migrations'));expect((await pool.query('SELECT count(*)::int AS n FROM schema_migration')).rows[0].n).toBe(files.length);
  const old=(await pool.query('SELECT qq_forward_result,telegram_forward_result FROM sms_message WHERE id=$1',['sms_upgrade_fixture'])).rows[0];expect(old).toEqual({qq_forward_result:null,telegram_forward_result:null});
  const store=new BusinessHealthStore(pool,{ownsDatabase:()=>true});await store.init();store.attach('qq',1);const scope:BusinessScope={instanceId:randomUUID(),connectionId:randomUUID(),accountId:'123456789',authEpoch:randomUUID()};const fence={generation:1,isCurrent:()=>true};const observation:BusinessHealthObservation={version:1,scope,operationId:randomUUID(),sequence:1,observedAt:Date.now(),source:'startup',authentication:'needs_revalidation',reason:'STARTUP_UNVERIFIED'};
  await store.observe('qq',{state:'logged_in',selfId:scope.accountId,businessHealth:observation},fence);
  const rejected:BusinessResult={version:1,scope,operationId:'ipc_01ARZ3NDEKTSV4RRFFQ69G5FAV',outcome:'rejected',errorClass:'auth_required',stage:'kernel_response',dispatch:'none',reason:'QQ_AUTH_REQUIRED',httpStatus:200,retcode:200,kernelResult:-10003};
  await store.result('qq',rejected,'text',fence);await store.drain();expect(store.current('qq')?.authLatched).toBe(true);
  const recovered=new BusinessHealthStore(pool,{ownsDatabase:()=>true});await recovered.init();expect(recovered.current('qq')?.authLatched).toBe(true);recovered.attach('qq',2);
  await recovered.observe('qq',{state:'logged_in',selfId:scope.accountId},{generation:2,isCurrent:()=>true});expect(recovered.current('qq')?.authentication).toBe('reauth_required');
  const projected=projectBusinessHealth({snapshot:recovered.current('qq'),transport:'connected',reportedState:'logged_in',isCurrent:true,smsForwardingEnabled:true,smsCommandsEnabled:true,paired:true,consent:true});expect(projected.smsForwarding.state).toBe('blocked');expect(projected.recommendedAction).toBe('reauthenticate');
  const final=(await pool.query('SELECT qq_forward_result,telegram_forward_result FROM sms_message WHERE id=$1',['sms_upgrade_fixture'])).rows[0];expect(final).toEqual(old);
  await recovered.drain();
 }finally{await pool.end();await rm(temporary,{recursive:true,force:true});}
});
