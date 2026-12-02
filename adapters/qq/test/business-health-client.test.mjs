import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { Client, envelope } from '../src/main.mjs';
import { deferred, flush } from './health-fixture.mjs';
const encode=message=>{const body=Buffer.from(JSON.stringify(message)),frame=Buffer.alloc(body.length+5);frame.writeUInt32BE(body.length+1);frame[4]=1;body.copy(frame,5);return frame;};
const decode=bytes=>JSON.parse(bytes.subarray(5));
function wire(){const socket=Object.assign(new EventEmitter(),{destroyed:false,frames:[],write(bytes){this.frames.push(Buffer.from(bytes));},destroy(){if(!this.destroyed){this.destroyed=true;this.emit('close');}}});return socket;}
function ack(socket,message,extra={}){socket.emit('data',encode(envelope('ack',{refId:message.id,ok:true,error:null,...extra})));}
const caps={login:true,sendMessage:true,receiveMessage:true,dial:false,receiveAudio:false,sendAudio:false,maxConcurrentCalls:0,businessHealthV1:1};
for(const accepted of [undefined,1,0,true])test('three startup frames; business support requires explicit capsACK 1 ('+accepted+')',async t=>{
  const socket=wire();t.mock.method(net,'createConnection',()=>socket);let stateContext;
  const client=new Client('unused',undefined,10000,()=>0,async connection=>[caps,()=>{stateContext={...connection};return{state:'logged_in',selfId:'10001',alias:null,detail:null,businessHealth:{synthetic:true}};}]);
  const done=client.connect();const connection=client.capture();socket.emit('connect');await flush();assert.equal(socket.frames.length,1);const hello=decode(socket.frames[0]);assert.equal(hello.type,'adapter.hello');ack(socket,hello);await flush();assert.equal(socket.frames.length,2);const capabilities=decode(socket.frames[1]);assert.equal(capabilities.type,'capabilities');assert.equal(stateContext,undefined);ack(socket,capabilities,accepted===undefined?{}:{businessHealthV1:accepted});await flush();
  assert.equal(socket.frames.length,3);const state=decode(socket.frames[2]);assert.equal(state.type,'account.state');assert.equal('businessHealth'in state.payload,accepted===1);assert.equal(stateContext.businessHealthV1,accepted===1);assert.equal(connection.ready,false);ack(socket,state);await flush();assert.equal(client.isReady(connection),true);socket.destroy();await done;
});
test('old startup account await cannot publish into replacement socket',async t=>{
  const d=deferred(),old=wire(),next=wire(),queue=[old,next];t.mock.method(net,'createConnection',()=>queue.shift());
  const client=new Client('unused',undefined,10000,()=>0,async()=>[caps,()=>d.promise]);const oldDone=client.connect();old.emit('connect');await flush();ack(old,decode(old.frames[0]));await flush();ack(old,decode(old.frames[1]),{businessHealthV1:1});await flush();old.destroy();await oldDone;const nextDone=client.connect();d.resolve({state:'logged_in',selfId:'10001',alias:null,detail:null});await flush();assert.equal(old.frames.length,2);assert.equal(next.frames.length,0);next.destroy();await nextDone;
});
test('tokens permanently bind instance/connection and reject old async publish/audio',async()=>{
  const client=new Client('unused'),old=wire(),next=wire();client.socket=old;const captured=client.capture();captured.ready=true;captured.businessHealthV1=true;client.socket=next;const current=client.capture();current.ready=true;
  assert.equal(captured.instanceId,current.instanceId);assert.notEqual(captured.connectionId,current.connectionId);assert.equal(captured.isCurrent(),false);
  captured.publish('account.state',{state:'logged_in'});client.sendAudio(1,Buffer.alloc(1920),captured);assert.equal(old.frames.length,0);assert.equal(next.frames.length,0);
  client.publish('account.state',{state:'logged_in'},null);client.sendAudio(1,Buffer.alloc(1920));assert.equal(next.frames.length,0);
});
test('handler receives immutable original context; old operation never upgrades onto reconnected socket',async()=>{
  const d=deferred(),old=wire(),next=wire();let captured,calls=0;const client=new Client('unused',async(_type,_payload,op)=>{calls++;captured=op;await d.promise;op.publish('account.state',{state:'logged_in',selfId:'10001'});return[true,null,{synthetic:true}];});
  client.socket=old;client.capture().ready=true;client.capture().businessHealthV1=true;const message=envelope('message.send',{userId:'10001',text:'synthetic'}),pending=client.receive(message,old);const oldId=captured.connectionId;client.socket=next;client.capture().ready=true;client.capture().businessHealthV1=true;await client.receive(message,next);assert.equal(calls,1);assert.equal(captured.isCurrent(),false);assert.equal(captured.connectionId,oldId);assert.equal(Object.isFrozen(captured),true);d.resolve();await pending;
  assert.equal(old.frames.length,0);assert.deepEqual(next.frames.map(decode).map(x=>x.payload),[{refId:message.id,ok:false,error:'TIMEOUT_UNKNOWN'}]);
  await client.receive(message,next);assert.equal(calls,1);assert.equal(next.frames.length,2);
});
test('ACK result only sent after negotiation; invalid context never reaches backend',async()=>{
  for(const supported of [false,true]) {const socket=wire(),client=new Client('unused',async()=>[false,'TIMEOUT_UNKNOWN',{synthetic:true}]);client.socket=socket;const connection=client.capture();connection.ready=true;connection.businessHealthV1=supported;await client.receive(envelope('message.send',{userId:'10001',text:'synthetic'}));assert.equal('result'in decode(socket.frames[0]).payload,supported);}
  const socket=wire();let calls=0;const client=new Client('unused',async()=>{calls++;return[true,null];});client.socket=socket;client.capture().ready=true;await client.receive(envelope('message.send',{userId:'10001',text:'synthetic',businessContext:{version:1,scope:{},operationId:'bad'}}));assert.equal(calls,0);assert.equal(decode(socket.frames[0]).payload.error,'BAD_MESSAGE');
});
