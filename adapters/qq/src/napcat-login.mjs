// Standalone only: caller owns the connection, delivery ordering and integration.
// publish must synchronously submit an event; it must not queue an unchecked send.
import { performance } from 'node:perf_hooks';
import { qrChallengeToPngBase64 } from './qr-challenge.mjs';

export const MAX_LOGIN_TTL_MS = 5 * 60 * 1000;
const state = (name, selfId = null, detail = null) => ({state:name,selfId,alias:null,detail});
const validIdentity = s => typeof s === 'string' && s.length > 0 && s.length <= 256 && s.trim() === s && s !== '0' && !/[\u0000-\u001f\u007f]/.test(s);
const recoveryProgress = new Set(['QQ_SESSION_RESETTING','QQ_QR_PREPARING']);
/** Fixed reasons only: public login errors may contain tokens, account data or URLs. */
export function loginRefusal(error) {
  if (typeof error !== 'string' || !error.trim() || error.includes('二维码已过期')) return null;
  return 'QQ_LOGIN_REFUSED';
}

export class NapCatLoginController {
  #client; #encode; #identity; #publish; #current; #now; #setTimer; #clearTimer; #ttlMs;
  #attempt = null; #serial = 0; #polling = false;
  #requireFresh; #expectedAccount; #onLoggedOut; #onAuthenticated;
  constructor({ client, identityProvider, publish, isCurrent, ttlMs, encodeQr = qrChallengeToPngBase64,
    requireFreshAuthentication = true, expectedAccountId = null, onLoggedOut = () => {}, onAuthenticated = () => true,
    now = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    if (!client || typeof client.getLoginStatus !== 'function' ||
        (typeof client.prepareQRCodeRecovery !== 'function' && typeof client.getQRCode !== 'function') ||
        typeof identityProvider !== 'function' || typeof publish !== 'function' || typeof isCurrent !== 'function' ||
        typeof encodeQr !== 'function' || typeof onLoggedOut !== 'function' || typeof onAuthenticated !== 'function' || typeof requireFreshAuthentication !== 'boolean' || typeof now !== 'function' || typeof setTimer !== 'function' || typeof clearTimer !== 'function') throw new TypeError('invalid dependency');
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_LOGIN_TTL_MS) throw new TypeError('invalid ttlMs');
    this.#client = client; this.#identity = identityProvider; this.#publish = publish; this.#current = isCurrent;
    this.#encode = encodeQr; this.#ttlMs = ttlMs; this.#now = now; this.#setTimer = setTimer; this.#clearTimer = clearTimer;
    this.#requireFresh = requireFreshAuthentication; this.#expectedAccount = expectedAccountId; this.#onLoggedOut = onLoggedOut; this.#onAuthenticated = onAuthenticated;
  }
  #live(a) { return this.#attempt === a && this.#current(); }
  #emit(a, type, payload) { if (this.#live(a)) this.#publish(type, payload); }
  #end(a, name, detail = null) {
    if (this.#attempt !== a) return;
    this.#clearTimer(a.timer); this.#attempt = null;
    if (this.#current()) this.#publish('account.state', state(name, null, detail));
  }
  #failure(a, error) { this.#end(a, 'error', error?.code === 'QQ_RECOVERY_TIMEOUT' ? 'QQ_RECOVERY_TIMEOUT' : 'QQ_RECOVERY_FAILED'); }
  #expire(a) { this.#end(a, 'logged_out', 'QQ_RECOVERY_FAILED'); }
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
  // Returns immediately; preparation and QR encoding retain the original absolute deadline.
  start() {
    if (!this.#current()) return false;
    if (this.#attempt) this.#end(this.#attempt, 'error', 'QQ_RECOVERY_FAILED');
    if (!this.#current()) return false;
    const a = { id:++this.#serial, deadline:this.#now() + this.#ttlMs, timer:undefined, fresh:false, prepared:false, loggedOut:false, hinted:false };
    this.#attempt = a; this.#polling = false;
    this.#emit(a, 'account.state', state('login_pending'));
    if (!this.#valid(a)) return false;
    this.#schedule(a);
    void this.#prepare(a);
    return true;
  }
  async #prepare(a) {
    try {
      let qr;
      if (typeof this.#client.prepareQRCodeRecovery === 'function') {
        const prepared = await this.#client.prepareQRCodeRecovery({isCurrent:()=>this.#valid(a),onProgress:hint=>{
          if (this.#valid(a) && recoveryProgress.has(hint)) this.#emit(a,'login.step',{step:'qr',qrPngBase64:null,hint});
        }});
        if (!this.#valid(a)) return;
        if (prepared?.loggedOut !== true || typeof prepared.qrcode !== 'string' || !prepared.qrcode) { this.#failure(a); return; }
        a.fresh = true; a.loggedOut = true;
        // Only the helper's same-attempt public proof establishes the new logged-out challenge.
        await this.#onLoggedOut();
        if (!this.#valid(a)) return;
        qr = {qrcode:prepared.qrcode};
      } else {
        // Legacy injected clients retain the conservative explicit offline edge.
        let fresh = '';
        if (typeof this.#client.refreshQRCode === 'function') {
          try { fresh = (await this.#client.refreshQRCode()).qrcode; } catch (error) {
            if (this.#valid(a) && ['QQ_SESSION_STILL_ONLINE','QQ_SESSION_RECONNECTING'].includes(error?.code)) { this.#end(a, 'error', error.code); return; }
          }
          if (!this.#valid(a)) return;
        }
        if (this.#requireFresh && !fresh) { this.#end(a, 'error', 'RECOVERY_UNCONFIRMED'); return; }
        a.fresh = !!fresh;
        qr = fresh ? {qrcode:fresh} : await this.#client.getQRCode();
      }
      if (!this.#valid(a)) return;
      const png = await this.#encode(qr.qrcode);
      if (!this.#valid(a)) return;
      a.prepared = true; a.qrPngBase64 = png;
      this.#emit(a, 'login.step', { step:'qr', qrPngBase64:png, hint:null });
    } catch (error) { if (this.#valid(a)) this.#failure(a,error); }
  }
  // Polling is explicitly driven by the caller; concurrent polls are not duplicated.
  async poll() {
    const a = this.#attempt;
    if (!a || !this.#valid(a) || this.#polling) return false;
    this.#polling = true;
    try {
      if (!a.prepared) return false;
      const observation = await this.#client.getLoginStatus();
      if (!this.#valid(a)) return false;
      const refusal = loginRefusal(observation.loginError);
      if (refusal && observation.isLogin !== true) { this.#end(a, 'logged_out', refusal); return false; }
      // Unqualified false/false is still ambiguous; the modern helper supplies the official stage proof.
      if (a.fresh && observation.state === 'offline' && observation.isLogin === false && observation.isOffline === true && !a.loggedOut) {
        a.loggedOut = true; await this.#onLoggedOut(); if (!this.#valid(a)) return false;
        if(a.hinted){a.hinted=false;this.#emit(a,'login.step',{step:'qr',qrPngBase64:a.qrPngBase64,hint:null});}
      }
      if (observation.state !== 'online' || observation.isLogin !== true || observation.isOffline !== false) return false;
      const extended = ['loginPhase','coreReady','qrLoginAccepted'].some(key=>key in observation);
      if (extended && (observation.loginPhase !== 'ready' || observation.coreReady !== true || typeof observation.qrLoginAccepted !== 'boolean')) return false;
      if (this.#requireFresh && (!a.fresh || !a.loggedOut)) {
        if (!a.hinted) { a.hinted=true;this.#emit(a,'login.step',{step:'qr',qrPngBase64:a.qrPngBase64,hint:'RECOVERY_UNCONFIRMED'}); }
        return false;
      }
      const selfId = await this.#identity();
      if (!this.#valid(a) || !validIdentity(selfId) || (this.#expectedAccount && selfId !== this.#expectedAccount)) return false;
      if (!(await this.#onAuthenticated(selfId)) || !this.#valid(a)) return false;
      this.#clearTimer(a.timer); this.#attempt = null;
      if (!this.#current()) return false;
      this.#publish('account.state', state('logged_in', selfId));
      return true;
    } catch (error) { if (this.#valid(a)) this.#failure(a,error); return false; }
    finally { if (this.#attempt === a) this.#polling = false; }
  }
  get active() { return this.#attempt !== null; }
  cancel() { if (this.#attempt) this.#end(this.#attempt, 'error', 'QQ_RECOVERY_FAILED'); }
}
