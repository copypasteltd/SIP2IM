// Fixed public NapCat WebUI observations and explicitly requested QR recovery.
// The credential is an already-issued WebUI bearer, not the WebUI password.
import { prepareQRCodeRecovery } from './napcat-qr-lifecycle.mjs';

export class NapCatWebUIError extends Error {
  constructor(code) { super(code); this.name = 'NapCatWebUIError'; this.code = code; }
}

export class NapCatWebUIClient {
  #base; #fetch; #credential; #now; #sleep;
  constructor({ baseUrl, credential, fetch: fetchImpl, now, sleep } = {}) {
    let url;
    try { url = new URL(baseUrl); } catch { throw new TypeError('invalid baseUrl'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new TypeError('invalid baseUrl');
    if (typeof credential !== 'string' || !credential || /[\r\n]/.test(credential)) throw new TypeError('invalid credential');
    if (typeof fetchImpl !== 'function') throw new TypeError('fetch injection required');
    if ((now !== undefined && typeof now !== 'function') || (sleep !== undefined && typeof sleep !== 'function')) throw new TypeError('invalid clock');
    this.#base = url.href.replace(/\/$/, ''); this.#credential = credential; this.#fetch = fetchImpl; this.#now = now; this.#sleep = sleep;
  }

  async #read(path, { isCurrent = () => true, signal } = {}) {
    const guard = () => { if (!isCurrent() || signal?.aborted) throw new NapCatWebUIError('QQ_RECOVERY_FAILED'); };
    guard();
    let response;
    try {
      response = await this.#fetch(this.#base + path, {
        method: 'POST', headers: { Authorization: 'Bearer ' + this.#credential }, redirect: 'error',
        ...(signal ? { signal } : {}),
      });
    } catch { guard(); throw new NapCatWebUIError('TRANSPORT_ERROR'); }
    guard();
    if (!response || response.ok !== true) throw new NapCatWebUIError('HTTP_ERROR');
    let body;
    try { body = await response.json(); } catch { guard(); throw new NapCatWebUIError('INVALID_RESPONSE'); }
    guard();
    if (!body || typeof body !== 'object' || Array.isArray(body) || !Number.isInteger(body.code)) throw new NapCatWebUIError('INVALID_RESPONSE');
    if (body.code !== 0) {
      if (path === '/api/QQLogin/RefreshQRcode' && body.message === 'QQ Is Logined') throw new NapCatWebUIError('QQ_SESSION_STILL_ONLINE');
      throw new NapCatWebUIError('UPSTREAM_ERROR');
    }
    // Legacy writes acknowledge with null. Reads must always return an object.
    if (body.data === null && ['/api/QQLogin/RefreshQRcode', '/api/QQLogin/RestartNapCat'].includes(path)) return null;
    if (!body.data || typeof body.data !== 'object' || Array.isArray(body.data)) throw new NapCatWebUIError('INVALID_RESPONSE');
    return body.data;
  }

  async getQRCode() {
    const data = await this.#read('/api/QQLogin/GetQQLoginQrcode');
    if (typeof data.qrcode !== 'string' || data.qrcode.length === 0) throw new NapCatWebUIError('INVALID_RESPONSE');
    return { qrcode: data.qrcode };
  }

  async refreshQRCode(options) {
    const data = await this.#read('/api/QQLogin/RefreshQRcode', options);
    if (data?.restarting === true && data.qrcodeurl === '') throw new NapCatWebUIError('QQ_SESSION_RECONNECTING');
    if (data && ((Object.hasOwn(data, 'qrcodeurl') && typeof data.qrcodeurl !== 'string') ||
        (Object.hasOwn(data, 'restarting') && typeof data.restarting !== 'boolean'))) throw new NapCatWebUIError('INVALID_RESPONSE');
    return { qrcode: typeof data?.qrcodeurl === 'string' ? data.qrcodeurl : '' };
  }

  async resetSession(options) {
    await this.#read('/api/QQLogin/RestartNapCat', options);
  }

  prepareQRCodeRecovery({ isCurrent, onProgress } = {}) {
    return prepareQRCodeRecovery({ client: this, isCurrent, onProgress, now: this.#now, sleep: this.#sleep, scope: this.#base });
  }

  async getLoginStatus(options) {
    const data = await this.#read('/api/QQLogin/CheckLoginStatus', options);
    if (typeof data.isLogin !== 'boolean' || typeof data.isOffline !== 'boolean' ||
        (data.isLogin && data.isOffline) || typeof data.qrcodeurl !== 'string' || typeof data.loginError !== 'string') throw new NapCatWebUIError('INVALID_RESPONSE');
    const extended = {};
    if (Object.hasOwn(data, 'loginPhase')) {
      if (typeof data.loginPhase !== 'string' || data.loginPhase.length > 64 || /[\u0000-\u001f\u007f]/.test(data.loginPhase)) throw new NapCatWebUIError('INVALID_RESPONSE');
      extended.loginPhase = data.loginPhase;
    }
    for (const key of ['coreReady', 'qrLoginAccepted']) {
      if (Object.hasOwn(data, key)) {
        if (typeof data[key] !== 'boolean') throw new NapCatWebUIError('INVALID_RESPONSE');
        extended[key] = data[key];
      }
    }
    // false/false alone also covers missing online evidence, not only logged-out.
    return { state: data.isLogin ? 'online' : data.isOffline ? 'offline' : 'unknown',
      isLogin: data.isLogin, isOffline: data.isOffline, qrcodeurl: data.qrcodeurl, loginError: data.loginError, ...extended };
  }
}
