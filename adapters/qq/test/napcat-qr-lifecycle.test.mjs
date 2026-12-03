import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NapCatWebUIClient } from '../src/napcat-webui.mjs';
import { prepareQRCodeRecovery } from '../src/napcat-qr-lifecycle.mjs';

const status = (extra = {}) => ({ isLogin: false, isOffline: false, qrcodeurl: 'old-qr', loginError: '',
  loginPhase: 'waiting_qrcode', coreReady: false, qrLoginAccepted: false, ...extra });
const reply = data => ({ ok: true, json: async () => ({ code: 0, data }) });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture(observations, { write = null, sleepHook = () => {}, initialTime = 0 } = {}) {
  let time = initialTime, current = true, read = 0;
  const calls = [], progress = [];
  const client = new NapCatWebUIClient({ baseUrl: 'http://napcat.invalid', credential: 'synthetic', now: () => time,
    sleep: async ms => { time += ms; sleepHook({ time, cancel: () => { current = false; } }); },
    fetch: async (url, options) => {
      const action = url.split('/').at(-1); calls.push(action);
      assert.equal(options.headers.Authorization, 'Bearer synthetic');
      assert.equal(options.redirect, 'error');
      if (action === 'CheckLoginStatus') {
        const next = observations[Math.min(read++, observations.length - 1)];
        if (next instanceof Error) throw next;
        return reply(next);
      }
      if (write) return await write(action, options);
      assert.ok(['RestartNapCat', 'RefreshQRcode'].includes(action));
      return reply(null);
    },
  });
  const run = () => client.prepareQRCodeRecovery({ isCurrent: () => current, onProgress: value => progress.push(value) });
  return { client, calls, progress, run, cancel: () => { current = false; }, advance: ms => { time += ms; }, get time() { return time; } };
}

test('online session resets once and confirms the new worker waiting state before returning a fresh QR', async () => {
  const f = fixture([status({ isLogin: true, loginPhase: 'ready', coreReady: true, qrLoginAccepted: true }),
    status({ qrcodeurl: 'old-qr' }), status({ qrcodeurl: 'new-qr' })]);
  assert.deepEqual(await f.run(), { qrcode: 'new-qr', loggedOut: true, resetPerformed: true });
  assert.deepEqual(f.calls, ['CheckLoginStatus', 'RestartNapCat', 'CheckLoginStatus', 'CheckLoginStatus']);
  assert.deepEqual(f.progress, ['QQ_SESSION_RESETTING', 'QQ_QR_PREPARING']);
});

test('reconnecting session uses one public reset and tolerates transient read failures without a second mutation', async () => {
  const f = fixture([status({ loginPhase: 'reconnecting', qrcodeurl: '' }), new Error('synthetic network detail'), status({ qrcodeurl: 'fresh' })]);
  assert.deepEqual(await f.run(), { qrcode: 'fresh', loggedOut: true, resetPerformed: true });
  assert.equal(f.calls.filter(value => value === 'RestartNapCat').length, 1);
  assert.equal(f.calls.includes('RefreshQRcode'), false);
});

test('legacy null refresh acknowledgement is followed by read-only new-URL verification', async () => {
  const old = { isLogin: false, isOffline: true, qrcodeurl: 'legacy-old', loginError: '' };
  const f = fixture([old, old, { ...old, qrcodeurl: 'legacy-new' }]);
  assert.deepEqual(await f.run(), { qrcode: 'legacy-new', loggedOut: true, resetPerformed: false });
  assert.deepEqual(f.calls, ['CheckLoginStatus', 'RefreshQRcode', 'CheckLoginStatus', 'CheckLoginStatus']);
});

test('current refresh QR response is not accepted until matching new status exists', async () => {
  const f = fixture([status(), status(), status({ qrcodeurl: 'fresh-status' })], {
    write: async action => { assert.equal(action, 'RefreshQRcode'); return reply({ qrcodeurl: 'unconfirmed-response' }); },
  });
  assert.deepEqual(await f.run(), { qrcode: 'fresh-status', loggedOut: true, resetPerformed: false });
  assert.equal(f.calls.filter(value => value === 'RefreshQRcode').length, 1);
});

test('ambiguous false/false cannot trigger a mutation or masquerade as a logged-out edge', async () => {
  const f = fixture([{ isLogin: false, isOffline: false, qrcodeurl: 'old', loginError: '' }]);
  await assert.rejects(f.run(), { code: 'QQ_RECOVERY_FAILED' });
  assert.deepEqual(f.calls, ['CheckLoginStatus']);
  const online = status({ isLogin: true, loginPhase: 'ready', coreReady: true, qrLoginAccepted: true });
  const g = fixture([online, { isLogin: false, isOffline: false, qrcodeurl: 'new', loginError: '' }]);
  await assert.rejects(g.run(), { code: 'QQ_RECOVERY_TIMEOUT' });
  assert.equal(g.time, 45_000);
  assert.equal(g.calls.filter(value => value === 'RestartNapCat').length, 1);
});

test('unchanged QR, cached online, scanning or partial modern fields never pass recovery', async () => {
  for (const later of [status(), status({ isLogin: true, qrcodeurl: 'new', coreReady: true, qrLoginAccepted: true, loginPhase: 'ready' }),
    status({ qrcodeurl: 'new', qrLoginAccepted: true, loginPhase: 'qrcode_scanned' }),
    { isLogin: false, isOffline: false, qrcodeurl: 'new', loginError: '', loginPhase: 'waiting_qrcode' }]) {
    const f = fixture([status(), later]);
    await assert.rejects(f.run(), { code: 'QQ_RECOVERY_TIMEOUT' });
    assert.equal(f.time, 45_000);
    assert.equal(f.calls.filter(value => value === 'RefreshQRcode').length, 1);
    assert.equal(f.calls.includes('RestartNapCat'), false);
  }
});

test('strict optional field types fail without leaking upstream strings', async () => {
  for (const extra of [{ coreReady: 'false' }, { qrLoginAccepted: null }, { loginPhase: 1 }]) {
    const f = fixture([status(extra)]);
    await assert.rejects(f.run(), { code: 'QQ_RECOVERY_FAILED' });
    assert.deepEqual(f.calls, ['CheckLoginStatus']);
  }
  const f = fixture([status()], { write: async () => ({ ok: true, json: async () => ({ code: -1, data: null, message: 'token=secret' }) }) });
  await assert.rejects(f.run(), error => error.code === 'QQ_RECOVERY_FAILED' && !error.message.includes('secret'));
  assert.equal(f.calls.length, 2);
});

test('cancellation before observations, before mutation and during polling fences all later effects', async () => {
  const f = fixture([status()]); f.cancel();
  await assert.rejects(f.run(), { code: 'QQ_RECOVERY_FAILED' }); assert.equal(f.calls.length, 0);
  const h = fixture([status()]);
  let current = true;
  await assert.rejects(h.client.prepareQRCodeRecovery({ isCurrent: () => current, onProgress: () => { current = false; } }), { code: 'QQ_RECOVERY_FAILED' });
  assert.deepEqual(h.calls, ['CheckLoginStatus']);
  const j = fixture([status(), status()], { sleepHook: ({ cancel }) => cancel() });
  await assert.rejects(j.run(), { code: 'QQ_RECOVERY_FAILED' });
  assert.deepEqual(j.calls, ['CheckLoginStatus', 'RefreshQRcode', 'CheckLoginStatus']);
});

test('expired observations and late writes cannot publish recovery or cause a second mutation', async () => {
  let time = 0, mutations = 0;
  const client = { getLoginStatus: async () => { time = 45_000; return status(); }, refreshQRCode: async () => { mutations++; }, resetSession: async () => { mutations++; } };
  await assert.rejects(prepareQRCodeRecovery({ client, isCurrent: () => true, now: () => time }), { code: 'QQ_RECOVERY_TIMEOUT' });
  assert.equal(mutations, 0);
  const f = fixture([status()], { write: async () => { f.advance(45_000); return reply(null); } });
  await assert.rejects(f.run(), { code: 'QQ_RECOVERY_TIMEOUT' });
  assert.deepEqual(f.calls, ['CheckLoginStatus', 'RefreshQRcode']);
});

test('ignored abort holds the same-worker slot until the pending mutation settles', async () => {
  const pending = deferred(); let capturedSignal;
  const f = fixture([status({ isLogin: true, loginPhase: 'ready', coreReady: true, qrLoginAccepted: true }), status({ qrcodeurl: 'new' })], {
    write: async (_, options) => { capturedSignal = options.signal; return await pending.promise; },
  });
  const first = f.run(); await flush(); f.cancel();
  await assert.rejects(first, { code: 'QQ_RECOVERY_FAILED' });
  assert.equal(capturedSignal.aborted, true);
  const g = fixture([status(), status({ qrcodeurl: 'second-new' })]);
  await assert.rejects(g.run(), { code: 'QQ_RECOVERY_FAILED' }); assert.equal(g.calls.length, 0);
  assert.equal(f.calls.filter(value => value === 'RestartNapCat').length, 1);
  pending.resolve(reply(null)); await flush();
  assert.deepEqual(await g.run(), { qrcode: 'second-new', loggedOut: true, resetPerformed: false });
});

test('an unresolved transport is bounded by a real wall-clock deadline and keeps its slot until settlement', async () => {
  const pending = deferred(); let reads = 0;
  const client = { getLoginStatus: () => { reads++; return pending.promise; }, resetSession: async () => {}, refreshQRCode: async () => {} };
  await assert.rejects(prepareQRCodeRecovery({ client, isCurrent: () => true, timeoutMs: 15 }), { code: 'QQ_RECOVERY_TIMEOUT' });
  await assert.rejects(prepareQRCodeRecovery({ client, isCurrent: () => true, timeoutMs: 15 }), { code: 'QQ_RECOVERY_FAILED' });
  assert.equal(reads, 1); pending.resolve(status()); await flush();
});

test('legacy null is accepted only for fixed public write paths', async () => {
  const client = new NapCatWebUIClient({ baseUrl: 'http://writes.invalid', credential: 'synthetic', fetch: async () => reply(null) });
  assert.deepEqual(await client.refreshQRCode(), { qrcode: '' }); await client.resetSession();
  await assert.rejects(client.getLoginStatus(), { code: 'INVALID_RESPONSE' });
  await assert.rejects(client.getQRCode(), { code: 'INVALID_RESPONSE' });
});
