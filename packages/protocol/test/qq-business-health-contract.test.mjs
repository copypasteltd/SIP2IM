import test from 'node:test';
import assert from 'node:assert/strict';
import {businessHealthObservation,businessResult,adapterAck} from '../dist/index.js';
import {fixture,w21Body,flush} from '../../../adapters/qq/test/health-fixture.mjs';

test('actual NapCat synthetic outputs conform to protocol including sticky false-to-true recovery',async t=>{
 const f=fixture();t.after(()=>f.cleanup());
 const startup=await f.backend.accountState();assert.deepEqual(businessHealthObservation.parse(startup.businessHealth),startup.businessHealth);
 const operation=f.operation(),success=await f.command('message.send',{},operation);
 assert.deepEqual(businessResult.parse(success[2]),success[2]);assert.deepEqual(adapterAck.parse({refId:operation.operationId,ok:success[0],error:success[1],result:success[2]}).result,success[2]);
 f.setSendBody(w21Body());const failure=await f.command();assert.equal(businessResult.parse(failure[2]).errorClass,'auth_required');
 const login=f.operation(),context={...f.context(login),operationId:'11111111-1111-4111-8111-111111111111'};
 assert.deepEqual(await f.backend.handle('account.login',{businessContext:context},login),[true,null]);await flush();await flush();
 f.setLoginStatus({isLogin:false,isOffline:true});await f.backend.login.poll();
 const off=f.events.filter(event=>event.payload.businessHealth?.publicFreshQr===false).at(-1);assert.ok(off);
 assert.equal(off.payload.state,'login_pending');assert.equal(businessHealthObservation.parse(off.payload.businessHealth).source,'reauthentication');
 const old=off.payload.businessHealth.scope.authEpoch;
 f.setLoginStatus({isLogin:true,isOffline:false});await f.backend.login.poll();
 const on=f.events.filter(event=>event.payload.businessHealth?.publicFreshQr===true).at(-1);assert.ok(on);
 assert.equal(businessHealthObservation.parse(on.payload.businessHealth).authentication,'needs_revalidation');assert.notEqual(on.payload.businessHealth.scope.authEpoch,old);
 assert.equal(f.calls.filter(call=>call.url.endsWith('/send_private_msg')).length,2);
});
