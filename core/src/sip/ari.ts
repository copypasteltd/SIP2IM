import WebSocket from 'ws';

export interface AriEvent { type: string; [key: string]: unknown }
export class AriError extends Error { constructor(readonly status: number, message: string) { super(message); this.name = 'AriError'; } }

/** Minimal Asterisk REST Interface client (127.0.0.1 only). */
export class AriClient {
  private ws: WebSocket | undefined;
  private stopped = false;
  private retry: ReturnType<typeof setTimeout> | undefined;
  connected = false;
  constructor(private readonly opts: { port: number; user: string; password: string; app: string; host?: string;
    onEvent(event: AriEvent): void; onConnected?(up: boolean): void }) {}

  private get base() { return 'http://' + (this.opts.host ?? '127.0.0.1') + ':' + this.opts.port + '/ari'; }
  private get auth() { return 'Basic ' + Buffer.from(this.opts.user + ':' + this.opts.password).toString('base64'); }

  async request<T = unknown>(method: string, path: string, query: Record<string, string | number | boolean | undefined> = {}, body?: unknown): Promise<T> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined) q.set(k, String(v));
    const res = await fetch(this.base + path + (q.size ? '?' + q.toString() : ''), {
      method, headers: { Authorization: this.auth, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    if (!res.ok) throw new AriError(res.status, text.slice(0, 200));
    return (text ? JSON.parse(text) : undefined) as T;
  }

  start(): void {
    if (this.stopped || this.ws) return;
    const url = 'ws://' + (this.opts.host ?? '127.0.0.1') + ':' + this.opts.port + '/ari/events?' + new URLSearchParams({ app: this.opts.app, subscribeAll: 'false' });
    const ws = new WebSocket(url, { headers: { Authorization: this.auth } });
    this.ws = ws;
    ws.on('open', () => {
      this.connected = true;
      void this.request('POST', '/applications/' + this.opts.app + '/subscription', { eventSource: 'endpoint:PJSIP' }).catch(() => {});
      this.opts.onConnected?.(true);
    });
    ws.on('message', data => { try { this.opts.onEvent(JSON.parse(String(data)) as AriEvent); } catch { /* ignore malformed */ } });
    const down = () => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      if (this.connected) { this.connected = false; this.opts.onConnected?.(false); }
      if (!this.stopped) { this.retry = setTimeout(() => { this.retry = undefined; this.start(); }, 3000); this.retry.unref?.(); }
    };
    ws.on('close', down);
    ws.on('error', () => { try { ws.terminate(); } catch { /* closed */ } down(); });
  }

  stop(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    const ws = this.ws; this.ws = undefined; this.connected = false;
    try { ws?.terminate(); } catch { /* closed */ }
  }
}
