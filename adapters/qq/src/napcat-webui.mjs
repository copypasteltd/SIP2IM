// Read-only WebUI observations for NapCat b253fd82c4125988d2247155e9bcb037ae07480c.
// The supplied credential is an already-issued WebUI bearer, not the WebUI password.
// No implicit transport, login, refresh, retries, timers, or production wiring.
export class NapCatWebUIError extends Error {
  constructor(code) { super(code); this.name = 'NapCatWebUIError'; this.code = code; }
}

export class NapCatWebUIClient {
  #base; #fetch; #credential;
  constructor({ baseUrl, credential, fetch: fetchImpl } = {}) {
    let url;
    try { url = new URL(baseUrl); } catch { throw new TypeError('invalid baseUrl'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new TypeError('invalid baseUrl');
    }
    if (typeof credential !== 'string' || !credential || /[\r\n]/.test(credential)) throw new TypeError('invalid credential');
    if (typeof fetchImpl !== 'function') throw new TypeError('fetch injection required');
    this.#base = url.href.replace(/\/$/, ''); this.#credential = credential; this.#fetch = fetchImpl;
  }

  async #read(path) {
    let response;
    try {
      response = await this.#fetch(this.#base + path, {
        method: 'POST', headers: { Authorization: 'Bearer ' + this.#credential }, redirect: 'error',
      });
    } catch { throw new NapCatWebUIError('TRANSPORT_ERROR'); }
    if (!response || response.ok !== true) throw new NapCatWebUIError('HTTP_ERROR');
    let body;
    try { body = await response.json(); } catch { throw new NapCatWebUIError('INVALID_RESPONSE'); }
    if (!body || typeof body !== 'object' || Array.isArray(body) || !Number.isInteger(body.code)) throw new NapCatWebUIError('INVALID_RESPONSE');
    // Upstream uses HTTP 200 for application errors, including Unauthorized.
    if (body.code !== 0) {
      // Only this exact public refusal has a stable, actionable local meaning. Never expose raw messages.
      if (path === '/api/QQLogin/RefreshQRcode' && body.message === 'QQ Is Logined') throw new NapCatWebUIError('QQ_SESSION_STILL_ONLINE');
      throw new NapCatWebUIError('UPSTREAM_ERROR');
    }
    if (!body.data || typeof body.data !== 'object' || Array.isArray(body.data)) throw new NapCatWebUIError('INVALID_RESPONSE');
    return body.data;
  }

  async getQRCode() {
    const data = await this.#read('/api/QQLogin/GetQQLoginQrcode');
    if (typeof data.qrcode !== 'string' || data.qrcode.length === 0) throw new NapCatWebUIError('INVALID_RESPONSE');
    return { qrcode: data.qrcode };
  }

  /** Ask NapCat for a brand-new QR code (QQ codes expire after about two minutes). */
  async refreshQRCode() {
    const data = await this.#read('/api/QQLogin/RefreshQRcode');
    if (data.restarting === true && data.qrcodeurl === '') throw new NapCatWebUIError('QQ_SESSION_RECONNECTING');
    return { qrcode: typeof data.qrcodeurl === 'string' ? data.qrcodeurl : '' };
  }

  async getLoginStatus() {
    const data = await this.#read('/api/QQLogin/CheckLoginStatus');
    if (typeof data.isLogin !== 'boolean' || typeof data.isOffline !== 'boolean' ||
        (data.isLogin && data.isOffline) || typeof data.qrcodeurl !== 'string' || typeof data.loginError !== 'string') {
      throw new NapCatWebUIError('INVALID_RESPONSE');
    }
    // Both false also covers missing online evidence, not only logged-out.
    return { state: data.isLogin ? 'online' : data.isOffline ? 'offline' : 'unknown',
      isLogin: data.isLogin, isOffline: data.isOffline, qrcodeurl: data.qrcodeurl, loginError: data.loginError };
  }
}
