import net from 'node:net';
import type pg from 'pg';
import { ulid } from 'ulid';
import { ipAllowed } from '../access/credentials.js';
import { normalizeDestination, selectSim } from '../access/numbers.js';
import type { ApiCallRecordInput, ApiCallRecords } from '../access/records.js';
import { accountUsable, type AccessAccount, type AccessRepository } from '../access/repo.js';
import type { AccessSessions } from '../access/sessions.js';
import type { ApiSmsRepository, ApiSmsTask } from '../access/api-sms.js';
import {
  CMD, CMD_NAME, decodeBind, decodeCancel, decodeDataSm, decodeQuery, decodeReplace, decodeSubmit, decodeSubmitMulti, encodeDeliver,
  encodePdu, PduError, readPdus, STATUS, TLV, Writer, type Address, type Pdu, type SubmitSm,
} from './pdu.js';
import { parseProxy } from './proxy.js';
import { decodeText, encodeGsm7, encodeText, segment, septetLength, splitUdh } from './text.js';
import { parseSmppTime, receiptTime } from './time.js';

export interface SmppServerDeps {
  pool: Pick<pg.Pool, 'query'>;
  repo: Pick<AccessRepository, 'findCredential' | 'get' | 'settings'>;
  sessions: AccessSessions;
  records: Pick<ApiCallRecords, 'write'>;
  sms: Pick<ApiSmsRepository, 'submit' | 'get' | 'cancel' | 'replace'>;
  verifyPassword(hash: string, password: string): Promise<boolean>;
  /** Wakes the SMS dispatcher for a device after a due task was queued. */
  wake(deviceId: string): void;
  clock?: () => number;
  /** Push poll interval (deliver_sm for inbound SMS and receipts). */
  pollMs?: number;
}

const SYSTEM_ID = 'SIP2IM';
const MAX_SCHEDULE_MS = 30 * 24 * 3600 * 1000; // N7
const MAX_SEGMENTS = 10; // D3
const CONCAT_WAIT_MS = 60_000; // D4
const IDLE_MS = 90_000;
const RESP_TIMEOUT_MS = 30_000;
const STATE = { ENROUTE: 1, DELIVERED: 2, EXPIRED: 3, DELETED: 4, UNDELIVERABLE: 5, ACCEPTED: 6, UNKNOWN: 7 } as const;
const hex = (n: number) => '0x' + n.toString(16).padStart(8, '0');

export function messageState(task: Pick<ApiSmsTask, 'state' | 'errorCode'>): number {
  switch (task.state) {
    case 'sent': return STATE.ACCEPTED;
    case 'delivered': return STATE.DELIVERED;
    case 'unknown': return STATE.UNKNOWN;
    case 'failed': return task.errorCode === 'EXPIRED' ? STATE.EXPIRED : task.errorCode === 'CANCELLED' ? STATE.DELETED : STATE.UNDELIVERABLE;
    default: return STATE.ENROUTE;
  }
}
const STAT_TEXT: Record<number, string> = { 1: 'ENROUTE', 2: 'DELIVRD', 3: 'EXPIRED', 4: 'DELETED', 5: 'UNDELIV', 6: 'ACCEPTD', 7: 'UNKNOWN' };
const absTime = (ms: number) => { const d = new Date(ms), p = (n: number) => String(n).padStart(2, '0');
  return p(d.getUTCFullYear() % 100) + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + '000+'; };

/** Text of a v3.4 Appendix B delivery receipt. */
export function receiptText(task: Pick<ApiSmsTask, 'id' | 'state' | 'errorCode' | 'body' | 'createdAt' | 'updatedAt'>): string {
  const state = messageState(task);
  const ok = state === STATE.DELIVERED || state === STATE.ACCEPTED;
  const text = [...task.body].slice(0, 20).join('');
  return 'id:' + task.id + ' sub:001 dlvrd:' + (ok ? '001' : '000') + ' submit date:' + receiptTime(task.createdAt) + ' done date:' + receiptTime(task.updatedAt)
    + ' stat:' + STAT_TEXT[state] + ' err:' + (ok ? '000' : '001') + ' text:' + (encodeGsm7(text) ? text : '');
}

type BindType = 'transmitter' | 'receiver' | 'transceiver';
interface Concat { parts: Map<number, string>; total: number; taskId: string; timer: ReturnType<typeof setTimeout>; first: SubmitSm }

class Session {
  readonly id = 'smpp_' + ulid();
  buffer: Buffer = Buffer.alloc(0);
  proxyChecked = false;
  ip: string | null;
  port: number | null;
  bound: BindType | null = null;
  account: AccessAccount | null = null;
  registry: string | null = null;
  nextSeq = 1;
  idle: ReturnType<typeof setTimeout> | undefined;
  pending = new Map<number, { resolve: (status: number) => void; timer: ReturnType<typeof setTimeout> }>();
  concat = new Map<string, Concat>();
  inflight = new Set<string>();
  queue: Promise<unknown> = Promise.resolve();
  closed = false;
  constructor(readonly socket: net.Socket) { this.ip = socket.remoteAddress ?? null; this.port = socket.remotePort ?? null; }
  get canSend() { return this.bound === 'transmitter' || this.bound === 'transceiver'; }
  get canReceive() { return this.bound === 'receiver' || this.bound === 'transceiver'; }
}

/** SMPP v3.4 message centre (docs/20261201 §6). Plain TCP (D16). */
export class SmppServer {
  private readonly server: net.Server;
  private readonly live = new Set<Session>();
  private poll: ReturnType<typeof setInterval> | undefined;
  private polling = false;
  constructor(private readonly deps: SmppServerDeps) {
    this.server = net.createServer(socket => this.accept(socket));
  }
  private now() { return (this.deps.clock ?? Date.now)(); }

  listen(port: number, host = '0.0.0.0'): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, host, () => {
        this.server.off('error', reject);
        this.poll = setInterval(() => void this.push(), this.deps.pollMs ?? 2000);
        this.poll.unref?.();
        resolve();
      });
    });
  }
  address() { return this.server.address() as net.AddressInfo; }

  async close(): Promise<void> {
    if (this.poll) clearInterval(this.poll);
    for (const s of this.live) this.drop(s);
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }

  private record(s: Session, input: Omit<ApiCallRecordInput, 'protocol' | 'sourceIp' | 'sourcePort' | 'accountId' | 'accountName'> & { accountId?: string | null; accountName?: string | null }): void {
    void this.deps.records.write({ protocol: 'smpp', sourceIp: s.ip, sourcePort: s.port, accountId: s.account?.id ?? null, accountName: s.account?.name ?? null, ...input });
  }

  private accept(socket: net.Socket): void {
    const s = new Session(socket);
    this.live.add(s);
    socket.setNoDelay(true);
    this.touch(s);
    socket.on('data', chunk => {
      s.buffer = s.buffer.length ? Buffer.concat([s.buffer, chunk]) : chunk;
      if (!s.proxyChecked) {
        const p = parseProxy(s.buffer);
        if (p.kind === 'need-more') return;
        if (p.kind === 'invalid') return this.drop(s);
        if (p.kind === 'header') { s.buffer = s.buffer.subarray(p.length); if (p.ip) { s.ip = p.ip; s.port = p.port; } }
        s.proxyChecked = true;
      }
      try {
        s.buffer = readPdus(s.buffer, pdu => { s.queue = s.queue.then(() => this.handle(s, pdu)).catch(() => this.drop(s)); });
      } catch {
        this.send(s, CMD.generic_nack, STATUS.ESME_RINVCMDLEN, 0);
        this.drop(s);
      }
      this.touch(s);
    });
    socket.on('error', () => this.drop(s));
    socket.on('close', () => this.drop(s));
  }

  private touch(s: Session) {
    if (s.idle) clearTimeout(s.idle);
    s.idle = setTimeout(() => this.drop(s), IDLE_MS);
    s.idle.unref?.();
  }

  private drop(s: Session) {
    if (s.closed) return;
    s.closed = true;
    this.live.delete(s);
    if (s.idle) clearTimeout(s.idle);
    for (const c of s.concat.values()) clearTimeout(c.timer);
    for (const p of s.pending.values()) { clearTimeout(p.timer); p.resolve(-1); }
    if (s.registry) this.deps.sessions.closed(s.registry);
    if (s.bound) this.record(s, { operation: 'disconnect', direction: 'in', result: 'ok' });
    s.socket.destroy();
  }

  private send(s: Session, command: number, status: number, sequence: number, body?: Buffer) {
    if (!s.closed) s.socket.write(encodePdu(command, status, sequence, body));
  }

  /** Sends a request to the ESME and resolves with the response status (-1 on timeout or close). */
  private request(s: Session, command: number, body: Buffer): Promise<number> {
    const seq = s.nextSeq; s.nextSeq = s.nextSeq >= 0x7fffffff ? 1 : s.nextSeq + 1;
    return new Promise(resolve => {
      const timer = setTimeout(() => { s.pending.delete(seq); resolve(-1); }, RESP_TIMEOUT_MS);
      timer.unref?.();
      s.pending.set(seq, { resolve, timer });
      this.send(s, command, 0, seq, body);
    });
  }

  private async handle(s: Session, pdu: Pdu): Promise<void> {
    if (pdu.command & 0x80000000) {
      const waiting = s.pending.get(pdu.sequence);
      if (waiting) { s.pending.delete(pdu.sequence); clearTimeout(waiting.timer); waiting.resolve(pdu.status); }
      return;
    }
    const resp = (pdu.command | 0x80000000) >>> 0;
    try {
      switch (pdu.command) {
        case CMD.bind_receiver: return await this.bind(s, pdu, 'receiver');
        case CMD.bind_transmitter: return await this.bind(s, pdu, 'transmitter');
        case CMD.bind_transceiver: return await this.bind(s, pdu, 'transceiver');
        case CMD.enquire_link: return this.send(s, CMD.enquire_link_resp, 0, pdu.sequence);
        case CMD.unbind:
          this.send(s, CMD.unbind_resp, 0, pdu.sequence);
          this.record(s, { operation: 'unbind', direction: 'in', result: 'ok' });
          s.bound = null;
          return void setTimeout(() => this.drop(s), 50);
      }
      if (!CMD_NAME[pdu.command] || pdu.command === CMD.outbind || pdu.command === CMD.alert_notification) {
        return this.send(s, CMD.generic_nack, STATUS.ESME_RINVCMDID, pdu.sequence);
      }
      if (!s.bound || !s.account) return this.send(s, resp, STATUS.ESME_RINVBNDSTS, pdu.sequence);
      switch (pdu.command) {
        case CMD.submit_sm: return await this.submit(s, pdu, decodeSubmit(pdu.body), 'submit_sm');
        case CMD.data_sm: return await this.submit(s, pdu, decodeDataSm(pdu.body), 'data_sm');
        case CMD.submit_multi: return await this.submitMulti(s, pdu);
        case CMD.query_sm: return await this.query(s, pdu);
        case CMD.cancel_sm: return await this.cancel(s, pdu);
        case CMD.replace_sm: return await this.replace(s, pdu);
        default: return this.send(s, CMD.generic_nack, STATUS.ESME_RINVCMDID, pdu.sequence);
      }
    } catch (e) {
      const status = e instanceof PduError ? e.status : STATUS.ESME_RSYSERR;
      this.send(s, resp, status, pdu.sequence);
      if (s.account) this.record(s, { operation: CMD_NAME[pdu.command] ?? 'unknown', direction: 'in', result: 'error', resultCode: hex(status) });
    }
  }

  private async bind(s: Session, pdu: Pdu, type: BindType): Promise<void> {
    const resp = (pdu.command | 0x80000000) >>> 0;
    const fail = (status: number, login: string | null, detail: string, account?: AccessAccount) => {
      this.send(s, resp, status, pdu.sequence, new Writer().cstr(SYSTEM_ID).done());
      void this.deps.records.write({ protocol: 'smpp', operation: 'bind_' + type, direction: 'in', sourceIp: s.ip, sourcePort: s.port,
        accountId: account?.id ?? null, accountName: account?.name ?? null, attemptedLogin: login, result: 'error', resultCode: hex(status), detail });
    };
    if (s.bound) return fail(STATUS.ESME_RALYBND, null, 'already bound', s.account ?? undefined);
    const bind = decodeBind(pdu.body);
    const found = await this.deps.repo.findCredential('smpp', bind.systemId);
    if (!found || !found.secretHash) return fail(STATUS.ESME_RINVSYSID, bind.systemId, 'unknown system_id');
    if (!await this.deps.verifyPassword(found.secretHash, bind.password)) return fail(STATUS.ESME_RINVPASWD, bind.systemId, 'wrong password', found.account);
    const account = found.account;
    if (!accountUsable(account, this.now())) return fail(STATUS.ESME_RBINDFAIL, bind.systemId, 'account disabled or expired', account);
    if (!ipAllowed(s.ip, account.ipAllow)) return fail(STATUS.ESME_RBINDFAIL, bind.systemId, 'source address not allowed', account);
    s.bound = type; s.account = account;
    s.registry = this.deps.sessions.open({ accountId: account.id, protocol: 'smpp', remote: s.ip ? s.ip + ':' + s.port : null,
      detail: type + ' · ' + bind.systemId + (bind.systemType ? ' · ' + bind.systemType : ''), close: () => this.drop(s) });
    this.send(s, resp, 0, pdu.sequence, new Writer().cstr(SYSTEM_ID).tlv(TLV.sc_interface_version, Buffer.from([0x34])).done());
    this.record(s, { operation: 'bind_' + type, direction: 'in', result: 'ok', detail: 'interface_version ' + hex(bind.interfaceVersion).slice(-2) });
  }

  /** Refreshes the account so permission or SIM changes apply to existing binds. */
  private async current(s: Session): Promise<AccessAccount> {
    const account = s.account && await this.deps.repo.get(s.account.id);
    if (!account || !accountUsable(account, this.now())) { setTimeout(() => this.drop(s), 10); throw new PduError(STATUS.ESME_RBINDFAIL, 'Account no longer usable'); }
    s.account = account;
    return account;
  }

  private text(m: SubmitSm): { text: string; concat: { ref: number; total: number; seq: number } | null } {
    const payload = m.tlvs.get(TLV.message_payload);
    if (payload && m.shortMessage.length) throw new PduError(STATUS.ESME_RINVTLVSTREAM, 'Both short_message and message_payload');
    const { data, concat } = splitUdh(m.esmClass, payload ?? m.shortMessage, m.tlvs);
    const text = decodeText(m.dataCoding, data);
    if (!text) throw new PduError(STATUS.ESME_RINVMSGLEN, 'Empty message');
    return { text, concat };
  }

  private checkLength(text: string) {
    const septets = septetLength(text);
    if (septets !== null ? septets > 153 * MAX_SEGMENTS : [...text].length > 67 * MAX_SEGMENTS) throw new PduError(STATUS.ESME_RINVMSGLEN, 'Message too long');
  }

  private schedule(m: SubmitSm): { dueAt?: number; expiresAt: number | null } {
    const now = this.now();
    const due = parseSmppTime(m.schedule, now, STATUS.ESME_RINVSCHED);
    if (due !== null && due - now > MAX_SCHEDULE_MS) throw new PduError(STATUS.ESME_RINVSCHED, 'Schedule too far ahead');
    const expires = parseSmppTime(m.validity, now, STATUS.ESME_RINVEXPIRY);
    if (expires !== null && expires <= Math.max(now, due ?? 0)) throw new PduError(STATUS.ESME_RINVEXPIRY, 'Validity already passed');
    return { ...(due !== null ? { dueAt: due } : {}), expiresAt: expires };
  }

  private async submit(s: Session, pdu: Pdu, m: SubmitSm, operation: 'submit_sm' | 'data_sm'): Promise<void> {
    const resp = (pdu.command | 0x80000000) >>> 0;
    const account = await this.current(s);
    if (!s.canSend || !account.permissions.smsSend) throw new PduError(STATUS.ESME_RINVBNDSTS, 'Sending is not permitted');
    const dest = normalizeDestination(m.dest.addr, m.dest.ton);
    if (!dest) throw new PduError(STATUS.ESME_RINVDSTADR, 'Invalid destination');
    const { text, concat } = this.text(m);
    const timing = this.schedule(m);
    const receipt = (m.registeredDelivery & 0x03) !== 0;
    if (concat && concat.total > 1) {
      if (concat.total > MAX_SEGMENTS || concat.seq < 1 || concat.seq > concat.total) throw new PduError(STATUS.ESME_RINVMSGLEN, 'Invalid segment');
      const key = m.source.addr + '|' + dest.number + '|' + concat.ref + '|' + concat.total;
      let group = s.concat.get(key);
      if (!group) {
        group = { parts: new Map(), total: concat.total, taskId: 'tsk_' + ulid(), first: m,
          timer: setTimeout(() => { s.concat.delete(key); this.record(s, { operation, direction: 'in', peerNumber: dest.number, result: 'error', resultCode: 'CONCAT_TIMEOUT', detail: 'missing segments' }); }, CONCAT_WAIT_MS) };
        group.timer.unref?.();
        s.concat.set(key, group);
      }
      group.parts.set(concat.seq, text);
      if (group.parts.size < group.total) {
        this.send(s, resp, 0, pdu.sequence, new Writer().cstr(group.taskId).done());
        return;
      }
      s.concat.delete(key); clearTimeout(group.timer);
      const whole = [...group.parts.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v).join('');
      return this.create(s, pdu, operation, account, group.first.source.addr, dest.number, whole, timing, receipt, group.taskId);
    }
    return this.create(s, pdu, operation, account, m.source.addr, dest.number, text, timing, receipt);
  }

  private async create(s: Session, pdu: Pdu, operation: string, account: AccessAccount, source: string, to: string, text: string,
    timing: { dueAt?: number; expiresAt: number | null }, receipt: boolean, taskId?: string): Promise<void> {
    const resp = (pdu.command | 0x80000000) >>> 0;
    this.checkLength(text);
    const sim = await selectSim(this.deps.pool, account, source || null);
    if (sim === 'SOURCE_NOT_ALLOWED') throw new PduError(STATUS.ESME_RINVSRCADR, 'Source address not allowed');
    if (sim === 'NO_SIM') throw new PduError(STATUS.ESME_RSUBMITFAIL, 'No SIM available');
    const { smsQueueLimit } = await this.deps.repo.settings();
    const result = await this.deps.sms.submit({ accountId: account.id, key: s.id + ':' + pdu.sequence, simId: sim.simId, to, body: text,
      ...timing, deliveryReport: receipt, queueLimit: smsQueueLimit, ...(taskId ? { taskId } : {}) });
    if ('refused' in result) {
      const status = result.refused === 'QUEUE_FULL' ? STATUS.ESME_RMSGQFUL : STATUS.ESME_RSUBMITFAIL;
      this.send(s, resp, status, pdu.sequence);
      this.record(s, { operation, direction: 'in', peerNumber: to, simId: sim.simId, result: 'error', resultCode: hex(status), detail: result.refused });
      return;
    }
    if (result.created && !result.task.scheduled) this.deps.wake(result.task.deviceId);
    this.send(s, resp, 0, pdu.sequence, new Writer().cstr(result.task.id).done());
    this.record(s, { operation, direction: 'in', peerNumber: to, simId: sim.simId, result: 'ok', smsTaskId: result.task.id,
      detail: (result.task.scheduled ? 'scheduled ' + new Date(result.task.dueAt).toISOString() : 'queued') + (result.created ? '' : ' (repeat)') });
  }

  private async submitMulti(s: Session, pdu: Pdu): Promise<void> {
    const account = await this.current(s);
    if (!s.canSend || !account.permissions.smsSend) throw new PduError(STATUS.ESME_RINVBNDSTS, 'Sending is not permitted');
    const m = decodeSubmitMulti(pdu.body);
    const { text, concat } = this.text({ ...m, dest: m.dests[0]! });
    if (concat && concat.total > 1) throw new PduError(STATUS.ESME_RSUBMITFAIL, 'Concatenated submit_multi is not supported');
    this.checkLength(text);
    const timing = this.schedule({ ...m, dest: m.dests[0]! });
    const sim = await selectSim(this.deps.pool, account, m.source.addr || null);
    if (sim === 'SOURCE_NOT_ALLOWED') throw new PduError(STATUS.ESME_RINVSRCADR, 'Source address not allowed');
    if (sim === 'NO_SIM') throw new PduError(STATUS.ESME_RSUBMITFAIL, 'No SIM available');
    const { smsQueueLimit } = await this.deps.repo.settings();
    let firstId = '';
    const failed: { dest: Address; status: number }[] = [];
    for (const [i, d] of m.dests.entries()) {
      const dest = normalizeDestination(d.addr, d.ton);
      if (!dest) { failed.push({ dest: d, status: STATUS.ESME_RINVDSTADR }); continue; }
      const result = await this.deps.sms.submit({ accountId: account.id, key: s.id + ':' + pdu.sequence + ':' + i, simId: sim.simId, to: dest.number, body: text,
        ...timing, deliveryReport: (m.registeredDelivery & 0x03) !== 0, queueLimit: smsQueueLimit });
      if ('refused' in result) { failed.push({ dest: d, status: result.refused === 'QUEUE_FULL' ? STATUS.ESME_RMSGQFUL : STATUS.ESME_RSUBMITFAIL }); continue; }
      firstId ||= result.task.id;
      if (result.created && !result.task.scheduled) this.deps.wake(result.task.deviceId);
      this.record(s, { operation: 'submit_multi', direction: 'in', peerNumber: dest.number, simId: sim.simId, result: 'ok', smsTaskId: result.task.id });
    }
    for (const f of failed) this.record(s, { operation: 'submit_multi', direction: 'in', peerNumber: f.dest.addr, result: 'error', resultCode: hex(f.status) });
    const w = new Writer().cstr(firstId).u8(failed.length);
    for (const f of failed) { w.address(f.dest); const st = Buffer.alloc(4); st.writeUInt32BE(f.status); w.bytes(st); }
    this.send(s, CMD.submit_multi_resp, 0, pdu.sequence, w.done());
  }

  private async query(s: Session, pdu: Pdu): Promise<void> {
    const account = await this.current(s);
    const q = decodeQuery(pdu.body);
    const task = /^tsk_[0-9A-Z]{26}$/.test(q.messageId) ? await this.deps.sms.get(q.messageId) : null;
    if (!task || task.accountId !== account.id) {
      this.send(s, CMD.query_sm_resp, STATUS.ESME_RINVMSGID, pdu.sequence);
      this.record(s, { operation: 'query_sm', direction: 'in', result: 'error', resultCode: hex(STATUS.ESME_RINVMSGID), detail: q.messageId.slice(0, 64) });
      return;
    }
    const state = messageState(task);
    const final = state !== STATE.ENROUTE ? absTime(task.updatedAt) : '';
    this.send(s, CMD.query_sm_resp, 0, pdu.sequence, new Writer().cstr(task.id).cstr(final).u8(state).u8(state === STATE.UNDELIVERABLE ? 1 : 0).done());
    this.record(s, { operation: 'query_sm', direction: 'in', peerNumber: task.to, result: 'ok', smsTaskId: task.id, detail: STAT_TEXT[state] });
  }

  private async cancel(s: Session, pdu: Pdu): Promise<void> {
    const account = await this.current(s);
    const c = decodeCancel(pdu.body);
    if (!c.messageId) throw new PduError(STATUS.ESME_RCANCELFAIL, 'Bulk cancel is not supported');
    const result = /^tsk_[0-9A-Z]{26}$/.test(c.messageId) ? await this.deps.sms.cancel(c.messageId, account.id) : 'not_found';
    const status = result === 'cancelled' ? 0 : result === 'not_found' ? STATUS.ESME_RINVMSGID : STATUS.ESME_RCANCELFAIL;
    this.send(s, CMD.cancel_sm_resp, status, pdu.sequence);
    this.record(s, { operation: 'cancel_sm', direction: 'in', result: status ? 'error' : 'ok', resultCode: status ? hex(status) : null, smsTaskId: result === 'not_found' ? null : c.messageId });
  }

  private async replace(s: Session, pdu: Pdu): Promise<void> {
    const account = await this.current(s);
    const r = decodeReplace(pdu.body);
    const text = decodeText(0, r.shortMessage);
    if (!text) throw new PduError(STATUS.ESME_RINVMSGLEN, 'Empty message');
    this.checkLength(text);
    const timing = this.schedule({ schedule: r.schedule, validity: '' } as SubmitSm);
    const result = /^tsk_[0-9A-Z]{26}$/.test(r.messageId) ? await this.deps.sms.replace(r.messageId, account.id, text, timing.dueAt ?? (r.schedule === '' ? undefined : this.now())) : 'not_found';
    const status = result === 'replaced' ? 0 : result === 'not_found' ? STATUS.ESME_RINVMSGID : STATUS.ESME_RREPLACEFAIL;
    this.send(s, CMD.replace_sm_resp, status, pdu.sequence);
    this.record(s, { operation: 'replace_sm', direction: 'in', result: status ? 'error' : 'ok', resultCode: status ? hex(status) : null, smsTaskId: result === 'not_found' ? null : r.messageId });
  }

  /** Pushes inbound SMS and delivery receipts to bound receivers (one ledger row per account and item). */
  private async push(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const byAccount = new Map<string, Session>();
      for (const s of this.live) if (s.canReceive && s.account && !byAccount.has(s.account.id)) byAccount.set(s.account.id, s);
      for (const [accountId, s] of byAccount) {
        const account = await this.deps.repo.get(accountId);
        if (!account || !accountUsable(account, this.now())) { this.drop(s); continue; }
        s.account = account;
        if (account.permissions.smsReceive) await this.pushInbound(s, account);
        await this.pushReceipts(s, account);
      }
    } catch { /* retried on the next poll */ }
    finally { this.polling = false; }
  }

  private async pushInbound(s: Session, account: AccessAccount): Promise<void> {
    const rows = await this.deps.pool.query<{ id: string; sim_id: string | null; peer: string; body: string; sim_number: string | null }>(
      `SELECT m.id,m.sim_id,m.peer,m.body,coalesce(n.number,x.reported_number,
          (SELECT coalesce(dn.number,ds.reported_number) FROM sim ds LEFT JOIN sim_number dn ON dn.sim_id=ds.id
            JOIN device dd ON dd.default_sim_id=ds.id AND dd.id=m.device_id)) AS sim_number
         FROM sms_message m LEFT JOIN sim x ON x.id=m.sim_id LEFT JOIN sim_number n ON n.sim_id=m.sim_id
        WHERE m.direction='in' AND m.created_at>greatest(now()-interval '24 hours',to_timestamp($2/1000.0))
          AND ($3::boolean OR m.sim_id=ANY($4::text[]))
          AND NOT EXISTS (SELECT 1 FROM api_call_record r WHERE r.account_id=$1 AND r.sms_message_id=m.id AND r.operation='deliver_sm' AND r.result='ok')
        ORDER BY m.created_at,m.id LIMIT 20`, [account.id, account.createdAt, account.allSims, account.simIds]);
    for (const m of rows.rows) {
      if (s.closed || s.inflight.has(m.id)) continue;
      s.inflight.add(m.id);
      try {
        const source: Address = { ton: m.peer.startsWith('+') ? 1 : 0, npi: 1, addr: m.peer.replace(/^\+/, '') };
        const dest: Address = { ton: m.sim_number?.startsWith('+') ? 1 : 0, npi: 1, addr: (m.sim_number ?? '').replace(/^\+/, '') };
        const enc = encodeText(m.body);
        const pdus = account.longSmsMode === 'payload'
          ? [encodeDeliver({ source, dest, esmClass: 0, dataCoding: enc.dataCoding, shortMessage: Buffer.alloc(0), tlvs: [[TLV.message_payload, enc.bytes]] })]
          : segment(enc, Math.floor(Math.random() * 256)).map(part => encodeDeliver({ source, dest, esmClass: part === enc.bytes ? 0 : 0x40, dataCoding: enc.dataCoding, shortMessage: part }));
        let status = 0;
        for (const body of pdus) { status = await this.request(s, CMD.deliver_sm, body); if (status !== 0) break; }
        this.record(s, { operation: 'deliver_sm', direction: 'out', peerNumber: m.peer, simId: m.sim_id, smsMessageId: m.id,
          result: status === 0 ? 'ok' : 'error', resultCode: status === 0 ? null : status < 0 ? 'NO_RESPONSE' : hex(status), detail: 'inbound sms' + (pdus.length > 1 ? ' ×' + pdus.length : '') });
      } finally { s.inflight.delete(m.id); }
    }
  }

  private async pushReceipts(s: Session, account: AccessAccount): Promise<void> {
    const rows = await this.deps.pool.query<{ id: string }>(
      `SELECT t.id FROM sms_task t WHERE t.origin='api' AND t.origin_ref=$1 AND t.delivery_report AND t.updated_at>now()-interval '24 hours'
          AND (t.state IN ('delivered','failed','unknown') OR (t.state='sent' AND t.updated_at<now()-interval '10 minutes'))
          AND NOT EXISTS (SELECT 1 FROM api_call_record r WHERE r.account_id=$1 AND r.sms_task_id=t.id AND r.operation='deliver_sm' AND r.result='ok')
        ORDER BY t.updated_at,t.id LIMIT 20`, [account.id]);
    for (const { id } of rows.rows) {
      if (s.closed || s.inflight.has(id)) continue;
      const task = await this.deps.sms.get(id);
      if (!task) continue;
      s.inflight.add(id);
      try {
        const simNumber = task.simId ? (await this.deps.pool.query<{ n: string | null }>(
          'SELECT coalesce(n.number,s.reported_number) AS n FROM sim s LEFT JOIN sim_number n ON n.sim_id=s.id WHERE s.id=$1', [task.simId])).rows[0]?.n ?? '' : '';
        const text = receiptText(task);
        const body = encodeDeliver({ source: { ton: task.to.startsWith('+') ? 1 : 0, npi: 1, addr: task.to.replace(/^\+/, '') },
          dest: { ton: simNumber.startsWith('+') ? 1 : 0, npi: 1, addr: simNumber.replace(/^\+/, '') }, esmClass: 0x04, dataCoding: 0,
          shortMessage: Buffer.from(text, 'latin1'),
          tlvs: [[TLV.receipted_message_id, Buffer.from(task.id + '\0', 'latin1')], [TLV.message_state, Buffer.from([messageState(task)])]] });
        const status = await this.request(s, CMD.deliver_sm, body);
        this.record(s, { operation: 'deliver_sm', direction: 'out', peerNumber: task.to, simId: task.simId, smsTaskId: task.id,
          result: status === 0 ? 'ok' : 'error', resultCode: status === 0 ? null : status < 0 ? 'NO_RESPONSE' : hex(status), detail: 'receipt ' + STAT_TEXT[messageState(task)] });
      } finally { s.inflight.delete(id); }
    }
  }
}
