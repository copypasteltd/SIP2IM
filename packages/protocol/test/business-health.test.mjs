import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {adapterAck,parseAdapterMessage,parseDeviceMessage,businessResult,businessHealthObservation,capabilities} from '../dist/index.js';
const scope={instanceId:randomUUID(),connectionId:randomUUID(),accountId:'42',authEpoch:randomUUID()};
const id='ipc_00000000000000000000000001';
const context={version:1,scope,operationId:id};
const rejected={...context,outcome:'rejected',errorClass:'auth_required',stage:'kernel_response',dispatch:'none',reason:'QQ_AUTH_REQUIRED',kernelResult:-10003,httpStatus:200,retcode:200};
const accepted={...context,outcome:'accepted',errorClass:'none',stage:'upstream_acceptance',dispatch:'accepted',reason:'UPSTREAM_ACCEPTED',upstreamMessageId:'123'};
test('adapter ACK evolves independently from shared device ACK and keeps safe structured fields',()=>{
 const payload={refId:id,ok:false,error:'CHANNEL_UNAVAILABLE',result:rejected};assert.deepEqual(adapterAck.parse(payload),payload);
 assert.deepEqual(parseAdapterMessage({v:1,type:'ack',id,ts:1,payload}).payload,payload);
 assert.throws(()=>parseDeviceMessage({v:1,type:'ack',id:'evt_00000000000000000000000001',ts:1,payload:{refId:id,ok:false,error:'QQ_AUTH_REQUIRED'}},'event'));
 assert.equal(adapterAck.safeParse({refId:id,ok:true,error:'CHANNEL_UNAVAILABLE'}).success,false);
 assert.equal(adapterAck.safeParse({refId:id,ok:true,error:null,result:rejected}).success,false);
 assert.equal(adapterAck.safeParse({refId:id,ok:false,error:'CHANNEL_UNAVAILABLE',result:accepted}).success,false);
 assert.deepEqual(adapterAck.parse({refId:id,ok:true,error:null,businessHealthV1:1}),{refId:id,ok:true,error:null,businessHealthV1:1});
});
test('acceptance needs an actual safe upstream ID and not HTTP/IPC success alone',()=>{
 assert.deepEqual(businessResult.parse(accepted),accepted);const {upstreamMessageId,...missing}=accepted;assert.equal(businessResult.safeParse(missing).success,false);
 for(const bad of [{...accepted,stage:'http'},{...accepted,dispatch:'maybe'},{...accepted,errorClass:'auth_required'},{...accepted,upstreamMessageId:'secret url?token=x'},{...rejected,raw:'secret'}])assert.equal(businessResult.safeParse(bad).success,false);
});
test('context and observations reject malformed identity sequence timestamps and raw text',()=>{
 const value={...context,sequence:1,observedAt:1,source:'status_probe',authentication:'needs_revalidation',reason:'STATUS_UNVERIFIED'};
 assert.deepEqual(businessHealthObservation.parse(value),value);
 for(const bad of [{...value,scope:{...scope,authEpoch:'old'}},{...value,sequence:1.5},{...value,sequence:-1},{...value,observedAt:NaN},{...value,reason:'raw stack'},{...value,raw:'secret'}])assert.equal(businessHealthObservation.safeParse(bad).success,false);
 for(const type of ['message.send','account.login','call.dial']) {
  const base=type==='message.send'?{userId:'9',text:'fixture'}:type==='call.dial'?{callId:'cal_00000000000000000000000001',userId:'9',audioChannel:1}:{};
  assert.deepEqual(parseAdapterMessage({v:1,type,id,ts:1,payload:{...base,businessContext:context}}).payload,{...base,businessContext:context});
 }
 assert.equal(capabilities.safeParse({login:true,sendMessage:false,receiveMessage:false,dial:false,receiveAudio:false,sendAudio:false,maxConcurrentCalls:0,businessHealthV1:2}).success,false);
});
