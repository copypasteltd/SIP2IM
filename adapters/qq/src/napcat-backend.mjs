// NapCat (OneBot 11) backend for the QQ adapter (I6, simple path).
// Talks only to a locally installed NapCat: WebUI for QR login, OneBot HTTP API for sending,
// and receives OneBot events posted to a loopback HTTP listener. Nothing is logged (D08).
import http from 'node:http';
import { createHash } from 'node:crypto';
import { NapCatWebUIClient } from './napcat-webui.mjs';
import { NapCatLoginController } from './napcat-login.mjs';

const state = (name, selfId = null) => ({ state: name, selfId, alias: null, detail: null });

export class NapCatBackend {
  constructor({ webuiUrl, webuiToken, onebotUrl, onebotToken, listenPort, fetchImpl = fetch }) {
    this.webuiUrl = webuiUrl; this.webuiToken = webuiToken; this.onebotUrl = onebotUrl.replace(/\/$/, '');
    this.onebotToken = onebotToken; this.listenPort = listenPort; this.fetch = fetchImpl;
    this.publish = () => {}; this.current = () => false; this.selfId = null; this.login = null; this.pollTimer = null;
  }

  async #credential() {
    const hash = createHash('sha256').update(this.webuiToken + '.napcat').digest('hex');
    const res = await this.fetch(this.webuiUrl.replace(/\/$/, '') + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hash }), redirect: 'error' });
    const body = await res.json();
    if (body?.code !== 0 || typeof body.data?.Credential !== 'string') throw new Error('webui auth failed');
    return body.data.Credential;
  }

  async onebot(action, params = {}) {
    const res = await this.fetch(this.onebotUrl + '/' + action, { method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json', ...(this.onebotToken ? { Authorization: 'Bearer ' + this.onebotToken } : {}) },
      body: JSON.stringify(params) });
    const body = await res.json();
    if (body?.status !== 'ok' || body.retcode !== 0) throw new Error('onebot ' + action + ' failed');
    return body.data;
  }

  async #loggedInId() {
    try { const info = await this.onebot('get_login_info'); return info?.user_id ? String(info.user_id) : null; } catch { return null; }
  }

  capabilities() {
    const voice = this.voice != null;
    return { login: true, sendMessage: true, receiveMessage: true, dial: voice, receiveAudio: voice, sendAudio: voice, maxConcurrentCalls: voice ? 1 : 0 };
  }

  async accountState() {
    this.selfId = await this.#loggedInId();
    return this.selfId ? state('logged_in', this.selfId) : state('logged_out');
  }

  async startLogin() {
    const credential = await this.#credential();
    const client = new NapCatWebUIClient({ baseUrl: this.webuiUrl, credential, fetch: this.fetch });
    this.login?.cancel(); clearInterval(this.pollTimer);
    this.login = new NapCatLoginController({ client, identityProvider: () => this.#loggedInId(), publish: (t, p) => this.publish(t, p),
      isCurrent: () => this.current(), ttlMs: 180_000 });
    if (!this.login.start()) return false;
    this.pollTimer = setInterval(async () => {
      if (!this.login) return;
      if (await this.login.poll()) { clearInterval(this.pollTimer); this.selfId = await this.#loggedInId(); }
    }, 2000);
    this.pollTimer.unref?.();
    return true;
  }

  async handle(type, payload) {
    try {
      if (type === 'account.login') return (await this.startLogin()) ? [true, null] : [false, 'CHANNEL_UNAVAILABLE'];
      if (type === 'account.login.submit') return [false, 'BAD_MESSAGE'];
      if (type === 'account.logout') return [false, 'CAPABILITY_UNSUPPORTED'];
      if (type === 'call.dial') {
        if (!this.voice) return [false, 'CAPABILITY_UNSUPPORTED'];
        if (!this.selfId || !(await this.voice.ready())) return [false, 'CHANNEL_UNAVAILABLE'];
        return await this.voice.dial(payload.callId, payload.userId, payload.audioChannel);
      }
      if (type === 'call.hangup') return this.voice ? await this.voice.hangup(payload.callId) : [true, null];
      if (type === 'message.send') {
        if (!/^[1-9][0-9]{4,12}$/.test(payload.userId) || !payload.text) return [false, 'BAD_MESSAGE'];
        await this.onebot('send_private_msg', { user_id: Number(payload.userId), message: [{ type: 'text', data: { text: payload.text } }] });
        return [true, null];
      }
      return [false, 'CAPABILITY_UNSUPPORTED'];
    } catch { return [false, 'CHANNEL_UNAVAILABLE']; }
  }

  /** Maps one OneBot private text message to the adapter message.received payload, or null. */
  static toMessage(event, selfId) {
    if (!event || event.post_type !== 'message' || event.message_type !== 'private' || event.sub_type !== 'friend') return null;
    const sender = String(event.user_id ?? '');
    if (!/^[1-9][0-9]{4,12}$/.test(sender) || sender === selfId) return null;
    const segments = Array.isArray(event.message) ? event.message : null;
    if (!segments || !segments.length || segments.some(s => s?.type !== 'text' || typeof s.data?.text !== 'string')) return null;
    const text = segments.map(s => s.data.text).join('');
    if (!text || text.length > 5000) return null;
    const ts = Number.isInteger(event.time) ? event.time * 1000 : Date.now();
    return { platformMessageId: String(event.message_id), senderId: sender, senderName: typeof event.sender?.nickname === 'string' ? event.sender.nickname.slice(0, 64) : null,
      chatType: 'private', forwarded: false, isContact: true, text, ts };
  }

  /** NapCat may finish a QR login after the adapter's 3-minute prompt ends; report it whenever it happens. */
  watchLogin(intervalMs = 10_000) {
    let last = null;
    const tick = async () => {
      if (!this.current()) return;
      const id = await this.#loggedInId();
      if (id !== last) {
        last = id; this.selfId = id;
        if (id) { this.login?.cancel(); clearInterval(this.pollTimer); }
        this.publish('account.state', id ? state('logged_in', id) : state('logged_out'));
      }
    };
    const timer = setInterval(() => { void tick().catch(() => {}); }, intervalMs);
    timer.unref?.();
    return timer;
  }

  listen(onMessage) {
    const server = http.createServer((req, res) => {
      if (req.method !== 'POST' || req.socket.remoteAddress !== '127.0.0.1' && req.socket.remoteAddress !== '::ffff:127.0.0.1') { res.statusCode = 403; return res.end(); }
      let size = 0; const chunks = [];
      req.on('data', c => { size += c.length; if (size > 1_048_576) req.destroy(); else chunks.push(c); });
      req.on('end', () => {
        res.statusCode = 204; res.end();
        let event; try { event = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return; }
        if (event?.post_type === 'meta_event' && event.meta_event_type === 'lifecycle') { void this.accountState().then(s => this.publish('account.state', s)).catch(() => {}); return; }
        const message = NapCatBackend.toMessage(event, this.selfId);
        if (message) onMessage(message);
      });
    });
    server.listen(this.listenPort, '127.0.0.1');
    return server;
  }
}
