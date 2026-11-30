// QQ private voice through the KoishiRTC QQ bridge (I6 voice). The bridge runs beside NapCat
// and drives the official QQ AVSDK; call audio is exchanged through its two PulseAudio devices.
// This adapter only uses the bridge's loopback HTTP API and pipes PCM; it contains no bridge code.
// "connected" is reported only when the bridge reports the native room as connected (P06).
// Nothing is logged or recorded (D08).
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const FRAME = 1920; // 20 ms, 48 kHz, mono, s16le
const SINGLE = new Set(['dialing', 'calling']);

export function mapPhase(phase, wasConnected) {
  if (SINGLE.has(phase)) return phase === 'calling' ? 'ringing' : 'dialing';
  if (phase === 'connected') return 'connected';
  if (phase === 'ended' || phase === 'error') return wasConnected ? 'ended' : 'failed';
  return null;
}

export class KoishiVoice {
  constructor({ bridgeUrl, token, pulse, fetchImpl = fetch, spawnImpl = spawn, publish, sendAudio, ringTimeoutMs = 30_000 }) {
    this.base = bridgeUrl.replace(/\/$/, ''); this.token = token; this.pulse = pulse; this.fetch = fetchImpl; this.spawn = spawnImpl;
    this.publish = publish; this.sendAudio = sendAudio; this.ringTimeoutMs = ringTimeoutMs;
    this.call = null; this.bootId = null; this.after = 0; this.timer = null;
  }

  async #request(method, path, body) {
    const res = await this.fetch(this.base + path, { method, redirect: 'error',
      headers: { Authorization: 'Bearer ' + this.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await res.json().catch(() => null);
    if (!data || data.ok !== true) { const error = new Error(data?.error?.code ?? 'BRIDGE_ERROR'); error.code = data?.error?.code; throw error; }
    return data.data;
  }

  /** True when the bridge reports private dial as supported (native profile matched, host ready). */
  async ready() {
    try { const caps = await this.#request('GET', '/v1/capabilities'); return caps?.capabilities?.['private.dial']?.status === 'supported' || caps?.['private.dial']?.status === 'supported'; }
    catch { return false; }
  }

  busy() { return this.call !== null; }

  async dial(callId, userId, channel) {
    if (this.call) return [false, 'CHANNEL_BUSY'];
    if (!/^[1-9][0-9]{4,12}$/.test(userId)) return [false, 'BAD_MESSAGE'];
    const call = { callId, userId, channel, bridgeCallId: null, reported: null, connected: false, audio: null, timer: null };
    this.call = call;
    try {
      // Read the event cursor first so this call's events are not missed.
      if (this.bootId === null) { const ev = await this.#request('GET', '/v1/events?after=0'); this.bootId = ev.bootId; this.after = ev.nextSeq; }
      const receipt = await this.#request('POST', '/v1/calls/dial', { requestId: randomUUID(), peerUin: userId });
      call.bridgeCallId = receipt?.callId ?? receipt?.receipt?.callId ?? null;
    } catch {
      this.call = null;
      return [false, 'CHANNEL_UNAVAILABLE'];
    }
    this.#report(call, 'dialing', null);
    call.timer = setTimeout(() => { void this.#end(call, 'no_answer', true); }, this.ringTimeoutMs);
    this.#poll();
    return [true, null];
  }

  async hangup(callId) {
    const call = this.call;
    if (call && call.callId === callId) await this.#end(call, 'local_hangup', true);
    return [true, null];
  }

  audioFromCore(channel, pcm) {
    const call = this.call;
    if (!call || channel !== call.channel || !call.audio || pcm.length !== FRAME) return;
    try { call.audio.play.stdin.write(pcm); } catch { /* best effort */ }
  }

  #report(call, state, cause) {
    if (call.reported === state || call.reported === 'ended' || call.reported === 'failed') return;
    call.reported = state;
    if (state === 'connected') { call.connected = true; clearTimeout(call.timer); this.#startAudio(call); }
    void Promise.resolve(this.publish('call.state', { callId: call.callId, state, cause })).catch(() => {});
  }

  #poll() {
    clearTimeout(this.timer);
    if (!this.call) return;
    this.timer = setTimeout(async () => {
      const call = this.call;
      if (!call) return;
      try {
        const ev = await this.#request('GET', '/v1/events?after=' + this.after + '&bootId=' + encodeURIComponent(this.bootId ?? ''));
        if (ev.reset || ev.gap || ev.bootId !== this.bootId) {
          this.bootId = ev.bootId; this.after = ev.nextSeq;
          const current = await this.#request('GET', '/v1/calls/current');
          this.#apply(call, current);
        } else {
          this.after = ev.nextSeq;
          for (const event of ev.events ?? []) if (event.type === 'call.state' || event.type === 'host.restarted') this.#apply(call, event.call ?? (event.type === 'host.restarted' ? { phase: 'ended' } : null));
        }
      } catch { /* transient; keep polling until the ring timeout ends the call */ }
      this.#poll();
    }, 250);
  }

  #apply(call, bridgeCall) {
    if (this.call !== call) return;
    if (!bridgeCall) { if (call.bridgeCallId) void this.#end(call, 'unknown', false); return; }
    if (call.bridgeCallId && bridgeCall.id && bridgeCall.id !== call.bridgeCallId) return;
    if (!call.bridgeCallId && bridgeCall.direction === 'outgoing') call.bridgeCallId = bridgeCall.id;
    const state = mapPhase(bridgeCall.phase, call.connected);
    if (!state) return;
    if (state === 'ended' || state === 'failed') { void this.#end(call, bridgeCall.nativeEndEvent === 'peer.reject' ? 'rejected' : call.connected ? 'remote_hangup' : 'unreachable', false); return; }
    this.#report(call, state, null);
  }

  #pulseEnv() { return { ...process.env, PULSE_SERVER: this.pulse.server, LD_LIBRARY_PATH: this.pulse.libraryPath }; }

  #startAudio(call) {
    const env = this.#pulseEnv();
    const fmt = ['--format=s16le', '--rate=48000', '--channels=1', '--raw', '--latency-msec=40'];
    const rec = this.spawn(this.pulse.parec, ['-d', 'koishi_rtc_qq_speaker.monitor', ...fmt], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    const play = this.spawn(this.pulse.pacat, ['--playback', '-d', 'koishi_rtc_qq_mic', ...fmt], { env, stdio: ['pipe', 'ignore', 'ignore'] });
    let pending = Buffer.alloc(0);
    rec.stdout.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= FRAME) {
        const frame = pending.subarray(0, FRAME); pending = pending.subarray(FRAME);
        if (this.call === call) this.sendAudio(call.channel, Buffer.from(frame));
      }
    });
    play.stdin.on('error', () => {});
    call.audio = { rec, play };
  }

  #stopAudio(call) {
    if (!call.audio) return;
    try { call.audio.rec.kill(); } catch { /* gone */ }
    try { call.audio.play.stdin.end(); call.audio.play.kill(); } catch { /* gone */ }
    call.audio = null;
  }

  async #end(call, cause, hangup) {
    if (this.call !== call) return;
    this.call = null; clearTimeout(call.timer); clearTimeout(this.timer);
    this.#stopAudio(call);
    if (hangup && call.bridgeCallId) { try { await this.#request('POST', '/v1/calls/hangup', { requestId: randomUUID(), callId: call.bridgeCallId }); } catch { /* best effort */ } }
    const final = call.connected ? 'ended' : 'failed';
    call.reported = null;
    void Promise.resolve(this.publish('call.state', { callId: call.callId, state: final, cause })).catch(() => {});
    call.reported = final;
  }
}
