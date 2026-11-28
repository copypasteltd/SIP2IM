import test from 'node:test';
import assert from 'node:assert/strict';
import { adminEvent, apiError, devicePayloads, adapterPayloads, adminRequests, platformMessageIdentity, timestamp } from '../dist/index.js';

test('integer fields retain Zod 3 finite integer acceptance', () => {
  const base = { token:'t', apkVersion:'1', apkCode:1, protocol:1, manufacturer:'m', model:'m', apiLevel:1, locale:'en' };
  for (const value of [-1e100, -9007199254740992, -1, 0, 1, 9007199254740992, 1e100]) {
    assert.equal(devicePayloads.hello.safeParse({...base, apkCode:value}).success, Number.isInteger(value));
    assert.equal(adminRequests.deviceBind.safeParse({code:'123456',manufacturer:'m',model:'m',apiLevel:value,apkVersion:'1',apkCode:1,locale:'en'}).success, Number.isInteger(value));
  }
  for (const value of [0.9999999999999999, 1.0000000000000002, 1.5, NaN, Infinity, -Infinity]) assert.equal(devicePayloads.hello.safeParse({...base, apkCode:value}).success, false);
  const capabilities = {login:true,sendMessage:true,receiveMessage:true,dial:true,receiveAudio:true,sendAudio:true,maxConcurrentCalls:9007199254740992};
  assert.equal(adapterPayloads.capabilities.safeParse(capabilities).success,true);
  assert.equal(timestamp.safeParse(9007199254740992).success,false);
});

test('objects strip unknown fields, strict identities reject extras, and nullable fields stay required', () => {
  const login = {username:'user',password:'pass'};
  assert.deepEqual(adminRequests.login.parse({...login,extra:true}), login);
  const identity = {version:1,accountId:'account',peer:{type:'user',id:'peer'},namespace:'server',messageId:'42'};
  assert.equal(platformMessageIdentity.safeParse({...identity,extra:true}).success,false);
  assert.equal(platformMessageIdentity.safeParse({...identity,peer:{...identity.peer,extra:true}}).success,false);
  const state = {state:'offline',selfId:null,alias:null,detail:null};
  assert.deepEqual(adapterPayloads['account.state'].parse(state),state);
  for (const key of ['selfId','alias','detail']) {
    const missing = {...state}; delete missing[key];
    assert.equal(adapterPayloads['account.state'].safeParse(missing).success,false);
    assert.equal(adapterPayloads['account.state'].safeParse({...state,[key]:undefined}).success,false);
  }
});

test('error details remain optional and nullable', () => {
  const error = {code:'BAD_REQUEST',message:'bad'};
  for (const extra of [{}, {details:undefined}, {details:null}, {details:{reason:'x'}}]) {
    const input = {error:{...error,...extra}};
    assert.deepEqual(apiError.parse(input),input);
  }
});

test('admin v2 binding uses a canonical attempt ID and rejects out-of-contract fields',()=>{
  const attemptId='A'.repeat(22);
  const binding={protocolVersion:2,attemptId,code:'123456',manufacturer:'Fixture',model:'Fixture',apkVersion:'1',apkCode:1,apiLevel:26,locale:'en'};
  assert.deepEqual(adminRequests.deviceBindV2.parse(binding),binding);
  assert.equal(adminRequests.deviceBindV2.safeParse({...binding,attemptId:'A'.repeat(21)+'B'}).success,false);
  assert.equal(adminRequests.deviceBindV2.safeParse({...binding,locale:'invalid\u0000'}).success,false);
  assert.equal(adminRequests.deviceBindV2.safeParse({...binding,extra:true}).success,false);
  assert.equal(adminRequests.simNumberConditional.safeParse({number:'123456',expectedNumber:null}).success,true);
  assert.equal(adminRequests.simNumberConditional.safeParse({number:'123456'}).success,false);
});

test('admin login challenge is mandatory and admin-only errors are not valid wire ACKs',()=>{
  const challengeId='00000000-0000-4000-8000-000000000001';
  assert.equal(adminRequests.loginSubmit.safeParse({step:'code',value:'fixture',challengeId}).success,true);
  assert.equal(adminRequests.loginSubmit.safeParse({step:'code',value:'fixture'}).success,false);
  assert.equal(adminRequests.loginSubmit.safeParse({step:'code',value:'fixture',challengeId:'00000000-0000-3000-8000-000000000001'}).success,false);
  assert.equal(apiError.safeParse({error:{code:'SETTINGS_CONFLICT',message:'SETTINGS_CONFLICT'}}).success,true);
  assert.equal(devicePayloads.ack.safeParse({refId:'fixture',ok:false,error:'SETTINGS_CONFLICT'}).success,false);
});

test('typed Telegram notification tags survive IPC and admin hints expose only kind',()=>{
  const caps={login:true,sendMessage:true,receiveMessage:true,dial:false,receiveAudio:false,sendAudio:false,maxConcurrentCalls:0,
    scopedText:1,scopedNotifications:1,scopedSmsForward:1};
  assert.deepEqual(adapterPayloads.capabilities.parse(caps),caps);
  assert.equal(adapterPayloads.capabilities.safeParse({...caps,scopedAlertPush:true}).success,false);
  const message={accountId:'42',userId:'9',text:'literal *fixture*',notificationKind:'sms'};
  assert.deepEqual(adapterPayloads['message.send'].parse(message),message);
  assert.equal(adapterPayloads['message.send'].safeParse({...message,notificationKind:'other'}).success,false);
  const hint={type:'telegram.notification.updated',ts:1,data:{kind:'alert'}};
  assert.deepEqual(adminEvent.parse({...hint,data:{...hint.data,text:'not projected'}}),hint);
  assert.equal(adminEvent.safeParse({...hint,data:{kind:'qq'}}).success,false);
});
