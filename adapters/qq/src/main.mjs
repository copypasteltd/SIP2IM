import net from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { parseBoundedJson } from './business-result.mjs';

const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const MAX_TIMESTAMP = 8_640_000_000_000_000;
// Keep this standalone executable aligned with packages/protocol/src/errors.ts.
const ACK_ERRORS = new Set([
  'BAD_REQUEST', 'BAD_MESSAGE', 'IDEMPOTENCY_KEY_REQUIRED', 'UNAUTHORIZED', 'LOGIN_LOCKED',
  'NOT_FOUND', 'CONFLICT', 'EVENT_TOO_LARGE', 'BINDING_INVALID', 'BINDING_EXPIRED', 'BINDING_RATE_LIMITED',
  'DEVICE_OFFLINE', 'DEVICE_BUSY', 'DEVICE_DISABLED', 'CALL_NOT_ENABLED', 'CAPABILITY_UNSUPPORTED',
  'SMS_PERMISSION_MISSING', 'CALL_PERMISSION_MISSING', 'SIM_NOT_FOUND', 'SIM_AMBIGUOUS',
  'SIM_NOT_READY', 'NO_DEFAULT_DEVICE', 'NUMBER_INVALID', 'NUMBER_EMERGENCY', 'NUMBER_REGION',
  'CHANNEL_UNAVAILABLE', 'CHANNEL_BUSY', 'NOT_PAIRED', 'PAIRING_INVALID', 'PAIRING_LOCKED',
  'CALL_NOT_RINGING', 'CALL_NOT_ACTIVE', 'CALL_NOT_FOUND', 'TIMEOUT_UNKNOWN', 'INTERNAL',
]);
function id() {
  let n = (BigInt(Date.now()) << 80n) | BigInt('0x' + randomBytes(10).toString('hex'));
  let value = ''; for (let i = 0; i < 26; i++) { value = alphabet[Number(n & 31n)] + value; n >>= 5n; }
  return 'ipc_' + value;
}
export function envelope(type, payload) { return { v: 1, type, id: id(), ts: Date.now(), payload }; }
const validId = value => typeof value === 'string' && /^ipc_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(value);
const validCall = value => typeof value === 'string' && /^cal_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(value);
const validIdentity = value => typeof value === 'string' && value.length>0 && value.length<=256 && value.trim()===value && value!=='0' && !/[\u0000-\u001f\u007f]/.test(value);
const validUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
function validBusinessContext(value) {
  return value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).length===3 && value.version===1 &&
    (validId(value.operationId)||validUuid(value.operationId)) && value.scope && typeof value.scope==='object' && !Array.isArray(value.scope) && Object.keys(value.scope).length===4 &&
    validUuid(value.scope.instanceId) && validUuid(value.scope.connectionId) && validUuid(value.scope.authEpoch) && validIdentity(value.scope.accountId);
}
function valid(m) {
  if (!m || m.v !== 1 || !validId(m.id) || !Number.isInteger(m.ts) || m.ts < 0 || m.ts > MAX_TIMESTAMP || typeof m.payload !== 'object' || !m.payload || Array.isArray(m.payload)) return false;
  const p = m.payload;
  switch (m.type) {
    // The shared ACK schema accepts an opaque string; only an exact pending ID selects an operation.
    case 'ack': return typeof p.refId === 'string' && (p.ok === true ? p.error === null : p.ok === false && ACK_ERRORS.has(p.error));
    case 'account.login': return p.businessContext === undefined || validBusinessContext(p.businessContext);
    case 'account.logout': return true;
    case 'account.login.submit': return ['qr','phone','code','password'].includes(p.step) && typeof p.value === 'string';
    case 'message.send': return typeof p.userId === 'string' && typeof p.text === 'string' && (p.accountId === undefined || validIdentity(p.accountId)) && (p.businessContext === undefined || validBusinessContext(p.businessContext));
    case 'call.hangup': return validCall(p.callId);
    case 'call.dial': return validCall(p.callId) && typeof p.userId === 'string' && Number.isInteger(p.audioChannel) && p.audioChannel >= 0 && p.audioChannel <= 255 && (p.businessContext === undefined || validBusinessContext(p.businessContext));
    default: return false;
  }
}
function encode(m) { const body = Buffer.from(JSON.stringify(m)); if (body.length + 1 > 1048576) throw Error('frame too large'); const b = Buffer.alloc(body.length + 5); b.writeUInt32BE(body.length + 1); b[4] = 1; body.copy(b, 5); return b; }
export class Client {
  constructor(path, handler = async () => [false, 'CAPABILITY_UNSUPPORTED'], timeout = 10000, now = () => performance.now(), startup = null) {
    this.startup = startup;
    this.path = path; this.handler = handler; this.timeout = timeout; this.now = now; this.pending = new Map(); this.recent = new Map(); this.inflight = new Map(); this.stopped = false;
    this.instanceId = randomUUID(); this.connections = new WeakMap();
  }
  /** Capture once before async work. A token never follows a replacement socket. */
  capture(socket = this.socket) {
    if (!socket) return null;
    let context = this.connections.get(socket);
    if (!context) {
      context = { socket, instanceId: this.instanceId, connectionId: randomUUID(), businessHealthV1: false, ready: false };
      context.isCurrent = () => !this.stopped && this.socket === socket && !socket.destroyed;
      context.publish = (type, payload) => this.publish(type, payload, context);
      this.connections.set(socket, context);
    }
    return context;
  }
  #takePending(id, entry) {
    if (this.pending.get(id) !== entry) return false;
    this.pending.delete(id);
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    return true;
  }
  #expire(id, entry) {
    if (this.#takePending(id, entry)) entry.reject(Error('ack timeout; outcome unknown'));
  }
  #disconnect(socket) {
    for (const [id, entry] of this.pending) {
      if (entry.socket === socket && this.#takePending(id, entry)) entry.reject(Error('disconnected; outcome unknown'));
    }
  }
  send(message, socket = this.socket) {
    return new Promise((resolve, reject) => {
      const isCurrent = () => !this.stopped && socket && socket === this.socket && !socket.destroyed;
      if (!isCurrent()) return reject(Error('disconnected'));
      const id = message.id;
      if (this.pending.has(id)) return reject(Error('report ID is already pending'));
      if (this.pending.size >= 64) return reject(Error('report capacity exhausted; outcome unknown'));
      const bytes = encode(message), write = socket.write;
      if (!isCurrent()) return reject(Error('disconnected'));
      if (this.pending.has(id)) return reject(Error('report ID is already pending'));
      const entry = { resolve, reject, socket, deadline:this.now() + this.timeout, timer:undefined };
      this.pending.set(id, entry);
      try { Reflect.apply(write, socket, [bytes]); }
      catch {
        if (this.#takePending(id, entry)) reject(Error('send failed; outcome unknown'));
        return;
      }
      const check = () => {
        if (this.pending.get(id) !== entry) return;
        const remaining = entry.deadline - this.now();
        if (remaining <= 0) this.#expire(id, entry);
        else entry.timer = setTimeout(check, Math.ceil(remaining));
      };
      check();
    });
  }
  async receive(message, socket = this.socket) {
    if (this.stopped || !socket || socket.destroyed || socket !== this.socket) return;
    if (!valid(message)) {
      if (message?.type !== 'ack' && validId(message?.id)) socket.write(encode(envelope('ack', {refId: message.id, ok:false, error:'BAD_MESSAGE'})));
      else socket.destroy();
      return;
    }
    if (message.type === 'ack') {
      const id = message.payload.refId, entry = this.pending.get(id);
      if (!entry || entry.socket !== socket) return;
      if (this.now() >= entry.deadline) this.#expire(id, entry);
      else if (this.#takePending(id, entry)) entry.resolve(message.payload);
      return;
    }
    const connection = this.capture(socket);
    const remembered = this.recent.get(message.id), running = this.inflight.get(message.id);
    // Retain the original operation across reconnect; a duplicate never moves it to a new scope.
    if ((remembered && remembered.socket !== socket) || (running && running.socket !== socket)) {
      socket.write(encode(envelope('ack', {refId:message.id,ok:false,error:'TIMEOUT_UNKNOWN'}))); return;
    }
    let result = remembered?.ack;
    if (!result) {
      let entry = running;
      if (!entry) {
        if (this.inflight.size >= 64) { socket.write(encode(envelope('ack',{refId:message.id,ok:false,error:'CHANNEL_BUSY'}))); return; }
        const operation = Object.freeze({ connection, instanceId: connection.instanceId, connectionId: connection.connectionId,
          businessHealthV1: connection.businessHealthV1, operationId: message.id, isCurrent: () => connection.ready && connection.isCurrent(), publish: connection.publish });
        const promise = (async () => {
          let outcome; try { outcome = await this.handler(message.type, message.payload, operation); } catch { outcome = [false, 'TIMEOUT_UNKNOWN']; }
          const ack = envelope('ack', {refId:message.id,ok:outcome[0],error:outcome[1],
            ...(operation.businessHealthV1 && outcome[2] ? {result:outcome[2]} : {})});
          this.recent.set(message.id, {socket,ack});
          if (this.recent.size > 500) this.recent.delete(this.recent.keys().next().value);
          return ack;
        })();
        entry = {socket,promise}; this.inflight.set(message.id, entry);
        void promise.finally(() => { if (this.inflight.get(message.id) === entry) this.inflight.delete(message.id); });
      }
      result = await entry.promise;
    }
    if (connection.isCurrent()) socket.write(encode(result));
  }
  connect() {
    return new Promise((resolve) => {
      const socket = net.createConnection(this.path); this.socket = socket;
      const connection = this.capture(socket);
      let buffer = Buffer.alloc(0); let queue = Promise.resolve(); let queued = 0, readyAt = null;
      socket.on('data', chunk => {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 4) {
          const length = buffer.readUInt32BE();
          if (!length || length > 1048576) { socket.destroy(); return; }
          if (buffer.length < length + 4) return;
          const frame = buffer.subarray(4, length + 4); buffer = buffer.subarray(length + 4);
          if (frame[0] === 2) {
            // [channel][v=1][format=3][flags][0][seq u32][captureTs u32][pcm]; silence (flag 4) carries no PCM.
            if (frame.length < 14 || frame[2] !== 1 || frame[3] !== 3) { socket.destroy(); return; }
            const pcm = (frame[4] & 4) !== 0 ? Buffer.alloc(1920) : Buffer.from(frame.subarray(14));
            if (connection.isCurrent() && connection.ready && pcm.length === 1920) { try { this.audioHandler?.(frame[1], pcm); } catch { /* best effort */ } }
            continue;
          }
          if (frame[0] !== 1) { socket.destroy(); return; }
          let message; try { message = parseBoundedJson(new TextDecoder('utf-8', {fatal:true}).decode(frame.subarray(1)), 1_048_576); } catch { socket.destroy(); return; }
          if (message?.type === 'ack') void this.receive(message, socket);
          else {
            if (++queued > 64) { socket.destroy(); return; }
            queue = queue.then(() => this.receive(message, socket)).catch(() => socket.destroy()).finally(() => { queued--; });
          }
        }
      });
      socket.on('connect', async () => {
        try {
          const reports = this.startup ? await this.startup(connection) : [{ login:false, sendMessage:false, receiveMessage:false, dial:false, receiveAudio:false, sendAudio:false, maxConcurrentCalls:0 }, { state:'logged_out', selfId:null, alias:null, detail:'platform backend unavailable' }];
          if (!connection.isCurrent()) return;
          if (!(await this.send(envelope('adapter.hello',{platform:'qq',adapterVersion:'0.1.1',protocol:1}),socket)).ok) throw Error('startup rejected');
          const accepted = await this.send(envelope('capabilities',reports[0]),socket);
          if (!accepted.ok || !connection.isCurrent()) throw Error('startup rejected');
          connection.businessHealthV1 = reports[0].businessHealthV1 === 1 && accepted.businessHealthV1 === 1;
          const account = typeof reports[1] === 'function' ? await reports[1]() : reports[1];
          if (!connection.isCurrent()) return;
          const payload = {...account}; if (!connection.businessHealthV1) delete payload.businessHealth;
          if (!(await this.send(envelope('account.state',payload),socket)).ok) throw Error('startup rejected');
          if (connection.isCurrent()) { connection.ready = true; readyAt = performance.now(); }
        } catch { socket.destroy(); }
      });
      socket.on('error', () => {});
      socket.on('close', () => {
        if (this.socket === socket) this.socket = undefined;
        this.#disconnect(socket);
        resolve(readyAt !== null && performance.now() - readyAt >= 30000);
      });
    });
  }
  async run() { let delay = 1000; while (!this.stopped) { const stable = await this.connect(); if (this.stopped) break; if (stable) delay = 1000; await new Promise(resolve => { this.wake = resolve; this.timer = setTimeout(resolve, delay); }); delay = Math.min(delay * 2, 30000); } }
  stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.socket) { this.#disconnect(this.socket); this.socket.destroy(); }
    clearTimeout(this.timer);
    this.wake?.();
  }
  /** The caller supplies the token captured before any await; no replay or socket substitution. */
  publish(type, payload, context) {
    if (!context?.isCurrent() || !context.ready) return;
    const safe = {...payload}; if (!context.businessHealthV1) delete safe.businessHealth;
    void this.send(envelope(type,safe),context.socket).catch(() => {});
  }
  isReady(context = this.capture()) { return !!context?.ready && context.isCurrent(); }
  /** Best-effort 48 kHz mono 20 ms audio frame to Core; never retried. */
  sendAudio(channel, pcm, context) {
    if (!context || !this.isReady(context) || pcm.length !== 1920) return;
    const socket = context.socket;
    this.audioSeq = ((this.audioSeq ?? 0) + 1) >>> 0;
    const b = Buffer.alloc(4 + 1 + 1 + 12 + 1920);
    b.writeUInt32BE(1 + 1 + 12 + 1920); b[4] = 2; b[5] = channel; b[6] = 1; b[7] = 3; b[8] = 0; b[9] = 0;
    b.writeUInt32LE(this.audioSeq, 10); b.writeUInt32LE(Math.floor(performance.now()) >>> 0, 14); pcm.copy(b, 18);
    try { socket.write(b); } catch { /* best effort */ }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { readFileSync } = await import('node:fs');
  const env = process.env;
  let client;
  if (env.NAPCAT_WEBUI_URL && env.NAPCAT_ONEBOT_URL) {
    const { NapCatBackend } = await import('./napcat-backend.mjs');
    const {accountIdentityCache}=await import('./account-identity.mjs');
    const identity=accountIdentityCache(env.QQ_ACCOUNT_IDENTITY_FILE ?? (process.argv[2] || '/run/voip-gateway/adapter-qq.sock')+'.account.json');
    const secret = name => env[name + '_FILE'] ? readFileSync(env[name + '_FILE'], 'utf8').trim() : (env[name] ?? '');
    const backend = new NapCatBackend({ webuiUrl: env.NAPCAT_WEBUI_URL, webuiToken: secret('NAPCAT_WEBUI_TOKEN'), onebotUrl: env.NAPCAT_ONEBOT_URL,
      onebotToken: secret('NAPCAT_ONEBOT_TOKEN'), listenPort: Number(env.QQ_EVENT_PORT || 47866),
      expectedAccountId:identity.accountId,onIdentityObserved:id=>identity.observe(id) });
    client = new Client(process.argv[2] || '/run/voip-gateway/adapter-qq.sock', (type, payload, operation) => backend.handle(type, payload, operation), 10000,
      () => performance.now(), async connection => [backend.capabilities(), () => backend.accountState(connection,{force:true,source:'startup'})]);
    backend.capture = () => client.capture();
    backend.publish = (type, payload, connection) => client.publish(type, payload, connection);
    backend.listen((message, connection) => client.publish('message.received', message, connection));
    backend.watchLogin();
    if (env.KOISHI_RTC_QQ_BRIDGE_URL) {
      const { KoishiVoice } = await import('./koishi-voice.mjs');
      const lib = env.QQ_PULSE_LIBRARY_PATH ?? '';
      backend.voiceFactory = captured => new KoishiVoice({ bridgeUrl: env.KOISHI_RTC_QQ_BRIDGE_URL, token: secret('KOISHI_RTC_QQ_BRIDGE_TOKEN'),
        pulse: { server: env.QQ_PULSE_SERVER, libraryPath: lib, parec: env.QQ_PAREC ?? 'parec', pacat: env.QQ_PACAT ?? 'pacat' },
        fetchImpl: backend.voiceFetch(captured), publish: (type, payload) => backend.voicePublish(type, payload, captured),
        sendAudio: (channel, pcm) => backend.voiceAudio(client.sendAudio.bind(client), channel, pcm, captured) });
      client.audioHandler = (channel, pcm) => backend.voiceAudio((ch, bytes) => backend.voice?.audioFromCore(ch, bytes), channel, pcm);
    }
  } else {
    client = new Client(process.argv[2] || '/run/voip-gateway/adapter-qq.sock');
  }
  // The event listener and timers keep the loop alive; exit explicitly once the IPC client stops.
  const exit = () => { client.stop(); setTimeout(() => process.exit(0), 200).unref(); };
  process.on('SIGINT', exit); process.on('SIGTERM', exit);
  await client.run();
}
