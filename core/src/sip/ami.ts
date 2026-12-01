import net from 'node:net';

export interface AmiEvent { [key: string]: string }

/** Read-only Asterisk Manager client for security events (authentication failures, D15). */
export class AmiClient {
  private socket: net.Socket | undefined;
  private buffer = '';
  private stopped = false;
  private retry: ReturnType<typeof setTimeout> | undefined;
  constructor(private readonly opts: { port: number; user: string; password: string; onEvent(event: AmiEvent): void; onReady?(): void }) {}

  start(): void {
    if (this.stopped || this.socket) return;
    const socket = net.connect(this.opts.port, '127.0.0.1');
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.on('connect', () => {
      socket.write('Action: Login\r\nUsername: ' + this.opts.user + '\r\nSecret: ' + this.opts.password + '\r\nEvents: security,system\r\n\r\n');
    });
    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      if (this.buffer.length > 1_000_000) this.buffer = '';
      let end: number;
      while ((end = this.buffer.indexOf('\r\n\r\n')) >= 0) {
        const block = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 4);
        const event: AmiEvent = {};
        for (const line of block.split('\r\n')) { const i = line.indexOf(': '); if (i > 0) event[line.slice(0, i)] = line.slice(i + 2); }
        if (event.Event) { try { this.opts.onEvent(event); } catch { /* handler errors are ignored */ } }
        else if (event.Response === 'Success' && event.Message === 'Authentication accepted') { try { this.opts.onReady?.(); } catch { /* ignored */ } }
      }
    });
    const down = () => {
      if (this.socket !== socket) return;
      this.socket = undefined; this.buffer = '';
      if (!this.stopped) { this.retry = setTimeout(() => { this.retry = undefined; this.start(); }, 3000); this.retry.unref?.(); }
    };
    socket.on('close', down);
    socket.on('error', () => socket.destroy());
  }

  /** Sends a manager action when connected. */
  send(action: Record<string, string>): void {
    this.socket?.write(Object.entries(action).map(([k, v]) => k + ': ' + v.replace(/[\r\n]/g, '')).join('\r\n') + '\r\n\r\n');
  }

  stop(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.socket?.destroy(); this.socket = undefined;
  }
}

/** "IPV4/UDP/203.0.113.7/5060" → address and port. */
export function amiAddress(value: string | undefined): { ip: string | null; port: number | null } {
  const parts = (value ?? '').split('/');
  return parts.length >= 4 ? { ip: parts[2] ?? null, port: Number(parts[3]) || null } : { ip: null, port: null };
}
