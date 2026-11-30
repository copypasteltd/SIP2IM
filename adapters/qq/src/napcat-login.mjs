// Standalone only: caller owns the connection, delivery ordering and integration.
// publish must synchronously submit an event; it must not queue an unchecked send.
import { performance } from 'node:perf_hooks';
import { qrChallengeToPngBase64 } from './qr-challenge.mjs';

export const MAX_LOGIN_TTL_MS = 5 * 60 * 1000;
const validIdentity = s => typeof s === 'string' && s.length > 0 && s.length <= 256 && s.trim() === s && s !== '0' && !/[\u0000-\u001f\u007f]/.test(s);
const state = (name, selfId = null, detail = null) => ({ state:name, selfId, alias:null, detail });

/** "登录失败: [1,{...,"message":"…"}]" → "QQ 拒绝登录：…"; other non-empty errors except QR expiry are kept verbatim. */
export function loginRefusal(error) {
  if (typeof error !== 'string' || !error.trim() || error.includes('二维码已过期')) return null;
  let text = error.trim();
  const json = text.indexOf('[');
  if (text.startsWith('登录失败') && json >= 0) {
    try {
      const detail = JSON.parse(text.slice(json))[1] ?? {};
      text = [detail.title, detail.message].filter(v => typeof v === 'string' && v).join(' ') +
        (Number.isInteger(detail.serverErrorCode) ? '（错误码 ' + detail.serverErrorCode + '）' : '');
    } catch { /* keep the raw text */ }
  }
  return ('QQ 拒绝登录：' + text).replace(/\s+/g, ' ').slice(0, 280);
}

export class NapCatLoginController {
  #client; #encode; #identity; #publish; #current; #now; #setTimer; #clearTimer; #ttlMs;
  #attempt = null; #serial = 0; #polling = false;
  constructor({ client, identityProvider, publish, isCurrent, ttlMs, encodeQr = qrChallengeToPngBase64,
    now = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    if (!client || typeof client.getQRCode !== 'function' || typeof client.getLoginStatus !== 'function' ||
        typeof identityProvider !== 'function' || typeof publish !== 'function' || typeof isCurrent !== 'function' ||
        typeof encodeQr !== 'function' || typeof now !== 'function' || typeof setTimer !== 'function' || typeof clearTimer !== 'function') throw new TypeError('invalid dependency');
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_LOGIN_TTL_MS) throw new TypeError('invalid ttlMs');
    this.#client = client; this.#identity = identityProvider; this.#publish = publish; this.#current = isCurrent;
    this.#encode = encodeQr; this.#ttlMs = ttlMs; this.#now = now; this.#setTimer = setTimer; this.#clearTimer = clearTimer;
  }
  #live(a) { return this.#attempt === a && this.#current(); }
  #emit(a, type, payload) { if (this.#live(a)) this.#publish(type, payload); }
  #end(a, name, detail = null) {
    if (this.#attempt !== a) return;
    this.#clearTimer(a.timer); this.#attempt = null;
    if (this.#current()) this.#publish('account.state', state(name, null, detail));
  }
  // An unscanned code simply expires: the account is back to logged out and a new login may start at once.
  #expire(a) { this.#end(a, 'logged_out', '二维码已过期，请点击“刷新二维码”或“登录”重新获取'); }
  #valid(a) {
    if (!this.#live(a)) return false;
    if (this.#now() >= a.deadline) { this.#expire(a); return false; }
    return true;
  }
  #schedule(a) {
    const remaining = a.deadline - this.#now();
    if (remaining <= 0) { this.#expire(a); return; }
    a.timer = this.#setTimer(() => { if (this.#live(a)) this.#schedule(a); }, Math.ceil(remaining));
  }
  // Returns immediately; QR acquisition/encoding happens once, without retries.
  start() {
    if (!this.#current()) return false;
    if (this.#attempt) this.#end(this.#attempt, 'error');
    if (!this.#current()) return false;
    const a = { id:++this.#serial, deadline:this.#now() + this.#ttlMs, timer:undefined };
    this.#attempt = a; this.#polling = false;
    this.#emit(a, 'account.state', state('login_pending'));
    if (!this.#valid(a)) return false;
    this.#schedule(a);
    void this.#prepare(a);
    return true;
  }
  async #prepare(a) {
    try {
      // Each login click asks NapCat for a new code; a stale one would already be expired on the phone.
      let fresh = '';
      if (typeof this.#client.refreshQRCode === 'function') {
        try { fresh = (await this.#client.refreshQRCode()).qrcode; } catch { fresh = ''; }
        if (!this.#valid(a)) return;
      }
      const qr = fresh ? { qrcode: fresh } : await this.#client.getQRCode();
      if (!this.#valid(a)) return;
      const png = await this.#encode(qr.qrcode);
      if (!this.#valid(a)) return;
      this.#emit(a, 'login.step', { step:'qr', qrPngBase64:png, hint:null });
    } catch { if (this.#valid(a)) this.#end(a, 'error'); }
  }
  // Polling is explicitly driven by the caller; concurrent polls are not duplicated.
  async poll() {
    const a = this.#attempt;
    if (!a || !this.#valid(a) || this.#polling) return false;
    this.#polling = true;
    try {
      const observation = await this.#client.getLoginStatus();
      if (!this.#valid(a)) return false;
      // QQ refused this login (e.g. risk control): end the attempt and show QQ's own message.
      const refusal = loginRefusal(observation.loginError);
      if (refusal && observation.isLogin !== true) { this.#end(a, 'logged_out', refusal); return false; }
      if (observation.state !== 'online' || observation.isLogin !== true || observation.isOffline !== false) return false;
      const selfId = await this.#identity();
      if (!this.#valid(a) || !validIdentity(selfId)) return false;
      this.#clearTimer(a.timer); this.#attempt = null;
      if (!this.#current()) return false;
      this.#publish('account.state', state('logged_in', selfId));
      return true;
    } catch { if (this.#valid(a)) this.#end(a, 'error'); return false; }
    finally { if (this.#attempt === a) this.#polling = false; }
  }
  // Local invalidation only; no external logout is attempted.
  cancel() { if (this.#attempt) this.#end(this.#attempt, 'error'); }
}
