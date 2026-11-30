import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NapCatLoginController, MAX_LOGIN_TTL_MS , loginRefusal } from '../src/napcat-login.mjs';

const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return {promise,resolve,reject}; };
const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture(options = {}) {
  let time=0, connected=true, seq=0; const timers=new Map(), events=[], calls=[];
  const client = options.client ?? { getQRCode:async () => { calls.push('qr'); return {qrcode:'synthetic'}; }, getLoginStatus:async () => { calls.push('status'); return {state:'online',isLogin:true,isOffline:false}; } };
  const config = { client, identityProvider:options.identityProvider ?? (async () => '12345'), encodeQr:options.encodeQr ?? (async v => { calls.push(v); return 'png'; }), publish:(...e) => events.push(e), isCurrent:() => connected, ttlMs:100,
    now:() => time, setTimer:(fn,ms) => { const id=++seq; timers.set(id,{fn,ms}); return id; }, clearTimer:id => timers.delete(id) };
  const controller=new NapCatLoginController({...config,...options.config});
  return {controller,events,calls,timers,advance:n=>{time+=n;},disconnect:()=>{connected=false;},runTimer:()=>{const [id,t]=timers.entries().next().value;timers.delete(id);t.fn();},config};
}
test('start returns immediately, emits pending then QR; poll is explicit and verified', async () => {
  const f=fixture(); assert.equal(f.controller.start(),true); assert.deepEqual(f.events.map(x=>x[1].state),['login_pending']); assert.deepEqual(f.calls,['qr']);
  await flush(); assert.deepEqual(f.events[1],['login.step',{step:'qr',qrPngBase64:'png',hint:null}]); assert.equal(await f.controller.poll(),true);
  assert.deepEqual(f.events[2],['account.state',{state:'logged_in',selfId:'12345',alias:null,detail:null}]); assert.deepEqual(f.calls,['qr','synthetic','status']); assert.equal(f.timers.size,0);
});
test('bounded mandatory TTL and dependency validation',()=>{
  const f=fixture(); for(const ttlMs of [undefined,0,-1,1.5,Infinity,MAX_LOGIN_TTL_MS+1]) assert.throws(()=>new NapCatLoginController({...f.config,ttlMs}),TypeError);
  assert.doesNotThrow(()=>new NapCatLoginController({...f.config,ttlMs:MAX_LOGIN_TTL_MS})); assert.throws(()=>new NapCatLoginController({...f.config,identityProvider:null}),TypeError);
});
test('unknown, offline, contradictory and absent identity never report logged in',async()=>{
  for(const observation of [{state:'unknown',isLogin:false,isOffline:false},{state:'offline',isLogin:false,isOffline:true},{state:'online',isLogin:true,isOffline:true}]) {
    const f=fixture({client:{getQRCode:async()=>({qrcode:'x'}),getLoginStatus:async()=>observation},identityProvider:()=>{throw Error('not called');}}); f.controller.start(); await flush(); assert.equal(await f.controller.poll(),false); assert.equal(f.events.some(x=>x[1].state==='logged_in'),false); f.controller.cancel();
  }
  for(const id of [null,'','0',' 1','1\n',{},123,'x'.repeat(257)]) {const f=fixture({identityProvider:async()=>id}); f.controller.start(); await flush(); assert.equal(await f.controller.poll(),false); assert.equal(f.events.some(x=>x[1].state==='logged_in'),false); f.controller.cancel();}
});
test('deadline is enforced even when timer runs early or late',async()=>{
  const d=deferred(), f=fixture({encodeQr:()=>d.promise}); f.controller.start(); await flush(); f.advance(50); f.runTimer(); assert.equal([...f.timers.values()][0].ms,50); f.advance(50); d.resolve('stale'); await flush(); assert.equal(f.events.at(-1)[1].state,'logged_out'); assert.match(f.events.at(-1)[1].detail,/二维码已过期/); assert.equal(f.events.some(x=>x[0]==='login.step'),false); assert.equal(f.timers.size,0);
});
test('replacement revokes prior challenge and ignores late QR and status',async()=>{
  const first=deferred(), status=deferred(); let n=0;
  const f=fixture({client:{getQRCode:()=>++n===1?first.promise:Promise.resolve({qrcode:'new'}),getLoginStatus:()=>status.promise}});
  f.controller.start(); const poll=f.controller.poll(); f.controller.start(); await flush(); first.resolve({qrcode:'old'}); status.resolve({state:'online',isLogin:true,isOffline:false}); assert.equal(await poll,false); await flush();
  assert.deepEqual(f.events.map(x=>x[0]==='login.step'?'qr':x[1].state),['login_pending','error','login_pending','qr']); f.controller.cancel();
});
test('disconnect prevents async QR, status, identity and expiry publication',async()=>{
  for(const phase of ['qr','status','identity']) {
    const d=deferred(); const f=fixture({client:{getQRCode:()=>phase==='qr'?d.promise:Promise.resolve({qrcode:'x'}),getLoginStatus:()=>phase==='status'?d.promise:Promise.resolve({state:'online',isLogin:true,isOffline:false})},identityProvider:()=>phase==='identity'?d.promise:Promise.resolve('123')});
    f.controller.start(); await flush(); const p=phase==='qr'?null:f.controller.poll(); await flush(); const count=f.events.length; f.disconnect(); d.resolve(phase==='qr'?{qrcode:'x'}:phase==='status'?{state:'online',isLogin:true,isOffline:false}:'123'); if(p) await p; await flush(); f.advance(100); f.runTimer(); assert.equal(f.events.length,count); f.controller.cancel();
  }
});
test('coalesces concurrent polling and does not replay failed operations',async()=>{
  const d=deferred(); let statusCalls=0; const f=fixture({client:{getQRCode:async()=>({qrcode:'x'}),getLoginStatus:()=>{statusCalls++;return d.promise;}}}); f.controller.start(); await flush(); const p=f.controller.poll(); assert.equal(await f.controller.poll(),false); d.reject(Error('secret')); assert.equal(await p,false); assert.equal(statusCalls,1); assert.equal(f.events.at(-1)[1].state,'error'); assert.equal(await f.controller.poll(),false);
});
test('cancel and failures revoke pending without leaking exception text',async()=>{
  for(const options of [{client:{getQRCode:async()=>{throw Error('secret')},getLoginStatus:async()=>({})}},{encodeQr:async()=>{throw Error('secret')}}]) {const f=fixture(options); f.controller.start(); await flush(); assert.equal(f.events.at(-1)[1].state,'error'); assert.equal(JSON.stringify(f.events).includes('secret'),false);}
  const f=fixture(); f.controller.start(); await flush(); f.controller.cancel(); assert.equal(f.events.at(-1)[1].state,'error'); assert.equal(await f.controller.poll(),false);
});

test('each login asks NapCat for a fresh QR code and falls back to the current one',async()=>{
  const seen=[];
  const f=fixture({client:{refreshQRCode:async()=>({qrcode:'fresh-url'}),getQRCode:async()=>({qrcode:'old-url'}),getLoginStatus:async()=>({})},encodeQr:async u=>{seen.push(u);return 'cG5n';}});
  f.controller.start(); await flush(); assert.deepEqual(seen,['fresh-url']); f.controller.cancel();
  const g=fixture({client:{refreshQRCode:async()=>{throw Error('logged in');},getQRCode:async()=>({qrcode:'old-url'}),getLoginStatus:async()=>({})},encodeQr:async u=>{seen.push(u);return 'cG5n';}});
  g.controller.start(); await flush(); assert.equal(seen.at(-1),'old-url'); assert.equal(g.events.some(x=>x[0]==='login.step'),true); g.controller.cancel();
});

test('a QQ login refusal ends the attempt with QQ\'s own message',async()=>{
  const error='登录失败: [1,{"account":"10001","serverErrorCode":168,"title":"","message":"你的账号近期存在安全风险，部分功能使用受限，请登录最新手机QQ并根据提示恢复账号使用。","additionalType":0,"additionalMessage":""}]';
  assert.equal(loginRefusal(error),'QQ 拒绝登录：你的账号近期存在安全风险，部分功能使用受限，请登录最新手机QQ并根据提示恢复账号使用。（错误码 168）');
  assert.equal(loginRefusal('二维码已过期，请刷新'),null);
  assert.equal(loginRefusal(''),null);
  const f=fixture({client:{getQRCode:async()=>({qrcode:'x'}),getLoginStatus:async()=>({state:'unknown',isLogin:false,isOffline:false,qrcodeurl:'x',loginError:error})}});
  f.controller.start(); await flush(); assert.equal(await f.controller.poll(),false);
  assert.equal(f.events.at(-1)[1].state,'logged_out'); assert.match(f.events.at(-1)[1].detail,/安全风险.*168/);
});
