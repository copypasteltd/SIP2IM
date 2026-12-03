import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { NapCatBackend } from '../src/napcat-backend.mjs';
import { fixture, deferred, flush, json, w21Body } from './health-fixture.mjs';

test('maps only private friend text messages',()=>{
  const event={post_type:'message',message_type:'private',sub_type:'friend',user_id:10001,message_id:42,time:1700000000,sender:{nickname:'A'},message:[{type:'text',data:{text:'synthetic'}}]};
  assert.deepEqual(NapCatBackend.toMessage(event,'99999'),{platformMessageId:'42',senderId:'10001',senderName:'A',chatType:'private',forwarded:false,isContact:true,text:'synthetic',ts:1700000000000});
  assert.equal(NapCatBackend.toMessage({...event,message_type:'group'},'99999'),null);assert.equal(NapCatBackend.toMessage({...event,message:[{type:'image',data:{}}]},'99999'),null);assert.equal(NapCatBackend.toMessage({...event,user_id:99999},'99999'),null);
});
test('one scoped text handoff accepts only valid upstream message ID and never delivery',async()=>{
  const f=fixture();const account=await f.backend.accountState();assert.equal(account.state,'logged_in');assert.equal(account.businessHealth.authentication,'unknown');
  const op=f.operation(),result=await f.command('message.send',{},op);
  assert.deepEqual(result.slice(0,2),[true,null]);assert.equal(result[2].outcome,'accepted');assert.equal(result[2].upstreamMessageId,'42');assert.equal('delivery'in result[2],false);assert.equal(result[2].operationId,op.operationId);
  assert.deepEqual(f.calls.map(x=>x.url.split('/').pop()),['get_status','get_login_info','send_private_msg']);assert.deepEqual(f.calls[2].params,{user_id:10001,message:[{type:'text',data:{text:'synthetic only'}}]});
});
test('strict online and self fields: missing/false/invalid remain unknown or logged_out, no send',async()=>{
  for(const online of [undefined,false,'true',1]) {const f=fixture();f.setOnline(online);const p=await f.backend.accountState();assert.notEqual(p.state,'logged_in');assert.equal((await f.command())[0],false);assert.equal(f.calls.some(x=>x.url.endsWith('/send_private_msg')),false);}
  for(const self of [undefined,null,0,'0',{},'1\n',' 10001',Number.MAX_SAFE_INTEGER+1]) {const f=fixture();f.setSelf(self);assert.notEqual((await f.backend.accountState()).state,'logged_in');}
});
test('w21 locks all QQ outbound entries; raw online/watch/startup cannot clear sticky failure',async()=>{
  const f=fixture();await f.backend.accountState();const epoch=f.backend.authEpoch;f.setSendBody(w21Body());const failed=await f.command();
  assert.equal(failed[2].errorClass,'auth_required');assert.equal(failed[2].reason,'QQ_AUTH_REQUIRED');assert.equal(failed[2].kernelResult,-10003);assert.equal(failed[2].dispatch,'none');
  let voiceCalls=0;f.backend.voice={ready:async()=>{voiceCalls++;return true;},dial:async()=>{voiceCalls++;return[true,null];},hangup:async()=>{voiceCalls++;return[true,null];}};
  for(const type of ['message.send','call.dial','call.hangup']) {const r=await f.command(type);assert.equal(r[0],false);assert.equal(r[2].reason,'QQ_AUTH_REQUIRED');assert.equal(r[2].dispatch,'none');}
  assert.equal(voiceCalls,0);assert.equal(f.calls.filter(x=>x.url.endsWith('/send_private_msg')).length,1);
  for(let n=0;n<3;n++){f.advance(10000);const p=await f.backend.accountState(f.connection,{force:true,source:n?'status_probe':'startup'});assert.equal(p.state,'error');assert.equal(p.detail,'QQ_AUTH_REQUIRED');assert.equal(p.businessHealth.authentication,'reauth_required');assert.equal(p.businessHealth.scope.authEpoch,epoch);}
  f.connect();const p=await f.backend.accountState(f.connection,{force:true});assert.equal(p.state,'error');assert.equal(p.businessHealth.authentication,'reauth_required');assert.equal(p.businessHealth.scope.authEpoch,epoch);
});
test('old Core receives no business extensions and fixed error fallback cannot be brushed green',async()=>{
  const f=fixture({businessHealthV1:false});assert.equal('businessHealth'in await f.backend.accountState(),false);f.setSendBody(w21Body());assert.deepEqual(await f.command(),[false,'CHANNEL_UNAVAILABLE']);
  const p=await f.backend.accountState(f.connection,{force:true});assert.deepEqual(p,{state:'error',selfId:'3040314383',alias:null,detail:'QQ_AUTH_REQUIRED'});
});
test('HTTP401 token error is not QQ reauth; unknown retcode/badJSON/transport all maybe and no retry',async()=>{
  for(const response of [()=>new Response('token-secret',{status:401}),()=>json({status:'failed',retcode:999,message:'secret'}),()=>new Response('secret'),()=>{throw Error('token=secret');}]) {
    const f=fixture({fetchImpl:(_url,_init,action)=>action==='send_private_msg'?response():undefined});await f.backend.accountState();const result=await f.command();assert.equal(result[0],false);assert.equal(f.backend.authBlock,null);assert.equal(JSON.stringify(result).includes('secret'),false);
    if(result[2].httpStatus===401){assert.equal(result[2].errorClass,'api_credentials');assert.equal(result[2].dispatch,'none');}else{assert.equal(result[1],'TIMEOUT_UNKNOWN');assert.equal(result[2].outcome,'unknown');assert.equal(result[2].dispatch,'maybe');}
    assert.equal(f.calls.filter(x=>x.url.endsWith('/send_private_msg')).length,1);
  }
});
test('positive cache retains source time, real watch probes refresh evidence even when self unchanged',async t=>{
  const f=fixture();const first=await f.backend.accountState();f.advance(10000);const cached=await f.backend.accountState();assert.deepEqual(cached.businessHealth,first.businessHealth);assert.equal(f.calls.length,2);
  let tick;t.mock.method(globalThis,'setInterval',fn=>{tick=fn;return{unref(){}};});f.backend.watchLogin();await tick();await flush();const next=f.events.at(-1).payload.businessHealth;assert.ok(next.sequence>first.businessHealth.sequence);assert.ok(next.observedAt>first.businessHealth.observedAt);assert.equal(f.calls.length,4);
  f.advance(30000);await f.backend.accountState();assert.equal(f.calls.length,6);
});
test('single-flight probe with shared three-second deadline does not stack ignored-abort transport',async t=>{
  const d=deferred(),timers=[];let calls=0;
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer;});t.mock.method(globalThis,'clearTimeout',()=>{});
  const f=fixture({fetchImpl:(_u,_i,action)=>action==='get_status'?(calls++,d.promise):undefined});
  const a=f.backend.accountState(f.connection,{force:true}),b=f.backend.accountState(f.connection,{force:true});assert.equal(calls,1);f.advance(3000);timers[0].fn();
  assert.notEqual((await a).state,'logged_in');await b;assert.equal(calls,1);await f.backend.accountState(f.connection,{force:true});assert.equal(calls,1);
  d.resolve(json({status:'ok',retcode:0,data:{online:true}}));await flush();assert.equal(f.backend.activeRequests.size,0);
});
test('send total deadline is seven seconds including probe, abort is maybe unknown',async t=>{
  const d=deferred(),timers=[];let signal;
  const f=fixture({fetchImpl:(_url,init,action)=>action==='send_private_msg'?(signal=init.signal,d.promise):undefined});await f.backend.accountState();
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer;});t.mock.method(globalThis,'clearTimeout',()=>{});
  const pending=f.command();await flush();assert.equal(timers.at(-1).ms,7000);f.advance(7000);timers.at(-1).fn();const result=await pending;assert.equal(result[1],'TIMEOUT_UNKNOWN');assert.equal(result[2].dispatch,'maybe');assert.equal(signal.aborted,true);
  d.resolve(json({status:'ok',retcode:0,data:{message_id:42}}));await flush();assert.equal(f.calls.filter(x=>x.url.endsWith('/send_private_msg')).length,1);assert.notEqual(f.backend.authentication,'recently_accepted');
});
test('stale probe cannot replace identity or publish through replacement connection',async()=>{
  const d=deferred();const f=fixture({fetchImpl:(_u,_i,action)=>action==='get_status'?d.promise:undefined});const old=f.connection,pending=f.backend.accountState(old,{force:true});f.connect();d.resolve(json({status:'ok',retcode:0,data:{online:true}}));const result=await pending;
  assert.equal(result.detail,'SCOPE_CHANGED');assert.equal(f.backend.selfId,null);assert.equal(f.events.length,0);assert.equal(f.calls.length,1);
});
async function recover(f,t,{cachedOnline=false,changeAccount=false,disconnect=false}={}) {
  let tick;t.mock.method(globalThis,'setInterval',fn=>{tick=fn;return{unref(){}};});t.mock.method(globalThis,'clearInterval',()=>{});
  const op=f.operation(),operationId=randomUUID(),ctx={...f.context(op),operationId};
  assert.deepEqual(await f.backend.handle('account.login',{businessContext:ctx},op),[true,null]);await flush();
  assert.equal(f.events.some(x=>x.type==='login.step'&&x.payload.qrPngBase64==='synthetic-png'),true);
  tick=()=>f.backend.login.poll();
  if(cachedOnline){f.setLoginStatus({isLogin:true,isOffline:false,loginPhase:'initializing',coreReady:false,qrLoginAccepted:true});await tick();assert.equal(f.backend.authentication,'reauth_required');assert.equal(f.events.some(x=>x.payload.businessHealth?.publicFreshQr===true),false);return{tick,operationId};}
  f.setLoginStatus({isLogin:false,isOffline:true});await tick();const before=f.events.filter(x=>x.payload.businessHealth?.publicFreshQr===false).at(-1);assert.ok(before);assert.equal(before.payload.state,'login_pending');assert.equal(before.payload.selfId,f.backend.accountId);assert.equal(before.payload.detail,null);assert.equal(before.payload.businessHealth.operationId,operationId);assert.equal(before.payload.businessHealth.authentication,'reauth_required');assert.equal(before.payload.businessHealth.version,1);
  f.setLoginStatus({isLogin:true,isOffline:false});if(changeAccount)f.setSelf('3040314384');if(disconnect)f.connect();await tick();return{tick,operationId};
}
test('w21 recovery requires freshQR public false→true same account and changes epoch only on completion',async t=>{
  const f=fixture();t.after(()=>f.cleanup());await f.backend.accountState();f.setSendBody(w21Body());await f.command();const old=f.backend.authEpoch;const {operationId}=await recover(f,t);assert.notEqual(f.backend.authEpoch,old);assert.equal(f.backend.authBlock,null);assert.equal(f.backend.authentication,'needs_revalidation');
  const authenticated=f.events.filter(x=>x.payload.businessHealth?.publicFreshQr===true).at(-1);assert.ok(authenticated);assert.equal(authenticated.payload.state,'logged_in');assert.equal(authenticated.payload.businessHealth.operationId,operationId);assert.equal(authenticated.payload.businessHealth.source,'reauthentication');assert.equal(authenticated.payload.businessHealth.authentication,'needs_revalidation');
  const cached=await f.backend.accountState();assert.equal(cached.businessHealth.scope.authEpoch,f.backend.authEpoch);assert.equal(cached.businessHealth.source,'status_probe');assert.equal(cached.businessHealth.authentication,'needs_revalidation');f.setSendBody({status:'ok',retcode:0,data:{message_id:99}});const next=await f.command();assert.equal(next[2].outcome,'accepted');assert.equal(next[2].scope.authEpoch,f.backend.authEpoch);assert.equal(next[2].stage,'upstream_acceptance');assert.equal(f.calls.filter(x=>x.url.endsWith('/send_private_msg')).length,2);
});
test('cached online after fresh QR cannot clear w21 or replay failed message',async t=>{
  const f=fixture();t.after(()=>f.cleanup());await f.backend.accountState();f.setSendBody(w21Body());await f.command();const old=f.backend.authEpoch;await recover(f,t,{cachedOnline:true});assert.equal(f.backend.authEpoch,old);assert.equal(f.backend.authentication,'reauth_required');assert.equal(f.calls.filter(x=>x.url.endsWith('/send_private_msg')).length,1);
});
test('ambiguous false/false before preparation cannot invent logged-out recovery proof',async t=>{
  const f=fixture();t.after(()=>f.cleanup());await f.backend.accountState();f.setSendBody(w21Body());await f.command();const old=f.backend.authEpoch;
  f.setLoginStatus({isLogin:false,isOffline:false});const op=f.operation(),ctx={...f.context(op),operationId:randomUUID()};
  assert.deepEqual(await f.backend.handle('account.login',{businessContext:ctx},op),[true,null]);await flush();
  assert.equal(f.backend.authEpoch,old);assert.equal(f.backend.authentication,'reauth_required');assert.ok(f.backend.authBlock);
  assert.equal(f.events.some(x=>x.payload.businessHealth?.publicFreshQr!==undefined),false);assert.equal(f.events.at(-1).payload.detail,'QQ_RECOVERY_FAILED');
  assert.equal(f.calls.some(c=>/RefreshQRcode|RestartNapCat/.test(c.url)),false);assert.equal(f.calls.filter(x=>x.url.endsWith('/send_private_msg')).length,1);
});
test('changed account or replacement socket cannot complete old recovery',async t=>{
  for(const scenario of [{changeAccount:true},{disconnect:true}])await t.test(JSON.stringify(scenario),async t=>{
    const f=fixture();t.after(()=>f.cleanup());await f.backend.accountState();f.setSendBody(w21Body());await f.command();const old=f.backend.authEpoch;await recover(f,t,scenario);assert.equal(f.events.some(x=>x.payload.businessHealth?.publicFreshQr===true),false);if(!scenario.changeAccount)assert.equal(f.backend.authEpoch,old);assert.ok(f.backend.authBlock);
  });
});
test('late old send never publishes on new socket or overwrites new-auth evidence',async()=>{
  const d=deferred();const f=fixture({fetchImpl:(_u,_i,action)=>action==='send_private_msg'?d.promise:undefined});await f.backend.accountState();const op=f.operation(),scope=f.context(op),pending=f.command('message.send',{},op);await flush();f.connect();const replacement=await f.backend.accountState(f.connection,{force:true});const count=f.events.length;d.resolve(json({status:'ok',retcode:0,data:{message_id:42}}));const result=await pending;assert.equal(result[2].scope.connectionId,scope.scope.connectionId);assert.equal(f.events.length,count);assert.equal(f.backend.latestObservation.scope.connectionId,replacement.businessHealth.scope.connectionId);assert.notEqual(f.backend.authentication,'recently_accepted');
});
test('old socket failure cannot latch replacement connection after its own fresh observation',async()=>{
  const d=deferred();const f=fixture({fetchImpl:(_u,_i,action)=>action==='send_private_msg'?d.promise:undefined});await f.backend.accountState();const pending=f.command();await flush();f.connect();const newer=await f.backend.accountState(f.connection,{force:true});const count=f.events.length;d.resolve(json(w21Body()));const result=await pending;assert.equal(result[2].errorClass,'auth_required');assert.equal(f.backend.authBlock,null);assert.equal(f.events.length,count);assert.equal(f.backend.latestObservation.scope.connectionId,newer.businessHealth.scope.connectionId);
});
test('newer auth failure revokes an in-progress recovery even with same account/epoch',async t=>{
  const d=deferred();let sends=0,tick;
  const f=fixture({fetchImpl:(_u,_i,action)=>action==='send_private_msg'?(++sends===1?json(w21Body()):d.promise):undefined});t.after(()=>f.cleanup());await f.backend.accountState();const op=f.operation();
  // A concurrent accepted command was already handed off before the first result latched the account.
  const a=f.command('message.send',{},op),b=f.command('message.send',{},f.operation());await a;await flush();
  t.mock.method(globalThis,'setInterval',fn=>{tick=fn;return{unref(){}};});t.mock.method(globalThis,'clearInterval',()=>{});
  const loginOp=f.operation(),ctx={...f.context(loginOp),operationId:randomUUID()};await f.backend.handle('account.login',{businessContext:ctx},loginOp);await flush();tick=()=>f.backend.login.poll();f.setLoginStatus({isLogin:false,isOffline:true});await tick();const epoch=f.backend.authEpoch;
  d.resolve(json(w21Body()));await b;f.setLoginStatus({isLogin:true,isOffline:false});await tick();assert.equal(f.backend.authEpoch,epoch);assert.equal(f.backend.authentication,'reauth_required');assert.equal(f.events.some(x=>x.payload.businessHealth?.publicFreshQr===true),false);
});
test('supported voice handoffs and callbacks remain bound to original socket/epoch and obey auth block',async()=>{
  const f=fixture();await f.backend.accountState();const bound=[];
  f.backend.voiceFactory=captured=>{const client={captured,busy:()=>false,ready:async()=>true,dial:async()=>[true,null],hangup:async()=>[true,null],fetch:f.backend.voiceFetch(captured),publish:(type,payload)=>f.backend.voicePublish(type,payload,captured)};bound.push(client);return client;};
  const first=await f.command('call.dial',{callId:'cal_00000000000000000000000000',audioChannel:1});assert.equal(first[0],true);assert.equal(first[2].outcome,'unknown');assert.notEqual(f.backend.authentication,'recently_accepted');
  const old=bound[0];f.connect();await f.backend.accountState(f.connection,{force:true});await f.command('call.dial',{callId:'cal_00000000000000000000000001',audioChannel:1});const count=f.events.length;old.publish('call.state',{callId:'old',state:'connected',cause:null});assert.equal(f.events.length,count);await assert.rejects(old.fetch('http://synthetic.invalid/bridge',{method:'POST'}));
  f.setSendBody(w21Body());await f.command();await assert.rejects(bound.at(-1).fetch('http://synthetic.invalid/bridge',{method:'POST'}));const r=await f.command('call.hangup',{callId:'cal_00000000000000000000000001'});assert.equal(r[2].dispatch,'none');assert.equal(r[2].reason,'QQ_AUTH_REQUIRED');
});
test('lifecycle and bot_offline paths preserve sticky auth and never expose raw notice text',async t=>{
  const f=fixture();await f.backend.accountState();f.setSendBody(w21Body());await f.command();const server=f.backend.listen(()=>{});await new Promise(resolve=>server.listening?resolve():server.once('listening',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));const port=server.address().port;
  for(const event of [{post_type:'notice',notice_type:'bot_offline',tag:'token=secret',message:'token=secret'},{post_type:'meta_event',meta_event_type:'lifecycle'}]) {
    const res=await fetch('http://127.0.0.1:'+port+'/',{method:'POST',body:JSON.stringify(event)});assert.equal(res.status,204);await flush();assert.equal(f.events.at(-1).payload.state,'error');assert.equal(f.events.at(-1).payload.detail,'QQ_AUTH_REQUIRED');assert.equal(JSON.stringify(f.events).includes('secret'),false);
  }
});
test('scope/account/epoch change after probe is checked before handoff',async()=>{
  const f=fixture();await f.backend.accountState();const op=f.operation(),scope=f.context(op);f.backend.authEpoch=randomUUID();const r=await f.backend.handle('message.send',{userId:'10001',text:'synthetic',businessContext:scope},op);assert.equal(r[2].reason,'SCOPE_CHANGED');assert.equal(f.calls.some(x=>x.url.endsWith('/send_private_msg')),false);
});
test('WebUI credential hash payload and bearer refresh transport stay within the public API',async t=>{
  const f=fixture();t.after(()=>f.cleanup());await f.backend.accountState();const op=f.operation();
  await f.backend.handle('account.login',{businessContext:f.context(op)},op);await flush();
  const auth=f.calls.find(c=>c.url.endsWith('/api/auth/login')),refresh=f.calls.find(c=>c.url.endsWith('/api/QQLogin/RefreshQRcode'));
  assert.deepEqual(auth.params,{hash:createHash('sha256').update('synthetic-only.napcat').digest('hex')});
  assert.equal(auth.init.method,'POST');assert.equal(auth.init.redirect,'error');assert.equal(auth.init.headers['Content-Type'],'application/json');
  assert.equal(refresh.init.method,'POST');assert.equal(refresh.init.headers.Authorization,'Bearer synthetic-credential');assert.equal(refresh.init.redirect,'error');
  assert.ok(auth.init.signal instanceof AbortSignal);assert.ok(refresh.init.signal instanceof AbortSignal);
});
test('credential deadline leaves one tracked ignored-abort request and reports a fixed hint without starting QR',async t=>{
  const response=deferred(),f=fixture({fetchImpl:(_url,_init,action)=>action==='login'?response.promise:undefined});t.after(()=>f.cleanup());await f.backend.accountState();
  const timers=[];t.mock.method(globalThis,'setTimeout',(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer;});t.mock.method(globalThis,'clearTimeout',()=>{});
  const op=f.operation(),pending=f.backend.handle('account.login',{businessContext:f.context(op)},op);await flush();
  assert.deepEqual(await pending,[true,null]);const credentialTimer=timers.find(x=>x.ms===3000);assert.ok(credentialTimer);f.advance(3000);credentialTimer.fn();await flush();
  assert.equal(f.events.at(-1).payload.detail,'QQ_RECOVERY_FAILED');assert.equal(f.events.at(-1).payload.state,'error');assert.equal(f.backend.activeRequests.size,1);
  assert.equal(f.calls.filter(c=>c.url.endsWith('/api/auth/login')).length,1);assert.equal(f.calls.some(c=>c.url.endsWith('/RefreshQRcode')),false);
  const count=f.events.length;response.resolve(json({code:0,data:{Credential:'late-token'}}));await flush();assert.equal(f.events.length,count);assert.equal(f.backend.activeRequests.size,0);
});
test('recovery pending and heartbeat keep stable account and fresh operation evidence under an auth latch',async t=>{
  const f=fixture();t.after(()=>f.cleanup());await f.backend.accountState();f.setSendBody(w21Body());await f.command();
  const failure=f.backend.latestObservation,epoch=f.backend.authEpoch,op=f.operation(),operationId=randomUUID();
  assert.deepEqual(await f.backend.handle('account.login',{businessContext:{...f.context(op),operationId}},op),[true,null]);await flush();
  const pending=f.events.filter(e=>e.type==='account.state').at(-1).payload;
  assert.equal(pending.state,'login_pending');assert.equal(pending.selfId,f.backend.accountId);assert.equal(pending.businessHealth.operationId,operationId);
  assert.equal(pending.businessHealth.source,'reauthentication');assert.equal(pending.businessHealth.reason,'AUTHENTICATION_PENDING');
  assert.equal(pending.businessHealth.authentication,'reauth_required');assert.ok(pending.businessHealth.sequence>failure.sequence);
  assert.equal(pending.businessHealth.publicFreshQr,false);assert.equal('kernelResult'in pending.businessHealth,false);
  f.advance(10_000);const heartbeat=await f.backend.accountState(f.connection,{force:true});
  assert.equal(heartbeat.state,'login_pending');assert.equal(heartbeat.selfId,pending.selfId);assert.equal(heartbeat.businessHealth.operationId,operationId);
  assert.equal(heartbeat.businessHealth.source,'reauthentication');assert.ok(heartbeat.businessHealth.sequence>pending.businessHealth.sequence);
  assert.equal(f.backend.authEpoch,epoch);assert.ok(f.backend.authBlock);
});
test('public offline proof keeps QR pending even when only Core retained the authentication latch',async t=>{
  const f=fixture();t.after(()=>f.cleanup());await f.backend.accountState();const account=f.backend.accountId,epoch=f.backend.authEpoch,op=f.operation(),operationId=randomUUID();
  await f.backend.handle('account.login',{businessContext:{...f.context(op),operationId}},op);await flush();
  f.setLoginStatus({isLogin:false,isOffline:true});await f.backend.login.poll();
  const proof=f.events.filter(e=>e.payload.businessHealth?.publicFreshQr===false).at(-1).payload;
  assert.equal(proof.state,'login_pending');assert.equal(proof.selfId,account);assert.equal(proof.businessHealth.operationId,operationId);
  assert.equal(proof.businessHealth.source,'reauthentication');assert.equal(proof.businessHealth.reason,'AUTHENTICATION_PENDING');
  assert.equal(f.backend.selfId,null);assert.equal(f.backend.probeCache,null);assert.equal(f.backend.accountId,account);assert.equal(f.backend.authEpoch,epoch);
  const heartbeat=await f.backend.accountState(f.connection,{force:true});assert.equal(heartbeat.state,'login_pending');assert.equal(heartbeat.selfId,account);
  assert.equal('publicFreshQr'in heartbeat.businessHealth,false);assert.equal(f.events.filter(e=>e.type==='login.step'&&e.payload.qrPngBase64==='synthetic-png').length,1);
});
test('recovery API and QR failures terminate with a fixed reason without replaying kernel failure',async t=>{
  for(const phase of ['credential','empty-credential','unsafe-credential','refresh','status','encoding','deadline'])await t.test(phase,async t=>{
    const f=fixture({fetchImpl:(_url,_init,action)=>{if(phase==='credential'&&action==='login')return json({code:1,message:'token=secret'});if(phase==='empty-credential'&&action==='login')return json({code:0,data:{Credential:''}});if(phase==='unsafe-credential'&&action==='login')return json({code:0,data:{Credential:'token=secret\n'}});if(phase==='refresh'&&action==='RefreshQRcode')return json({code:1,message:'secret',data:null});if(phase==='status'&&action==='CheckLoginStatus')throw Error('token=secret');}});
    t.after(()=>f.cleanup());await f.backend.accountState();f.setSendBody(w21Body());await f.command();const failure=f.backend.latestObservation,epoch=f.backend.authEpoch;
    if(phase==='encoding')f.backend.loginEncodeQr=async()=>{throw Error('token=secret');};
    const op=f.operation(),operationId=randomUUID(),ack=await f.backend.handle('account.login',{businessContext:{...f.context(op),operationId}},op);await flush();await flush();
    if(phase==='deadline'){f.advance(180_000);await f.backend.login.poll();}
    assert.equal(ack[0],true);
    const last=await f.backend.accountState(f.connection,{force:true});assert.equal(last.state,'error');assert.equal(last.detail,'QQ_RECOVERY_FAILED');assert.equal(last.businessHealth.operationId,operationId);
    assert.equal(last.businessHealth.source,'reauthentication');assert.ok(last.businessHealth.sequence>failure.sequence);assert.equal(last.businessHealth.authentication,'reauth_required');
    assert.equal(f.backend.authEpoch,epoch);assert.ok(f.backend.authBlock);assert.equal(f.backend.login?.active??false,false);assert.equal(JSON.stringify(f.events).includes('secret'),false);
    assert.equal(f.calls.filter(c=>c.url.endsWith('/send_private_msg')).length,1);
  });
});

test('public refresh refusal fails safely without cached QR or a second mutation',async t=>{
 const f=fixture({fetchImpl:(_u,_i,a)=>a==='RefreshQRcode'?json({code:-1,message:'QQ Is Logined',data:null}):undefined});t.after(()=>f.cleanup());await f.backend.accountState();f.setSendBody(w21Body());await f.command();const epoch=f.backend.authEpoch,op=f.operation();
 assert.deepEqual(await f.backend.handle('account.login',{businessContext:f.context(op)},op),[true,null]);await flush();await flush();
 assert.equal(f.events.at(-1).payload.detail,'QQ_RECOVERY_FAILED');assert.equal(f.backend.authEpoch,epoch);assert.ok(f.backend.authBlock);assert.equal(f.backend.login.active,false);assert.equal(f.calls.some(c=>/logout|RestartNapCat|GetQQLoginQrcode/.test(c.url)),false);
});

test('public reset keeps connection and durable operation, waits through initializing, then authenticates ready with accepted false',async t=>{
 let resets=0,phase='old';const f=fixture({fetchImpl:(_u,_i,a)=>{
  if(a==='CheckLoginStatus')return json({code:0,data:phase==='old'?{isLogin:true,isOffline:false,qrcodeurl:'old',loginError:'',loginPhase:'ready',coreReady:true,qrLoginAccepted:false}:phase==='waiting'?{isLogin:false,isOffline:false,qrcodeurl:'new',loginError:'',loginPhase:'waiting_qrcode',coreReady:false,qrLoginAccepted:false}:phase==='initializing'?{isLogin:true,isOffline:false,qrcodeurl:'new',loginError:'',loginPhase:'initializing',coreReady:false,qrLoginAccepted:true}:{isLogin:true,isOffline:false,qrcodeurl:'new',loginError:'',loginPhase:'ready',coreReady:true,qrLoginAccepted:false}});
  if(a==='RestartNapCat'){resets++;phase='waiting';return json({code:0,data:null});}
 }});t.after(()=>f.cleanup());await f.backend.accountState();f.setSendBody(w21Body());await f.command();const connection=f.connection,epoch=f.backend.authEpoch,op=f.operation(),operationId=randomUUID();
 assert.deepEqual(await f.backend.handle('account.login',{businessContext:{...f.context(op),operationId}},op),[true,null]);await flush();await flush();assert.equal(resets,1);
 assert.equal(f.connection,connection);assert.equal(f.backend.authEpoch,epoch);assert.ok(f.backend.authBlock);assert.equal(f.events.some(e=>e.type==='login.step'&&e.payload.qrPngBase64==='synthetic-png'),true);
 const proof=f.events.find(e=>e.payload.businessHealth?.publicFreshQr===false);assert.equal(proof.payload.businessHealth.operationId,operationId);assert.equal(proof.payload.businessHealth.scope.connectionId,connection.connectionId);
 const before=f.calls.length;await f.backend.accountState(connection,{force:true});assert.equal(f.calls.length,before);
 phase='initializing';assert.equal(await f.backend.login.poll(),false);assert.equal(f.backend.authEpoch,epoch);assert.ok(f.backend.authBlock);
 phase='ready';assert.equal(await f.backend.login.poll(),true);assert.notEqual(f.backend.authEpoch,epoch);assert.equal(f.backend.authBlock,null);assert.equal(f.events.at(-1).payload.businessHealth.operationId,operationId);assert.equal(resets,1);
 assert.equal(f.calls.filter(c=>c.url.endsWith('/send_private_msg')).length,1);assert.equal(f.calls.some(c=>/GetQQLoginQrcode|RefreshQRcode/.test(c.url)),false);
});

test('new operation cancels credential preparation before it can reset the same connection',async t=>{
 const credential=deferred();let clients=0,resets=0;const f=fixture({fetchImpl:(_u,_i,a)=>a==='login'?credential.promise:undefined,loginClientFactory:()=>{clients++;return{prepareQRCodeRecovery:async()=>{resets++;return{qrcode:'new',loggedOut:true};},getLoginStatus:async()=>({state:'online',isLogin:true,isOffline:false})};}});t.after(()=>f.cleanup());await f.backend.accountState();
 const old=f.operation(),next=f.operation();assert.deepEqual(await f.backend.handle('account.login',{businessContext:f.context(old)},old),[true,null]);await flush();
 assert.deepEqual(await f.backend.handle('account.login',{businessContext:f.context(next)},next),[true,null]);await flush();credential.resolve(json({code:0,data:{Credential:'late'}}));await flush();
 assert.equal(clients,0);assert.equal(resets,0);assert.equal(f.calls.filter(c=>c.url.endsWith('/api/auth/login')).length,1);assert.equal(f.events.some(e=>e.payload.businessHealth?.publicFreshQr===true),false);
});

test('same-connection watcher started before reset cannot restore old worker identity or kernel evidence',async t=>{
 const status=deferred(),prepared=deferred();let held=false;const f=fixture({fetchImpl:(_u,_i,a)=>a==='get_status'&&held?status.promise:undefined,loginClientFactory:()=>({prepareQRCodeRecovery:()=>prepared.promise,getLoginStatus:async()=>({state:'online',isLogin:true,isOffline:false})})});t.after(()=>f.cleanup());await f.backend.accountState();held=true;const watcher=f.backend.accountState(f.connection,{force:true});
 const op=f.operation();await f.backend.handle('account.login',{businessContext:f.context(op)},op);await flush();status.resolve(json({status:'ok',retcode:0,data:{online:true}}));const payload=await watcher;assert.equal(payload.state,'login_pending');assert.equal(payload.businessHealth.source,'reauthentication');assert.equal(f.backend.selfId,null);
 f.backend.login.cancel();prepared.resolve({qrcode:'late',loggedOut:true});await flush();assert.equal(f.events.some(e=>e.type==='login.step'&&e.payload.qrPngBase64),false);
});

test('offline account hint supplies only current scope and never claims login or reads an identity',async t=>{
 const connection={instanceId:randomUUID(),connectionId:randomUUID(),businessHealthV1:true,isCurrent:()=>true};let calls=0;const backend=new NapCatBackend({webuiUrl:'http://synthetic.invalid:1',onebotUrl:'http://synthetic.invalid:2',webuiToken:'synthetic',listenPort:0,expectedAccountId:'3040314383',fetchImpl:async url=>{calls++;assert.equal(url.endsWith('/get_status'),true);return json({status:'ok',retcode:0,data:{online:false}});}});
 backend.capture=()=>connection;t.after(()=>{backend.login?.cancel();clearInterval(backend.pollTimer);});const state=await backend.accountState();assert.equal(state.state,'logged_out');assert.equal(state.selfId,null);assert.equal(backend.selfId,null);assert.equal(state.businessHealth.scope.accountId,'3040314383');assert.equal(state.businessHealth.scope.connectionId,connection.connectionId);assert.equal(state.businessHealth.authentication,'unknown');assert.equal(calls,1);
 const op={...connection,connection,operationId:randomUUID()},context={version:1,scope:state.businessHealth.scope,operationId:randomUUID()};assert.equal(backend.startLogin({businessContext:context},op),true);await flush();assert.equal(backend.selfId,null);
});
