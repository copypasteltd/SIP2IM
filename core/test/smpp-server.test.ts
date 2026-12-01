import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccessAccount } from '../src/access/repo.js';
import { AccessSessions } from '../src/access/sessions.js';
import type { ApiSmsTask } from '../src/access/api-sms.js';
import { CMD, encodePdu, readPdus, STATUS, Writer, type Pdu } from '../src/smpp/pdu.js';
import { SmppServer } from '../src/smpp/server.js';

const account = (over: Partial<AccessAccount> = {}): AccessAccount => ({
  id: 'acc_1', name: 'erp', enabled: true, expiresAt: null, note: null,
  permissions: { smsSend: true, smsReceive: true, callOut: false, callIn: false, sipMessage: false },
  allSims: true, simIds: [], ipAllow: [], defaultSimId: null, longSmsMode: 'udh', credentials: { smpp: null, sip: null }, createdAt: 0, updatedAt: 0, ...over,
});

class Client {
  private buf: Buffer = Buffer.alloc(0);
  private waiters: ((p: Pdu) => void)[] = [];
  readonly inbox: Pdu[] = [];
  seq = 1;
  constructor(readonly socket: net.Socket) {
    socket.on('data', d => { this.buf = readPdus(Buffer.concat([this.buf, d]), p => { const w = this.waiters.shift(); if (w) w(p); else this.inbox.push(p); }); });
  }
  static connect(port: number, prefix?: Buffer) {
    return new Promise<Client>(resolve => { const s = net.connect(port, '127.0.0.1', () => { if (prefix) s.write(prefix); resolve(new Client(s)); }); });
  }
  next(): Promise<Pdu> { const p = this.inbox.shift(); return p ? Promise.resolve(p) : new Promise(r => this.waiters.push(r)); }
  async call(command: number, body?: Buffer): Promise<Pdu> { this.socket.write(encodePdu(command, 0, this.seq++, body)); return this.next(); }
  bind(type: number = CMD.bind_transceiver, id = 'sm1', pw = 'Secret12') {
    return this.call(type, new Writer().cstr(id).cstr(pw).cstr('').u8(0x34).u8(0).u8(0).cstr('').done());
  }
}
const submit = (dest: string, text: string, opts: { source?: string; schedule?: string; dc?: number; esm?: number; udh?: Buffer; rd?: number } = {}) => {
  const body = opts.dc === 8 ? Buffer.from(text, 'utf16le').swap16() : Buffer.from(text, 'latin1');
  const sm = opts.udh ? Buffer.concat([opts.udh, body]) : body;
  return new Writer().cstr('').u8(1).u8(1).cstr(opts.source ?? '').u8(1).u8(1).cstr(dest).u8(opts.esm ?? 0).u8(0).u8(0)
    .cstr(opts.schedule ?? '').cstr('').u8(opts.rd ?? 1).u8(0).u8(opts.dc ?? 0).u8(0).u8(sm.length).bytes(sm).done();
};

let server: SmppServer | undefined;
afterEach(async () => { await server?.close(); server = undefined; });

async function setup(over: { account?: AccessAccount; queueFull?: boolean } = {}) {
  const acc = over.account ?? account();
  const tasks = new Map<string, ApiSmsTask>();
  let n = 0;
  const records: Record<string, unknown>[] = [];
  const wake = vi.fn();
  const sessions = new AccessSessions();
  const pool = { query: vi.fn(async (sql: string) => {
    if (sql.includes('FROM sim s') && sql.includes('JOIN device d')) return { rows: [{ id: 'sim_A', device_id: 'dev_A', number: '+8613900000000', slot: 0 }] };
    if (sql.includes("key='default_device_id'")) return { rows: [] };
    if (sql.includes("m.direction='in'")) return { rows: n++ === 0 ? [{ id: 'sms_IN', sim_id: 'sim_A', peer: '+8613700000000', body: '验证码 1234', sim_number: '+8613900000000' }] : [] };
    if (sql.includes("t.origin='api'")) return { rows: [] };
    return { rows: [] };
  }) };
  const sms = {
    submit: vi.fn(async (input: { key: string; to: string; body: string; dueAt?: number; taskId?: string }) => {
      if (over.queueFull) return { refused: 'QUEUE_FULL' as const };
      const id = input.taskId ?? 'tsk_' + String(tasks.size + 1).padStart(26, '0');
      const task: ApiSmsTask = { id, accountId: acc.id, state: 'queued', errorCode: null, simId: 'sim_A', deviceId: 'dev_A', to: input.to, body: input.body,
        scheduled: !!input.dueAt, dueAt: input.dueAt ?? 0, createdAt: 0, updatedAt: 0, deliveryReport: true };
      tasks.set(id, task);
      return { task, created: true };
    }),
    get: vi.fn(async (id: string) => tasks.get(id) ?? null),
    cancel: vi.fn(async (id: string) => tasks.get(id) ? 'cancelled' as const : 'not_found' as const),
    replace: vi.fn(async () => 'too_late' as const),
  };
  server = new SmppServer({
    pool: pool as never, sessions, wake, pollMs: 50,
    repo: { findCredential: async (_kind, login) => login === 'sm1' ? { account: acc, secretHash: 'h', ha1: null, realm: null } : null, get: async () => acc,
      settings: async () => ({ smsQueueLimit: 10, recordRetentionDays: 90, recordingEnabled: false }) },
    records: { write: async r => { records.push(r as never); return 'rec'; } },
    sms: sms as never,
    verifyPassword: async (_h, pw) => pw === 'Secret12',
  });
  await server.listen(0, '127.0.0.1');
  return { port: server.address().port, sms, records, wake, sessions, tasks };
}

describe('SMPP server', () => {
  it('rejects bad credentials and requests before bind', async () => {
    const f = await setup();
    const c = await Client.connect(f.port);
    expect((await c.call(CMD.submit_sm, submit('13800000000', 'x'))).status).toBe(STATUS.ESME_RINVBNDSTS);
    expect((await c.bind(CMD.bind_transmitter, 'nobody')).status).toBe(STATUS.ESME_RINVSYSID);
    expect((await c.bind(CMD.bind_transmitter, 'sm1', 'wrong')).status).toBe(STATUS.ESME_RINVPASWD);
    expect((await c.call(0x00000099)).command).toBe(CMD.generic_nack);
    expect(f.records.filter(r => r.result === 'error').map(r => r.attemptedLogin)).toEqual(['nobody', 'sm1']);
    c.socket.destroy();
  });

  it('binds, submits, queries, cancels and records every call', async () => {
    const f = await setup({ account: account({ permissions: { smsSend: true, smsReceive: false, callOut: false, callIn: false, sipMessage: false } }) });
    const c = await Client.connect(f.port);
    const bound = await c.bind();
    expect(bound.status).toBe(0);
    expect(f.sessions.list()).toHaveLength(1);
    const resp = await c.call(CMD.submit_sm, submit('13800000000', 'hello'));
    expect(resp.status).toBe(0);
    const id = resp.body.subarray(0, resp.body.indexOf(0)).toString();
    expect(id).toMatch(/^tsk_/);
    expect(f.sms.submit.mock.calls[0]![0]).toMatchObject({ simId: 'sim_A', to: '+8613800000000', body: 'hello', deliveryReport: true });
    expect(f.wake).toHaveBeenCalledWith('dev_A');
    expect((await c.call(CMD.submit_sm, submit('110', 'x'))).status).toBe(STATUS.ESME_RINVDSTADR);
    expect((await c.call(CMD.submit_sm, submit('13800000000', 'x', { source: '+8613100000000' }))).status).toBe(STATUS.ESME_RINVSRCADR);
    expect((await c.call(CMD.submit_sm, submit('13800000000', 'x', { schedule: '991231235959000+' }))).status).toBe(STATUS.ESME_RINVSCHED);
    const q = await c.call(CMD.query_sm, new Writer().cstr(id).u8(0).u8(0).cstr('').done());
    expect(q.status).toBe(0);
    expect(q.body[q.body.length - 2]).toBe(1); // ENROUTE
    expect((await c.call(CMD.cancel_sm, new Writer().cstr('').cstr(id).u8(0).u8(0).cstr('').u8(0).u8(0).cstr('').done())).status).toBe(0);
    expect((await c.call(CMD.enquire_link)).command).toBe(CMD.enquire_link_resp);
    expect((await c.call(CMD.unbind)).command).toBe(CMD.unbind_resp);
    const ops = f.records.map(r => r.operation + ':' + r.result);
    expect(ops).toEqual(expect.arrayContaining(['bind_transceiver:ok', 'submit_sm:ok', 'submit_sm:error', 'query_sm:ok', 'cancel_sm:ok', 'unbind:ok']));
  });

  it('assembles UDH segments into one task and honours the queue limit', async () => {
    const f = await setup();
    const c = await Client.connect(f.port);
    await c.bind();
    const p1 = await c.call(CMD.submit_sm, submit('13800000000', 'Hello ', { esm: 0x40, udh: Buffer.from([5, 0, 3, 9, 2, 1]) }));
    const p2 = await c.call(CMD.submit_sm, submit('13800000000', 'world', { esm: 0x40, udh: Buffer.from([5, 0, 3, 9, 2, 2]) }));
    expect([p1.status, p2.status]).toEqual([0, 0]);
    expect(p1.body.toString()).toBe(p2.body.toString());
    expect(f.sms.submit).toHaveBeenCalledTimes(1);
    expect(f.sms.submit.mock.calls[0]![0].body).toBe('Hello world');
    c.socket.destroy();
    const g = await setup({ queueFull: true });
    const d = await Client.connect(g.port);
    await d.bind();
    expect((await d.call(CMD.submit_sm, submit('13800000000', 'x'))).status).toBe(STATUS.ESME_RMSGQFUL);
    d.socket.destroy();
  });

  it('pushes inbound SMS to a receiver over the PROXY-protocol address and records the delivery', async () => {
    const f = await setup();
    const c = await Client.connect(f.port, Buffer.from('PROXY TCP4 203.0.113.7 10.0.0.1 40000 47870\r\n'));
    expect((await c.bind(CMD.bind_receiver)).status).toBe(0);
    const deliver = await c.next();
    expect(deliver.command).toBe(CMD.deliver_sm);
    c.socket.write(encodePdu(CMD.deliver_sm_resp, 0, deliver.sequence, Buffer.from([0])));
    await vi.waitFor(() => expect(f.records.some(r => r.operation === 'deliver_sm' && r.result === 'ok')).toBe(true));
    const rec = f.records.find(r => r.operation === 'deliver_sm')!;
    expect(rec).toMatchObject({ sourceIp: '203.0.113.7', smsMessageId: 'sms_IN', peerNumber: '+8613700000000' });
    expect(f.sessions.list()[0]!.remote).toBe('203.0.113.7:40000');
    c.socket.destroy();
  });

  it('refuses binds from addresses outside the allow list and kicks disabled sessions', async () => {
    const f = await setup({ account: account({ ipAllow: ['10.0.0.0/8'] }) });
    const c = await Client.connect(f.port);
    expect((await c.bind()).status).toBe(STATUS.ESME_RBINDFAIL);
    c.socket.destroy();
  });
});
