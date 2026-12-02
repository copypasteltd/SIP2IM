import {readFile}from'node:fs/promises';
import {it,expect,vi}from'vitest';
import type pg from'pg';
import{DeviceEvents}from'../src/devices/events.js';
import type{EmailIntent}from'../src/email/types.js';
const deferred=<T>()=>{let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return{promise,resolve};};
it('captures new inbound email authority once before any pool wait and never for other event types',async()=>{
 const first:EmailIntent={installationId:'00000000-0000-4000-8000-000000000001',epoch:'00000000-0000-4000-8000-000000000002',revision:1};let current:EmailIntent|null=first;
 const waiting=deferred<pg.PoolClient>();const capture=vi.fn(()=>current);const query=vi.fn(async(sql:string)=>({rowCount:0,rows:[],command:sql==='COMMIT'?'COMMIT':sql==='ROLLBACK'?'ROLLBACK':'SELECT'}));const client={query,release:vi.fn()}as unknown as pg.PoolClient;
 const connect=vi.fn(()=>waiting.promise);const events=new DeviceEvents({connect}as unknown as pg.Pool,{emailForwardIntent:capture});
 const work=events.handle('dev_fixture',{type:'sms.received',id:'evt_fixture',ts:1,payload:{}});expect(capture).toHaveBeenCalledOnce();expect(connect).toHaveBeenCalledOnce();current={...first,epoch:'00000000-0000-4000-8000-000000000003',revision:2};waiting.resolve(client);await expect(work).resolves.toBe('rejected');expect(capture).toHaveBeenCalledOnce();
 await events.handle('dev_fixture',{type:'status.snapshot',id:'evt_status',ts:1,payload:{}});expect(capture).toHaveBeenCalledOnce();
});
it('wires email lifecycle, original SMS dispatch and admin-only routes without becoming a voice platform',async()=>{
 const source=await readFile(new URL('../src/main.ts',import.meta.url),'utf8');
 expect(source).toContain('await emailStore.init();');expect(source).toContain('lifecycle.defer(()=>emailStore.drain(),{critical:true});');expect(source).toContain('transportLifecycle.defer(()=>emailRuntime!.stop(),{critical:true});');expect(source.indexOf('await emailStore.init();')).toBeLessThan(source.indexOf('new DeviceEvents('));expect(source.indexOf('await emailRuntime.start();')).toBeLessThan(source.indexOf('await app.listen('));
 expect(source).toContain('registerEmailRoutes(app,emailStore,');expect(source).toContain('sendAuthorizedEmailSms(pool,identity,emailAuthority,finalWrite,()=>transport.send(finalWrite))');expect(source).toContain("if(t.origin==='email'&&(!emailCapture");expect(source).toContain("if(stopping.aborted)return;");expect(source).not.toContain("onCommand('email'");
});
it('does not manufacture an email forward intent from old SMS or duplicate events',async()=>{
 const source=await readFile(new URL('../src/devices/inbound-sms.ts',import.meta.url),'utf8');expect(source).toContain('if (options.emailForwardIntent) await prepareEmailSmsForward(client,smsId,options.emailForwardIntent);');expect(source.indexOf("return 'duplicate';")).toBeLessThan(source.indexOf('await prepareEmailSmsForward'));expect(source).not.toMatch(/UPDATE sms_message[\s\S]*WHERE email_forward_result IS NULL/);
});
