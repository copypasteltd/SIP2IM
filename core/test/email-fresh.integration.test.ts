import{readdir}from'node:fs/promises';
import{resolve}from'node:path';
import pg from'pg';
import{it,expect,vi}from'vitest';
import{migrate}from'../src/db/migrate.js';
import{EmailConfigStore}from'../src/email/config.js';
import{EmailRepository}from'../src/email/repo.js';
import{EmailRuntime}from'../src/email/runtime.js';
import{defaultEmailConfig}from'../src/email/types.js';
const text=process.env.VOIPGW_TEST_DATABASE_URL;
it.skipIf(process.env.VOIPGW_TEST_EMAIL_FRESH!=='1'||!text)('fresh native PostgreSQL installs all 41 migrations with email disabled and no side effects',async()=>{
 const url=new URL(text!);if(!['postgres:','postgresql:'].includes(url.protocol)||url.hostname!=='127.0.0.1'||url.port!=='57891'||!/^\/voipgw_test_email_fresh_[a-z0-9_]+$/.test(url.pathname)||url.search||url.hash)throw Error('Dedicated empty local email database required');
 const pool=new pg.Pool({connectionString:text,max:3,connectionTimeoutMillis:5000,statement_timeout:15000});
 try{
  expect((await pool.query("SELECT count(*)::int n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN('r','p','v','m','S','f')")).rows[0].n).toBe(0);
  await migrate(pool,resolve('migrations'));const files=(await readdir(resolve('migrations'))).filter(f=>/^\d{4}_.+\.sql$/.test(f));expect(files).toHaveLength(41);expect((await pool.query('SELECT count(*)::int n FROM schema_migration')).rows[0].n).toBe(41);
  const store=new EmailConfigStore(pool,{assertOwnership:()=>{}});await store.init();expect((await store.read()).config).toEqual(defaultEmailConfig());expect((await store.read()).secrets).toEqual({smtpPasswordSet:false,pop3PasswordSet:false,commandKeySet:false});expect((await store.read()).health.mailbox.state).toBe('uninitialized');
  const repo=new EmailRepository(pool,{assertOwnership:()=>{}});const send=vi.fn(),checkSmtp=vi.fn(),openPop3=vi.fn(),wake=vi.fn();const runtime=new EmailRuntime({store,repo,assertAdmission:()=>{},wakeDevice:wake,publish:async()=>{},transports:{send,checkSmtp,openPop3}});
  await runtime.start();await runtime.tick();await runtime.tick();expect(send).not.toHaveBeenCalled();expect(openPop3).not.toHaveBeenCalled();expect(checkSmtp).not.toHaveBeenCalled();expect(wake).not.toHaveBeenCalled();
  const checked=await runtime.check(store.capture()!);expect(checked.smtp.state).toBe('disabled');expect(checked.pop3.state).toBe('disabled');expect(send).not.toHaveBeenCalled();expect(openPop3).not.toHaveBeenCalled();
  await pool.query("INSERT INTO device(id,name)VALUES('dev_email_fresh','Synthetic only')");await pool.query("INSERT INTO sms_message(id,device_id,direction,peer,peer_kind,body,occurred_at)VALUES('sms_email_fresh','dev_email_fresh','in','synthetic','unknown','synthetic only',now())");await pool.query("INSERT INTO alert(id,type,subject_type,subject_id,severity,state)VALUES('alr_email_fresh','device_offline','device','dev_email_fresh','warning','open')");
  expect((await pool.query("SELECT email_forward_result FROM sms_message WHERE id='sms_email_fresh'")).rows[0].email_forward_result).toBeNull();expect((await pool.query("SELECT email_result FROM alert WHERE id='alr_email_fresh'")).rows[0].email_result).toBeNull();
  await runtime.stop();await store.drain();
 }finally{await pool.end();}
},120000);
