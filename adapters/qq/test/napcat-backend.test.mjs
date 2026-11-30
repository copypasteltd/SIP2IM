import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NapCatBackend } from '../src/napcat-backend.mjs';

test('maps only private friend text messages', () => {
  const event = { post_type: 'message', message_type: 'private', sub_type: 'friend', user_id: 10001, message_id: 42, time: 1700000000,
    sender: { nickname: 'A' }, message: [{ type: 'text', data: { text: '短信 13800000000 你好' } }] };
  assert.deepEqual(NapCatBackend.toMessage(event, '99999'), { platformMessageId: '42', senderId: '10001', senderName: 'A', chatType: 'private',
    forwarded: false, isContact: true, text: '短信 13800000000 你好', ts: 1700000000000 });
  assert.equal(NapCatBackend.toMessage({ ...event, message_type: 'group' }, '99999'), null);
  assert.equal(NapCatBackend.toMessage({ ...event, message: [{ type: 'image', data: {} }] }, '99999'), null);
  assert.equal(NapCatBackend.toMessage({ ...event, user_id: 99999 }, '99999'), null);
});

test('sends private text through OneBot and reports failures without retry', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push([url, JSON.parse(init.body)]); return { json: async () => ({ status: 'ok', retcode: 0, data: {} }) }; };
  const backend = new NapCatBackend({ webuiUrl: 'http://127.0.0.1:1', webuiToken: 't', onebotUrl: 'http://127.0.0.1:2', onebotToken: '', listenPort: 0, fetchImpl });
  assert.deepEqual(await backend.handle('message.send', { userId: '10001', text: 'hi' }), [true, null]);
  assert.deepEqual(calls[0], ['http://127.0.0.1:2/send_private_msg', { user_id: 10001, message: [{ type: 'text', data: { text: 'hi' } }] }]);
  const failing = new NapCatBackend({ webuiUrl: 'http://127.0.0.1:1', webuiToken: 't', onebotUrl: 'http://127.0.0.1:2', onebotToken: '', listenPort: 0,
    fetchImpl: async () => ({ json: async () => ({ status: 'failed', retcode: 100 }) }) });
  assert.deepEqual(await failing.handle('message.send', { userId: '10001', text: 'hi' }), [false, 'CHANNEL_UNAVAILABLE']);
  assert.deepEqual(await failing.handle('call.dial', {}), [false, 'CAPABILITY_UNSUPPORTED']);
});

test('heartbeat uses the QQ kernel online flag and keeps the kick reason', async () => {
  let online = true, reachable = true;
  const fetchImpl = async url => {
    if (!reachable) throw new Error('ECONNREFUSED');
    const action = url.split('/').pop();
    const data = action === 'get_status' ? { online, good: online } : action === 'get_login_info' ? { user_id: 3040314383, nickname: 'B' } : {};
    return { json: async () => ({ status: 'ok', retcode: 0, data }) };
  };
  const backend = new NapCatBackend({ webuiUrl: 'http://127.0.0.1:1', webuiToken: 't', onebotUrl: 'http://127.0.0.1:2', onebotToken: '', listenPort: 0, fetchImpl });
  assert.deepEqual(await backend.accountState(), { state: 'logged_in', selfId: '3040314383', alias: null, detail: null });
  online = false;
  assert.deepEqual(await backend.accountState(), { state: 'logged_out', selfId: null, alias: null, detail: 'QQ 内核报告离线' });
  reachable = false;
  assert.equal((await backend.accountState()).detail, 'NapCat 无响应（QQ 进程未运行或正在重启）');
  // A bot_offline notice carries QQ's own tips; later heartbeats keep reporting that reason.
  const published = [];
  backend.publish = (type, payload) => published.push(payload);
  const server = backend.listen(() => {});
  await new Promise(resolve => server.listening ? resolve() : server.once('listening', resolve));
  const port = server.address().port;
  const res = await fetch('http://127.0.0.1:' + port + '/', { method: 'POST', body: JSON.stringify({ post_type: 'notice', notice_type: 'bot_offline', user_id: 3040314383, tag: '下线通知', message: '你的帐号在另一台电脑登录' }) });
  assert.equal(res.status, 204);
  server.close();
  assert.equal(published.length, 1);
  assert.equal(published[0].state, 'logged_out');
  assert.match(published[0].detail, /^被 QQ 强制下线（.+）：下线通知 - 你的帐号在另一台电脑登录$/);
  assert.equal((await backend.accountState()).detail, published[0].detail);
});
