import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NapCatLoginController, MAX_LOGIN_TTL_MS, loginRefusal } from '../src/napcat-login.mjs';
import { deferred, flush } from './health-fixture.mjs';
const online={state:'online',isLogin:true,isOffline:false},offline={state:'offline',isLogin:false,isOffline:true};
function fixture(options={}) {
  let time=0,connected=true,seq=0,loggedOut=0,authenticated=0;const timers=new Map(),events=[],calls=[];
  const client=options.client??{getQRCode:async()=>{calls.push('cached');return{qrcode:'cached'};},refreshQRCode:async()=>{calls.push('fresh');return{qrcode:'synthetic'};},getLoginStatus:async()=>{calls.push('status');return online;}};
  const config={client,identityProvider:options.identityProvider??(async()=> '12345'),encodeQr:options.encodeQr??(async v=>{calls.push(v);return'png';}),publish:(...e)=>events.push(e),isCurrent:()=>connected,ttlMs:100,
    expectedAccountId:options.expectedAccountId??'12345',onLoggedOut:()=>{loggedOut++;},onAuthenticated:()=>{authenticated++;return true;},now:()=>time,
    setTimer:(fn,ms)=>{const id=++seq;timers.set(id,{fn,ms});return id;},clearTimer:id=>timers.delete(id)};
  const controller=new NapCatLoginController({...config,...options.config});
  return{controller,events,calls,timers,config,get loggedOut(){return loggedOut;},get authenticated(){return authenticated;},advance:n=>{time+=n;},disconnect:()=>{connected=false;},runTimer:()=>{const[id,t]=timers.entries().next().value;timers.delete(id);t.fn();}};
}
test('start is immediate, fresh QR alone/cached online never prove reauthentication',async()=>{
  const f=fixture();assert.equal(f.controller.start(),true);assert.deepEqual(f.events.map(x=>x[1].state),['login_pending']);assert.deepEqual(f.calls,['fresh']);await flush();assert.deepEqual(f.events[1],['login.step',{step:'qr',qrPngBase64:'png',hint:null}]);
  assert.equal(await f.controller.poll(),false);assert.equal(f.authenticated,0);assert.equal(f.events.some(x=>x[1].state==='logged_in'),false);assert.equal(f.events.at(-1)[1].hint,'RECOVERY_UNCONFIRMED');f.controller.cancel();
});
test('only fresh challenge then public false→true + same account invokes authentication',async()=>{
  let observation=offline;const f=fixture({client:{getQRCode:async()=>({qrcode:'old'}),refreshQRCode:async()=>({qrcode:'fresh'}),getLoginStatus:async()=>observation}});
  f.controller.start();await flush();assert.equal(await f.controller.poll(),false);assert.equal(f.loggedOut,1);observation=online;assert.equal(await f.controller.poll(),true);assert.equal(f.authenticated,1);assert.deepEqual(f.events.at(-1),['account.state',{state:'logged_in',selfId:'12345',alias:null,detail:null}]);assert.equal(f.timers.size,0);
});
test('unknown false/false followed by cached online cannot supply logged-out recovery evidence',async()=>{
  let observation={state:'unknown',isLogin:false,isOffline:false};const f=fixture({client:{getQRCode:async()=>({qrcode:'cached'}),refreshQRCode:async()=>({qrcode:'fresh'}),getLoginStatus:async()=>observation}});
  f.controller.start();await flush();assert.equal(await f.controller.poll(),false);assert.equal(f.loggedOut,0);observation=online;assert.equal(await f.controller.poll(),false);assert.equal(f.loggedOut,0);assert.equal(f.authenticated,0);assert.equal(f.events.some(x=>x[1].state==='logged_in'),false);assert.equal(f.events.at(-1)[1].hint,'RECOVERY_UNCONFIRMED');f.controller.cancel();
});
test('bounded TTL and dependency validation',()=>{
  const f=fixture();for(const ttlMs of [undefined,0,-1,1.5,Infinity,MAX_LOGIN_TTL_MS+1])assert.throws(()=>new NapCatLoginController({...f.config,ttlMs}),TypeError);
  assert.doesNotThrow(()=>new NapCatLoginController({...f.config,ttlMs:MAX_LOGIN_TTL_MS}));for(const update of [{identityProvider:null},{onAuthenticated:null},{onLoggedOut:null},{requireFreshAuthentication:'true'}])assert.throws(()=>new NapCatLoginController({...f.config,...update}),TypeError);
});
test('missing/failed refresh cannot fall back to cached QR for recovery',async()=>{
  for(const refreshQRCode of [undefined,async()=>{throw Error('token=secret');},async()=>({qrcode:''})]){
    let cached=0;const f=fixture({client:{getQRCode:async()=>{cached++;return{qrcode:'old'};},refreshQRCode,getLoginStatus:async()=>online}});f.controller.start();await flush();assert.equal(cached,0);assert.equal(f.events.at(-1)[1].detail,'RECOVERY_UNCONFIRMED');assert.equal(await f.controller.poll(),false);assert.equal(JSON.stringify(f.events).includes('secret'),false);
  }
});
test('unknown, contradictory and absent/mismatched identity never authenticate',async()=>{
  for(const observation of [{state:'unknown',isLogin:false,isOffline:false},{state:'online',isLogin:true,isOffline:true},{state:'online',isLogin:'true',isOffline:false}]){
    const f=fixture({client:{getQRCode:async()=>({qrcode:'x'}),refreshQRCode:async()=>({qrcode:'fresh'}),getLoginStatus:async()=>observation},identityProvider:()=>{throw Error('not called');}});f.controller.start();await flush();assert.equal(await f.controller.poll(),false);assert.equal(f.authenticated,0);f.controller.cancel();
  }
  for(const id of [null,'','0',' 1','1\n',{},123,'x'.repeat(257),'54321']){
    let observation=offline;const f=fixture({client:{getQRCode:async()=>({qrcode:'x'}),refreshQRCode:async()=>({qrcode:'fresh'}),getLoginStatus:async()=>observation},identityProvider:async()=>id});f.controller.start();await flush();await f.controller.poll();observation=online;assert.equal(await f.controller.poll(),false);assert.equal(f.authenticated,0);f.controller.cancel();
  }
});
test('deadline is enforced if timer fires early or delayed QR finishes at deadline',async()=>{
  const d=deferred(),f=fixture({encodeQr:()=>d.promise});f.controller.start();await flush();f.advance(50);f.runTimer();assert.equal([...f.timers.values()][0].ms,50);f.advance(50);d.resolve('late');await flush();assert.equal(f.events.at(-1)[1].state,'logged_out');assert.equal(f.events.some(x=>x[0]==='login.step'),false);assert.equal(f.timers.size,0);
});
test('replacement revokes old QR and ignores old pending login status',async()=>{
  const qr=deferred(),status=deferred();let n=0;const f=fixture({client:{getQRCode:async()=>({qrcode:'old'}),refreshQRCode:()=>++n===1?qr.promise:Promise.resolve({qrcode:'new'}),getLoginStatus:()=>status.promise}});
  f.controller.start();f.controller.start();await flush();qr.resolve({qrcode:'stale'});status.resolve(online);await flush();assert.deepEqual(f.events.map(x=>x[0]==='login.step'?'qr':x[1].state),['login_pending','error','login_pending','qr']);assert.equal(f.authenticated,0);f.controller.cancel();
});
test('disconnect fences QR/status/identity/onAuthenticated completion and expiry',async()=>{
  for(const phase of ['qr','status','identity','authenticated']){
    const d=deferred();let observation=offline;
    const f=fixture({client:{getQRCode:async()=>({qrcode:'old'}),refreshQRCode:()=>phase==='qr'?d.promise:Promise.resolve({qrcode:'x'}),getLoginStatus:()=>phase==='status'?d.promise:Promise.resolve(observation)},identityProvider:()=>phase==='identity'?d.promise:Promise.resolve('12345'),config:phase==='authenticated'?{onAuthenticated:()=>d.promise}:{}});
    f.controller.start();await flush();let p;if(phase!=='qr'){if(phase!=='status'){await f.controller.poll();observation=online;}p=f.controller.poll();await flush();}
    const count=f.events.length;f.disconnect();d.resolve(phase==='qr'?{qrcode:'stale'}:phase==='status'?online:phase==='authenticated'?true:'12345');if(p)await p;await flush();f.advance(100);f.runTimer();assert.equal(f.events.length,count);f.controller.cancel();
  }
});
test('coalesces concurrent polling, no retry after failure or cancellation',async()=>{
  const d=deferred();let calls=0;const f=fixture({client:{getQRCode:async()=>({qrcode:'x'}),refreshQRCode:async()=>({qrcode:'fresh'}),getLoginStatus:()=>{calls++;return d.promise;}}});f.controller.start();await flush();const p=f.controller.poll();assert.equal(await f.controller.poll(),false);d.reject(Error('secret'));assert.equal(await p,false);assert.equal(calls,1);assert.equal(f.events.at(-1)[1].state,'error');assert.equal(await f.controller.poll(),false);assert.equal(JSON.stringify(f.events).includes('secret'),false);
});
test('public login refusals expose fixed reason only, never upstream text',async()=>{
  assert.equal(loginRefusal('登录失败: [1,{"account":"10001","message":"token=secret"}]'),'QQ_LOGIN_REFUSED');assert.equal(loginRefusal('二维码已过期'),null);assert.equal(loginRefusal(''),null);
  const f=fixture({client:{getQRCode:async()=>({qrcode:'x'}),refreshQRCode:async()=>({qrcode:'fresh'}),getLoginStatus:async()=>({...offline,loginError:'token=secret'})}});f.controller.start();await flush();assert.equal(await f.controller.poll(),false);assert.equal(f.events.at(-1)[1].detail,'QQ_LOGIN_REFUSED');assert.equal(JSON.stringify(f.events).includes('secret'),false);
});

test('cached-online hint retains the fresh QR, then explicit offline restores a scannable challenge',async()=>{
 let observation=online;const f=fixture({client:{getQRCode:async()=>({qrcode:'old'}),refreshQRCode:async()=>({qrcode:'fresh'}),getLoginStatus:async()=>observation}});
 f.controller.start();await flush();assert.equal(await f.controller.poll(),false);assert.deepEqual(f.events.at(-1),['login.step',{step:'qr',qrPngBase64:'png',hint:'RECOVERY_UNCONFIRMED'}]);assert.equal(f.authenticated,0);
 observation=offline;assert.equal(await f.controller.poll(),false);assert.deepEqual(f.events.at(-1),['login.step',{step:'qr',qrPngBase64:'png',hint:null}]);assert.equal(f.authenticated,0);
 observation=online;assert.equal(await f.controller.poll(),true);assert.equal(f.authenticated,1);f.controller.cancel();
});

test('public online refusal never reuses cached QR or logs out and retains an actionable fixed reason',async()=>{
 for(const code of ['QQ_SESSION_STILL_ONLINE','QQ_SESSION_RECONNECTING']){
  let cached=0;const f=fixture({client:{refreshQRCode:async()=>{throw Object.assign(Error('secret'),{code});},getQRCode:async()=>{cached++;return{qrcode:'old'};},getLoginStatus:async()=>online}});f.controller.start();await flush();assert.equal(cached,0);assert.equal(f.controller.active,false);assert.equal(f.events.at(-1)[1].detail,code);assert.equal(f.authenticated,0);assert.equal(JSON.stringify(f.events).includes('secret'),false);
 }
});

test('modern preparation proves logged out before encoding and emits only fixed progress',async()=>{
 const order=[];let guard;const f=fixture({client:{prepareQRCodeRecovery:async options=>{guard=options.isCurrent;options.onProgress('QQ_SESSION_RESETTING');options.onProgress('token=secret');options.onProgress('QQ_QR_PREPARING');return{qrcode:'fresh',loggedOut:true,resetPerformed:true};},getLoginStatus:async()=>({...online,loginPhase:'ready',coreReady:true,qrLoginAccepted:false})},encodeQr:async()=>{order.push('encode');return'png';},config:{onLoggedOut:()=>{order.push('offline');}}});
 assert.equal(f.controller.start(),true);await flush();assert.deepEqual(order,['offline','encode']);assert.equal(guard(),true);assert.deepEqual(f.events.filter(e=>e[0]==='login.step').map(e=>e[1].hint),['QQ_SESSION_RESETTING','QQ_QR_PREPARING',null]);assert.equal(JSON.stringify(f.events).includes('secret'),false);assert.equal(await f.controller.poll(),true);assert.equal(f.authenticated,1);assert.equal(guard(),false);
});

test('modern missing or weak helper proof cannot encode or authenticate',async()=>{
 for(const loggedOut of [false,undefined,1,'true']){const f=fixture({client:{prepareQRCodeRecovery:async()=>({qrcode:'fresh',loggedOut}),getLoginStatus:async()=>online}});f.controller.start();await flush();assert.equal(f.loggedOut,0);assert.equal(f.calls.length,0);assert.equal(f.authenticated,0);assert.equal(f.controller.active,false);assert.equal(f.events.at(-1)[1].detail,'QQ_RECOVERY_FAILED');}
});

test('ready false scan latch completes, initializing true latch or incomplete extensions wait',async()=>{
 let observation;const f=fixture({client:{prepareQRCodeRecovery:async()=>({qrcode:'fresh',loggedOut:true}),getLoginStatus:async()=>observation}});f.controller.start();await flush();
 for(observation of [{...online,loginPhase:'initializing',coreReady:false,qrLoginAccepted:true},{...online,loginPhase:'ready',coreReady:false,qrLoginAccepted:false},{...online,coreReady:true},{...online,loginPhase:'ready',coreReady:true,qrLoginAccepted:'false'}]){assert.equal(await f.controller.poll(),false);assert.equal(f.authenticated,0);}
 observation={...online,loginPhase:'ready',coreReady:true,qrLoginAccepted:false};assert.equal(await f.controller.poll(),true);assert.equal(f.authenticated,1);
});

test('cancelled modern preparation cannot publish progress, proof, encoding or completion',async()=>{
 const pending=deferred();let options;const f=fixture({client:{prepareQRCodeRecovery:input=>{options=input;return pending.promise;},getLoginStatus:async()=>online}});f.controller.start();await flush();f.controller.cancel();const count=f.events.length;assert.equal(options.isCurrent(),false);options.onProgress('QQ_SESSION_RESETTING');pending.resolve({qrcode:'late',loggedOut:true});await flush();assert.equal(f.events.length,count);assert.equal(f.loggedOut,0);assert.equal(f.calls.length,0);assert.equal(f.authenticated,0);
});

test('preparation consumes the original QR deadline and never extends it after readiness',async()=>{
 const pending=deferred();const f=fixture({client:{prepareQRCodeRecovery:()=>pending.promise,getLoginStatus:async()=>online}});f.controller.start();f.advance(45);pending.resolve({qrcode:'fresh',loggedOut:true});await flush();f.advance(55);assert.equal(await f.controller.poll(),false);assert.equal(f.controller.active,false);assert.equal(f.events.at(-1)[1].detail,'QQ_RECOVERY_FAILED');assert.equal(f.authenticated,0);assert.equal(f.timers.size,0);
});
