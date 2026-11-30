import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { KoishiVoice, mapPhase } from '../src/koishi-voice.mjs';

function fakeBridge() {
  const state = { events: [], seq: 0, calls: [] };
  const push = call => state.events.push({ seq: ++state.seq, type: 'call.state', call });
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname + new URL(url).search;
    state.calls.push([init.method, path.replace(/\?.*/, ''), init.body ? JSON.parse(init.body) : null]);
    const ok = data => ({ json: async () => ({ ok: true, protocolVersion: 1, data }) });
    if (path.startsWith('/v1/capabilities')) return ok({ capabilities: { 'private.dial': { status: 'supported' } } });
    if (path.startsWith('/v1/events')) {
      const after = Number(new URL(url).searchParams.get('after'));
      return ok({ bootId: 'b1', events: state.events.filter(e => e.seq > after), nextSeq: state.seq, reset: false, gap: false });
    }
    if (path === '/v1/calls/dial') return ok({ requestId: 'r', callId: 'qqcall1', status: 'submitted' });
    if (path === '/v1/calls/hangup') return ok({ status: 'submitted' });
    return ok(null);
  };
  return { state, push, fetchImpl };
}
function fakeSpawn(spawned) {
  return (cmd, args) => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => { child.killed = true; };
    spawned.push({ cmd, args, child }); return child;
  };
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const pulse = { server: 'unix:/x', libraryPath: '', parec: 'parec', pacat: 'pacat' };

test('maps bridge phases without claiming a connection early', () => {
  assert.equal(mapPhase('dialing', false), 'dialing');
  assert.equal(mapPhase('calling', false), 'ringing');
  assert.equal(mapPhase('connected', false), 'connected');
  assert.equal(mapPhase('ended', false), 'failed');
  assert.equal(mapPhase('ended', true), 'ended');
  assert.equal(mapPhase('accepting', false), null);
});

test('dials by QQ number, reports connected only on a connected room, then moves audio both ways', async () => {
  const bridge = fakeBridge(), spawned = [], published = [], sent = [];
  const voice = new KoishiVoice({ bridgeUrl: 'http://127.0.0.1:1', token: 't', pulse, fetchImpl: bridge.fetchImpl, spawnImpl: fakeSpawn(spawned),
    publish: (type, payload) => published.push([payload.state, payload.cause]), sendAudio: (ch, pcm) => sent.push([ch, pcm.length]) });
  assert.equal(await voice.ready(), true);
  assert.deepEqual(await voice.dial('cal_1', '10001', 5), [true, null]);
  assert.deepEqual(bridge.state.calls.find(c => c[1] === '/v1/calls/dial')[2].peerUin, '10001');
  bridge.push({ id: 'qqcall1', direction: 'outgoing', phase: 'calling' });
  await wait(400);
  assert.deepEqual(published, [['dialing', null], ['ringing', null]]);
  assert.equal(spawned.length, 0);
  bridge.push({ id: 'qqcall1', direction: 'outgoing', phase: 'connected' });
  await wait(400);
  assert.deepEqual(published.at(-1), ['connected', null]);
  assert.equal(spawned.length, 2);
  spawned[0].child.stdout.write(Buffer.alloc(1920 * 2));
  await wait(10);
  assert.deepEqual(sent, [[5, 1920], [5, 1920]]);
  const played = [];
  spawned[1].child.stdin.on('data', d => played.push(d.length));
  voice.audioFromCore(5, Buffer.alloc(1920));
  await wait(10);
  assert.deepEqual(played, [1920]);
  bridge.push({ id: 'qqcall1', direction: 'outgoing', phase: 'ended' });
  await wait(400);
  assert.deepEqual(published.at(-1), ['ended', 'remote_hangup']);
  assert.equal(voice.busy(), false);
  assert.ok(spawned[0].child.killed);
});

test('an unanswered call times out, hangs up the bridge call and reports failure', async () => {
  const bridge = fakeBridge(), published = [];
  const voice = new KoishiVoice({ bridgeUrl: 'http://127.0.0.1:1', token: 't', pulse, fetchImpl: bridge.fetchImpl, spawnImpl: fakeSpawn([]),
    publish: (type, payload) => published.push([payload.state, payload.cause]), sendAudio: () => {}, ringTimeoutMs: 100 });
  await voice.dial('cal_2', '10001', 1);
  await wait(300);
  assert.deepEqual(published.at(-1), ['failed', 'no_answer']);
  assert.ok(bridge.state.calls.some(c => c[1] === '/v1/calls/hangup'));
  assert.deepEqual(await voice.dial('cal_3', 'abc', 1), [false, 'BAD_MESSAGE']);
});
