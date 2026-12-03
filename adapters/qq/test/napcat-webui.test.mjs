import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NapCatWebUIClient } from '../src/napcat-webui.mjs';

const reply = data => ({ ok: true, json: async () => ({ code: 0, message: 'success', data }) });
const create = fetch => new NapCatWebUIClient({ baseUrl: 'http://napcat.invalid', credential: 'synthetic-token', fetch });

test('only the two fixed read-only POST paths use the injected transport', async () => {
  const calls = [];
  const client = create(async (url, init) => {
    calls.push([url, init]);
    return calls.length === 1 ? reply({ qrcode: 'synthetic-qr' }) : reply({ isLogin: true, isOffline: false, qrcodeurl: '', loginError: '' });
  });
  assert.deepEqual(await client.getQRCode(), { qrcode: 'synthetic-qr' });
  assert.deepEqual(await client.getLoginStatus(), { state: 'online', isLogin: true, isOffline: false, qrcodeurl: '', loginError: '' });
  assert.deepEqual(calls.map(x => x[0]), ['http://napcat.invalid/api/QQLogin/GetQQLoginQrcode', 'http://napcat.invalid/api/QQLogin/CheckLoginStatus']);
  for (const [, init] of calls) assert.deepEqual(init, { method: 'POST', headers: { Authorization: 'Bearer synthetic-token' }, redirect: 'error' });
  assert.equal(client.refresh, undefined);
});

test('fresh QR uses the exact public refresh path and qrcodeurl response field',async()=>{
  const calls=[],client=create(async(url,init)=>{calls.push([url,init]);return reply({qrcode:'cached-must-not-win',qrcodeurl:'public-fresh'});});
  assert.deepEqual(await client.refreshQRCode(),{qrcode:'public-fresh'});
  assert.deepEqual(calls,[['http://napcat.invalid/api/QQLogin/RefreshQRcode',{method:'POST',headers:{Authorization:'Bearer synthetic-token'},redirect:'error'}]]);
  assert.deepEqual(await create(async()=>reply({qrcode:'cached'})).refreshQRCode(),{qrcode:''});
});

test('offline and ambiguous observations remain distinct', async () => {
  for (const [isLogin, isOffline, state] of [[false, true, 'offline'], [false, false, 'unknown']]) {
    const client = create(async () => reply({ isLogin, isOffline, qrcodeurl: '', loginError: '' }));
    assert.equal((await client.getLoginStatus()).state, state);
  }
});

test('errors are classified without leaking server messages or transport details', async () => {
  for (const [fetch, code] of [
    [async () => { throw Error('synthetic-token'); }, 'TRANSPORT_ERROR'],
    [async () => ({ ok: false }), 'HTTP_ERROR'],
    [async () => ({ ok: true, json: async () => { throw Error('bad'); } }), 'INVALID_RESPONSE'],
    [async () => ({ ok: true, json: async () => ({ code: 1, message: 'Unauthorized synthetic-token' }) }), 'UPSTREAM_ERROR'],
    [async () => reply({ qrcode: '' }), 'INVALID_RESPONSE'],
  ]) await assert.rejects(create(fetch).getQRCode(), e => e.code === code && !e.message.includes('synthetic-token'));
});

test('rejects malformed or contradictory status rather than inventing a state', async () => {
  for (const data of [null, {}, { isLogin: true, isOffline: true, qrcodeurl: '', loginError: '' }, { isLogin: false, isOffline: false, qrcodeurl: null, loginError: '' }]) {
    await assert.rejects(create(async () => reply(data)).getLoginStatus(), { code: 'INVALID_RESPONSE' });
  }
});

test('requires injection, valid URL and safe credential', () => {
  assert.throws(() => new NapCatWebUIClient({ baseUrl: 'http://x', credential: 'x' }), /fetch injection/);
  for (const baseUrl of ['file:///test', 'http://a:b@host', 'http://host/?token=x'])
    assert.throws(() => new NapCatWebUIClient({ baseUrl, credential: 'x', fetch() {} }), /baseUrl/);
  assert.throws(() => new NapCatWebUIClient({ baseUrl: 'http://x', credential: 'x\ny', fetch() {} }), /credential/);
});

test('only the exact public online refusal and reconnecting response become safe actionable codes',async()=>{
 await assert.rejects(create(async()=>({ok:true,json:async()=>({code:-1,message:'QQ Is Logined',data:null})})).refreshQRCode(),{code:'QQ_SESSION_STILL_ONLINE'});
 await assert.rejects(create(async()=>reply({qrcodeurl:'',restarting:true})).refreshQRCode(),{code:'QQ_SESSION_RECONNECTING'});
 for(const message of ['QQ Is Logined token=secret','Unauthorized','other'])await assert.rejects(create(async()=>({ok:true,json:async()=>({code:-1,message,data:null})})).refreshQRCode(),e=>e.code==='UPSTREAM_ERROR'&&!e.message.includes('secret'));
});
