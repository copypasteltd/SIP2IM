import{it,expect,vi}from'vitest';
import{randomUUID}from'node:crypto';
import{IpcDecoder,decodeAdapterJson,encodeAdapterJson,encodeIpcFrame}from'@voipgw/protocol';
import{AdapterManager,type AdapterLoginDispatch}from'../src/channels/adapter-manager.js';
import{PersistentLoginOperations,LoginOperationRepository}from'../src/channels/login-persistent.js';
import{admittedLoginTransport}from'../src/channels/login-admission.js';
// Actual adapter implementation, with all public HTTP calls replaced by memory fixtures.
// @ts-expect-error Native .mjs adapter has no declaration file.
import{fixture,w21Body}from'../../adapters/qq/test/health-fixture.mjs';
const turn=()=>new Promise<void>(r=>setImmediate(r));
it('production admission plus real QQ backend exposes a QR while latched and requires correlated fresh offline proof',async()=>{
 const f=fixture();f.backend.wallNow=Date.now;const events:{type:string;payload:any}[]=[];const observations:any[]=[];const writes:any[]=[];let n=10;let manager:AdapterManager;
 const sendReport=(type:string,payload:any)=>{events.push({type,payload});connection.data(encodeIpcFrame({type:1,data:encodeAdapterJson({v:1,id:'ipc_'+String(n++).padStart(26,'0'),ts:Date.now(),type,payload})}));};
 const socket={write:(bytes:Uint8Array)=>{const frame=new IpcDecoder().push(bytes)[0]!;if(frame.type!==1)return;const message=decodeAdapterJson(frame.data);writes.push(message);if(message.type==='account.login'){
  const operation=f.operation(message.id);void Promise.resolve(f.backend.startLogin(message.payload,operation)).then((ok:boolean)=>sendReport('ack',{refId:message.id,ok,error:ok?null:'CHANNEL_UNAVAILABLE'}));
 }},destroy:vi.fn()};
 manager=new AdapterManager({onEvent:async(_p,m)=>{observations.push(m);},onDisconnect:async()=>{}});const connection=manager.attach('qq',socket);
 try{
  sendReport('adapter.hello',{platform:'qq',adapterVersion:'fixture',protocol:1});sendReport('capabilities',f.backend.capabilities());await turn();
  sendReport('account.state',await f.backend.accountState(f.connection));await turn();
  f.setSendBody(w21Body());await f.command();
  const failure=f.events.filter((e:any)=>e.type==='account.state').at(-1);sendReport(failure.type,failure.payload);await turn();expect(manager.captureQqText()).toBeNull();
  f.backend.publish=(type:string,payload:any)=>sendReport(type,payload);
  let row:{id:string;outcome:string|null}|null=null;const reserve=vi.fn(async()=>{const id=randomUUID();row={id,outcome:null};return id;});
  const repo={reserve,status:async()=>row?'unknown':'idle',inspect:async()=>row?{operationId:row.id,outcome:row.outcome}:null,recordTerminal:async(_p:string,id:string,outcome:string)=>{if(row?.id!==id)return false;row.outcome=outcome;return true;},releaseTerminal:async(_p:string,id:string)=>{if(row?.id!==id)return false;row=null;return true;},inspectRecovery:async()=>null};
  const operations=new PersistentLoginOperations(admittedLoginTransport(manager,()=>{}),repo as unknown as LoginOperationRepository);
  const result=await operations.execute('qq','account.login',{});await turn();await turn();expect(result.kind).toBe('ack');expect(row).toBeNull();
  const command=writes.find(x=>x.type==='account.login');expect(command.payload.businessContext.operationId).toMatch(/^[0-9a-f-]{36}$/);expect(events.filter(x=>x.type==='account.state').at(-1)?.payload.state).toBe('login_pending');expect(manager.loginStep('qq')).toMatchObject({step:'qr',qrPngBase64:'synthetic-png'});expect(manager.captureQqText()).toBeNull();
  const controller=f.backend.login;expect(await controller.poll()).toBe(false);await turn();expect(manager.captureQqText()).toBeNull();
  f.setLoginStatus({isLogin:false,isOffline:true,qrcodeurl:'https://synthetic.invalid/new',loginError:''});expect(await controller.poll()).toBe(false);await turn();expect(manager.loginStep('qq')).toMatchObject({qrPngBase64:'synthetic-png'});expect(manager.captureQqText()).toBeNull();
  const offline=events.filter(x=>x.type==='account.state'&&x.payload.businessHealth?.publicFreshQr===false).at(-1);expect(offline?.payload).toMatchObject({state:'login_pending',businessHealth:{source:'reauthentication',reason:'AUTHENTICATION_PENDING'}});
  f.setLoginStatus({isLogin:true,isOffline:false,qrcodeurl:'https://synthetic.invalid/new',loginError:''});expect(await controller.poll()).toBe(true);await turn();await turn();expect(manager.captureQqText()).not.toBeNull();expect(events.filter(x=>x.type==='account.state').at(-1)?.payload.businessHealth).toMatchObject({publicFreshQr:true,reason:'AUTHENTICATION_COMPLETED'});
 }finally{f.cleanup();manager.close();await turn();}
});
