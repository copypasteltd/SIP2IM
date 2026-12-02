import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_RESPONSE_BYTES, SEND_DEADLINE_MS, normalizeOneBotResponse, parseBoundedJson, readBoundedJson, startJsonRequest } from '../src/business-result.mjs';

// Public EventChecker envelope plus synthetic GeneralCallResult: not a production login/send.
export const eventRet = (result = -10003, errMsg = '身份验证失败，请你重新登录。(w21)') =>
  'EventChecker Failed: NTEvent serviceAndMethod:NodeIKernelMsgService/sendMsg ListenerName:NodeIKernelMsgListener/onMsgInfoListUpdate EventRet:\n' + JSON.stringify({result, errMsg}, null, 4) + '\n';
export const w21Body = () => ({status:'failed', retcode:200, data:null, message:eventRet(), wording:eventRet()});

test('HTTP200 failed EventRet w21 is fixed, safe, structured auth rejection', () => {
  const body=w21Body(); body.token='secret'; body.stack='secret URL?token=secret';
  assert.deepEqual(normalizeOneBotResponse(200,body),{outcome:'rejected',dispatch:'none',stage:'kernel_response',errorClass:'auth_required',reason:'QQ_AUTH_REQUIRED',httpStatus:200,retcode:200,kernelResult:-10003});
  assert.equal(JSON.stringify(normalizeOneBotResponse(200,body)).includes('secret'),false);
});
test('exact EventRet grammar rejects duplicate keys, wrong types, extra JSON, other methods and arbitrary w21',()=>{
  const prefix=eventRet().slice(0,eventRet().indexOf('{'));
  for(const text of [
    prefix+'{"result":-10003,"result":0,"errMsg":"身份验证失败，请你重新登录。(w21)"}',
    prefix+'{"result":"-10003","errMsg":"身份验证失败，请你重新登录。(w21)"}',
    prefix+'{"result":-10003,"errMsg":{},"message":"身份验证失败，请你重新登录。(w21)"}',
    eventRet()+JSON.stringify({result:-10003,errMsg:'身份验证失败，请你重新登录。(w21)'}),
    eventRet().replace('sendMsg','sendMsgBatch'),eventRet(-10003,'prefix 身份验证失败，请你重新登录。(w21)'),eventRet(-10003,'w21'),eventRet(-10003,'身份验证失败，请你重新登录。(w22)'),
    prefix+'{"result":-10003,"errMsg":"身份验证失败，请你重新登录。(w21)","nested":'+ '['.repeat(18)+'0'+']'.repeat(18)+'}',
  ]){const r=normalizeOneBotResponse(200,{status:'failed',retcode:200,data:null,message:text,wording:text});assert.equal(r.outcome,'unknown');assert.equal(r.dispatch,'maybe');assert.notEqual(r.errorClass,'auth_required');}
  const r=normalizeOneBotResponse(200,{status:'ok',retcode:0,data:{message_id:42},message:eventRet()});assert.equal(r.outcome,'unknown');
});
test('API credentials and unknown retcodes never masquerade as QQ authentication',()=>{
  for(const http of [401,403]) assert.equal(normalizeOneBotResponse(http,w21Body()).errorClass,'api_credentials');
  for(const body of [{status:'failed',retcode:200}, {status:'failed',retcode:123456,message:'w21'}, {status:'failed',retcode:200,message:'EventRet: '+JSON.stringify({result:-10003,errMsg:'(w21)'})}, {...w21Body(),message:eventRet().replace('EventChecker Failed','Timeout')}, {...w21Body(),wording:'different'}, {...w21Body(),message:eventRet(5)}]) {
    const result=normalizeOneBotResponse(200,body); assert.equal(result.outcome,'unknown'); assert.equal(result.dispatch,'maybe'); assert.notEqual(result.errorClass,'auth_required');
  }
});
test('only retcode0 + status ok + valid message id means acceptance, never delivery',()=>{
  for(const message_id of [undefined,null,0,'0','',false,{},'secret URL?token=secret',Number.MAX_SAFE_INTEGER+1]) assert.equal(normalizeOneBotResponse(200,{status:'ok',retcode:0,data:{message_id}}).outcome,'unknown');
  for(const message_id of [42,-42,'42','-42']) {const r=normalizeOneBotResponse(200,{status:'ok',retcode:0,data:{message_id}}); assert.equal(r.outcome,'accepted');assert.equal(r.upstreamMessageId,String(message_id));assert.equal('delivery' in r,false);}
  for(const body of [null,[],{}, {status:'failed',retcode:0,data:{message_id:42}}, {status:'ok',retcode:200,data:{message_id:42}}, {status:'ok',retcode:'0',data:{message_id:42}}]) assert.equal(normalizeOneBotResponse(200,body).outcome,'unknown');
});
test('JSON byte/depth/value/string/duplicate-key limits fail closed',async()=>{
  assert.deepEqual(parseBoundedJson('{"a":[1,true,null,"\\\"x"]}'),{a:[1,true,null,'"x']});
  for(const text of ['{"a":1,"a":2}','{"x":1} trailing','['.repeat(18)+'0'+']'.repeat(18),'['+Array(4097).fill('0').join(',')+']',JSON.stringify({x:'x'.repeat(8193)}),' '.repeat(MAX_RESPONSE_BYTES+1)]) assert.throws(()=>parseBoundedJson(text));
  await assert.rejects(readBoundedJson(new Response('x'.repeat(MAX_RESPONSE_BYTES+1))));
  await assert.rejects(readBoundedJson(new Response('{}',{headers:{'content-length':String(MAX_RESPONSE_BYTES+1)}})));
});
test('fetch start + failure/bad JSON are maybe unknown, safe and never retried',async()=>{
  assert.equal(SEND_DEADLINE_MS,7000);
  for(const fetchImpl of [async()=>{throw Error('URL?token=secret');},async()=>new Response('bad-secret')]) {
    const request=startJsonRequest({fetchImpl,url:'http://synthetic.invalid',init:{method:'POST'}}); const r=await request.result; await request.settled;
    assert.equal(JSON.stringify(r).includes('secret'),false); assert.ok(r.errorClass); const result=normalizeOneBotResponse(r.httpStatus,r.body);assert.equal(result.dispatch,'maybe');
  }
});
test('total deadline also bounds an unending JSON response body after headers',async t=>{
  let time=0,run,finish,signal;
  t.mock.method(globalThis,'setTimeout',fn=>{run=fn;return 1;});t.mock.method(globalThis,'clearTimeout',()=>{});
  const stream=new ReadableStream({start(controller){finish=()=>controller.close();}});
  const request=startJsonRequest({fetchImpl:async(_u,init)=>{signal=init.signal;return new Response(stream);},url:'http://synthetic.invalid',init:{method:'POST'},now:()=>time});
  await new Promise(resolve=>setImmediate(resolve));time=7000;run();const result=await request.result;assert.equal(result.reason,'DEADLINE_EXCEEDED');assert.equal(signal.aborted,true);finish();await request.settled;
});
test('total deadline covers response body and retains actual outstanding work',async t=>{
  let now=0,run,signal,done;
  t.mock.method(globalThis,'setTimeout',(fn)=>{run=fn;return 1;});t.mock.method(globalThis,'clearTimeout',()=>{});
  const request=startJsonRequest({fetchImpl:async(_url,init)=>{signal=init.signal; return await new Promise(r=>{done=r;});},url:'http://synthetic.invalid',init:{method:'POST'},now:()=>now});
  now=7000;run();const r=await request.result; assert.equal(r.reason,'DEADLINE_EXCEEDED');assert.equal(signal.aborted,true);
  done(new Response(JSON.stringify({status:'ok',retcode:0,data:{message_id:42}})));await request.settled;
});
