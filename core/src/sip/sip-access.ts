import type { MediaFrame } from '@voipgw/protocol';
import type pg from 'pg';
import { ulid } from 'ulid';
import type { ApiSmsRepository } from '../access/api-sms.js';
import { normalizeDestination, selectSim } from '../access/numbers.js';
import type { ApiCallRecordInput, ApiCallRecords } from '../access/records.js';
import { accountUsable, type AccessAccount, type AccessRepository } from '../access/repo.js';
import type { AccessSessions } from '../access/sessions.js';
import type { BridgePlatform, CallBridge, VoiceTransport } from '../calls/call-bridge.js';
import { AmiClient, amiAddress, type AmiEvent } from './ami.js';
import { AriClient, type AriEvent } from './ari.js';
import { EXTERNAL_MEDIA_FORMAT, ExternalMedia } from './external-media.js';
import { renderPjsipAccounts, writePjsipAccounts } from './pjsip-config.js';

export interface SipAccessDeps {
  pool: Pick<pg.Pool, 'query'>;
  repo: Pick<AccessRepository, 'findCredential' | 'get' | 'sipCredentials' | 'settings'>;
  sessions: AccessSessions;
  records: Pick<ApiCallRecords, 'write'>;
  sms: Pick<ApiSmsRepository, 'submit'>;
  bridge(): CallBridge | undefined;
  wake(deviceId: string): void;
  ari: { port: number; user: string; password: string };
  ami: { port: number; user: string; password: string };
  mediaPort: number;
  /** Generated pjsip accounts file included by pjsip.conf. */
  accountsFile: string;
  realm: string;
}

interface SipCall {
  id: string; direction: 'in' | 'out'; login: string; accountId: string; sipChannel: string; mediaChannelId: string; bridgeId: string;
  audio: number; bridgeChannel: number; peer: string | null; connected: boolean; startedAt: number; answeredAt: number | null; cellCallId?: string;
}
const APP = 'sip2im';
// ARI hangup reasons; chan_pjsip maps them to SIP responses (rejected 403, number_incomplete 484, busy 486,
// no_answer 480, congestion 503). Other causes end with the default response.
const REASON: Record<string, string> = { busy: 'busy', rejected: 'rejected', no_answer: 'no_answer', timeout: 'no_answer', number_incomplete: 'number_incomplete',
  congestion: 'congestion', unreachable: 'congestion', network_error: 'congestion', forbidden: 'rejected' };
const CAUSE: Record<number, string> = { 16: 'normal', 17: 'busy', 18: 'no_answer', 19: 'no_answer', 21: 'rejected', 31: 'normal', 34: 'congestion' };
const loginOf = (channelName: string) => /^PJSIP\/(.+)-[0-9a-f]+$/.exec(channelName)?.[1] ?? null;
const userOf = (uri: string) => /^(?:"[^"]*"\s*)?<?(?:sips?|pjsip):([^@;>]+)/i.exec(uri.trim())?.[1] ?? uri;

/** SIP access through Asterisk (docs/20261201 §7): a VoiceTransport for CallBridge plus SIP calls, MESSAGE and registrations. */
export class SipAccess implements VoiceTransport {
  private readonly ari: AriClient;
  private readonly ami: AmiClient;
  private readonly media: ExternalMedia;
  private readonly calls = new Map<string, SipCall>();
  private readonly finishedStats: Record<string, unknown>[] = [];
  private readonly echo = new Set<number>();
  private readonly contacts = new Map<string, Map<string, string>>();
  private syncing: Promise<void> = Promise.resolve();
  private poll: ReturnType<typeof setInterval> | undefined;
  private polling = false;
  constructor(private readonly deps: SipAccessDeps) {
    this.ari = new AriClient({ ...deps.ari, app: APP, onEvent: e => void this.onAri(e).catch(() => {}), onConnected: up => { if (up) void this.sync(); } });
    // After every (re)login, read the current registrations: Core may have restarted while clients stayed registered.
    this.ami = new AmiClient({ ...deps.ami, onEvent: e => this.onAmi(e), onReady: () => this.amiContacts() });
    this.media = new ExternalMedia((channel, frame) => this.onMediaAudio(channel, frame));
  }

  async start(): Promise<void> {
    await this.media.listen(this.deps.mediaPort);
    await this.sync().catch(() => {});
    this.ari.start();
    this.ami.start();
    this.poll = setInterval(() => void this.pushMessages(), 2000);
    this.poll.unref?.();
  }
  stop(): void {
    if (this.poll) clearInterval(this.poll);
    this.ari.stop(); this.ami.stop(); this.media.close();
  }

  /** Regenerates the Asterisk endpoints from the access accounts and reloads res_pjsip when changed. */
  sync(): Promise<void> {
    this.syncing = this.syncing.then(async () => {
      const creds = (await this.deps.repo.sipCredentials()).filter(c => c.usable);
      const changed = await writePjsipAccounts(this.deps.accountsFile, renderPjsipAccounts(creds));
      if (changed && this.ari.connected) await this.ari.request('PUT', '/asterisk/modules/res_pjsip.so').catch(() => {});
      const allowed = new Set(creds.map(c => c.login));
      for (const login of [...this.contacts.keys()]) if (!allowed.has(login)) this.dropContacts(login);
    }).catch(() => {});
    return this.syncing;
  }

  private record(input: Omit<ApiCallRecordInput, 'protocol'>) { void this.deps.records.write({ protocol: 'sip', ...input }); }

  // ---- VoiceTransport (CallBridge → SIP) ----
  ready(): boolean { return this.ari.connected; }
  available(login: string): boolean { return (this.contacts.get(login)?.size ?? 0) > 0; }

  async call(type: 'call.dial' | 'call.hangup', payload: unknown): Promise<{ ok: boolean; error: string | null }> {
    const p = payload as { callId: string; userId?: string; audioChannel?: number; from?: string | null; cause?: string };
    if (type === 'call.hangup') {
      const c = this.calls.get(p.callId);
      if (c) await this.hangup(c, REASON[p.cause ?? ''] ?? 'normal');
      return { ok: true, error: null };
    }
    const login = p.userId ?? '';
    const found = await this.deps.repo.findCredential('sip', login);
    if (!found || !accountUsable(found.account)) return { ok: false, error: 'unreachable' };
    const audio = this.media.allocate();
    const c: SipCall = { id: p.callId, direction: 'in', login, accountId: found.account.id, sipChannel: 'sip_' + p.callId.slice(4), mediaChannelId: 'em_' + p.callId.slice(4),
      bridgeId: 'br_' + p.callId.slice(4), audio, bridgeChannel: p.audioChannel ?? 0, peer: p.from ?? null, connected: false, startedAt: Date.now(), answeredAt: null };
    this.calls.set(c.id, c);
    try {
      await this.prepareMedia(c);
      await this.ari.request('POST', '/channels', { endpoint: 'PJSIP/' + login, app: APP, appArgs: 'dialed,' + c.id, callerId: c.peer ?? 'Unknown',
        timeout: 30, channelId: c.sipChannel });
      this.record({ accountId: found.account.id, accountName: found.account.name, operation: 'INVITE', direction: 'out', peerNumber: c.peer, result: 'ok', detail: 'cellular call to SIP ' + login });
      return { ok: true, error: null };
    } catch {
      this.record({ accountId: found.account.id, accountName: found.account.name, operation: 'INVITE', direction: 'out', peerNumber: c.peer, result: 'error', resultCode: 'ORIGINATE_FAILED' });
      await this.cleanup(c);
      return { ok: false, error: 'unreachable' };
    }
  }

  sendAudio(channel: number, frame: MediaFrame): void {
    for (const c of this.calls.values()) if (c.bridgeChannel === channel) { this.media.send(c.audio, frame); return; }
  }

  /** CallBridge: the cellular callee answered an outbound SIP call. */
  async answer(platformCallId: string): Promise<void> {
    const c = this.calls.get(platformCallId);
    if (!c || c.connected) return;
    c.connected = true; c.answeredAt = Date.now();
    await this.ari.request('POST', '/channels/' + encodeURIComponent(c.sipChannel) + '/answer').catch(() => {});
  }

  private onMediaAudio(audio: number, frame: MediaFrame): void {
    if (this.echo.has(audio)) { this.media.send(audio, frame); return; }
    for (const c of this.calls.values()) {
      if (c.audio === audio) { if (c.connected || c.direction === 'out') this.deps.bridge()?.onPlatformAudio('sip', c.bridgeChannel, frame); return; }
    }
  }

  private async prepareMedia(c: SipCall): Promise<void> {
    await this.ari.request('POST', '/bridges', { type: 'mixing', bridgeId: c.bridgeId, name: c.id });
    await this.ari.request('POST', '/channels/externalMedia', { app: APP, external_host: '127.0.0.1:' + this.media.port, format: EXTERNAL_MEDIA_FORMAT,
      encapsulation: 'rtp', transport: 'udp', connection_type: 'client', direction: 'both', channelId: c.mediaChannelId });
    const v = async (name: string) => (await this.ari.request<{ value: string }>('GET', '/channels/' + encodeURIComponent(c.mediaChannelId) + '/variable', { variable: name })).value;
    this.media.attach(c.audio, await v('UNICASTRTP_LOCAL_ADDRESS'), Number(await v('UNICASTRTP_LOCAL_PORT')));
    await this.ari.request('POST', '/bridges/' + encodeURIComponent(c.bridgeId) + '/addChannel', { channel: c.mediaChannelId });
  }

  private async hangup(c: SipCall, reason: string): Promise<void> {
    await this.ari.request('DELETE', '/channels/' + encodeURIComponent(c.sipChannel), { reason }).catch(() => {});
    await this.cleanup(c);
  }

  /** In-memory SIP-side media statistics for live and the last 10 finished calls (diagnostics only). */
  async diagnostics(): Promise<Record<string, unknown>[]> {
    const live = await Promise.all([...this.calls.values()].map(c => this.sideStats(c)));
    return [...live, ...this.finishedStats];
  }
  private async sideStats(c: SipCall): Promise<Record<string, unknown>> {
    const rtp = await this.ari.request<Record<string, unknown>>('GET', '/channels/' + encodeURIComponent(c.sipChannel) + '/rtp_statistics').catch(e => ({ error: String(e).slice(0, 120) }));
    const pick = (o: Record<string, unknown>) => Object.fromEntries(['txcount', 'rxcount', 'rxploss', 'txploss', 'rxjitter', 'rtt', 'error'].filter(k => k in o).map(k => [k, o[k]]));
    return { id: c.id, direction: c.direction, login: c.login, connected: c.connected, sipRtp: pick(rtp), externalMedia: this.media.stats(c.audio) };
  }

  private async cleanup(c: SipCall): Promise<void> {
    if (!this.calls.delete(c.id)) return;
    const stats = await this.sideStats(c).catch(() => null);
    if (stats) { this.finishedStats.unshift({ ...stats, endedAt: Date.now() }); this.finishedStats.length = Math.min(this.finishedStats.length, 10); }
    this.media.release(c.audio);
    this.echo.delete(c.audio);
    await this.ari.request('DELETE', '/channels/' + encodeURIComponent(c.mediaChannelId)).catch(() => {});
    await this.ari.request('DELETE', '/bridges/' + encodeURIComponent(c.bridgeId)).catch(() => {});
  }

  // ---- ARI events ----
  private async onAri(e: AriEvent): Promise<void> {
    const channel = e.channel as { id: string; name: string; caller?: { number?: string } } | undefined;
    if (e.type === 'StasisStart' && channel) {
      const args = (e.args as string[] | undefined) ?? [];
      if (args[0] === 'dialed') return this.onDialedAnswer(args[1] ?? '');
      if (args[0] === 'out') return this.onSipCall(channel, args[1] ?? '');
      if (args[0] === 'echo') return this.onEcho(channel);
      return;
    }
    if ((e.type === 'StasisEnd' || e.type === 'ChannelDestroyed') && channel) {
      const c = [...this.calls.values()].find(x => x.sipChannel === channel.id);
      if (!c) return;
      if (this.echo.has(c.audio)) { await this.cleanup(c); return; }
      const cause = CAUSE[Number(e.cause)] ?? 'remote_hangup';
      const bridge = this.deps.bridge();
      if (c.direction === 'in' && !c.connected) {
        bridge?.onPlatformState('sip', { callId: c.id, state: 'failed', cause } as never);
        this.record({ accountId: c.accountId, operation: 'INVITE', direction: 'out', peerNumber: c.peer, result: 'error', resultCode: cause, detail: 'SIP side did not answer' });
      } else bridge?.hangupPlatform('sip', c.id, 'remote_hangup');
      await this.cleanup(c);
      return;
    }
    if (e.type === 'ChannelDtmfReceived' && channel) {
      const c = [...this.calls.values()].find(x => x.sipChannel === channel.id);
      if (c && typeof e.digit === 'string') await this.deps.bridge()?.dtmf('sip', c.id, e.digit);
      return;
    }
    if (e.type === 'TextMessageReceived') return this.onMessage(e);
  }

  private async onDialedAnswer(id: string): Promise<void> {
    const c = this.calls.get(id);
    if (!c) return;
    await this.ari.request('POST', '/bridges/' + encodeURIComponent(c.bridgeId) + '/addChannel', { channel: c.sipChannel }).catch(() => {});
    c.connected = true; c.answeredAt = Date.now();
    this.deps.bridge()?.onPlatformState('sip', { callId: c.id, state: 'connected', cause: null } as never);
  }

  /** A registered SIP client dials out through the gateway (docs/20261201 §7.3). */
  private async onSipCall(channel: { id: string; name: string }, exten: string): Promise<void> {
    const login = loginOf(channel.name);
    const refuse = async (reason: string, code: string, account?: AccessAccount, peer?: string | null) => {
      await this.ari.request('DELETE', '/channels/' + encodeURIComponent(channel.id), { reason }).catch(() => {});
      this.record({ accountId: account?.id ?? null, accountName: account?.name ?? null, attemptedLogin: account ? null : login, operation: 'INVITE', direction: 'in',
        peerNumber: peer ?? exten.slice(0, 32), result: 'error', resultCode: code });
    };
    const found = login ? await this.deps.repo.findCredential('sip', login) : null;
    const account = found?.account;
    if (!account || !accountUsable(account) || !account.permissions.callOut) return refuse('rejected', 'FORBIDDEN', account);
    const hint = /^([12])\*(.+)$/.exec(exten);
    const dest = normalizeDestination(hint ? hint[2]! : exten);
    if (!dest || dest.kind !== 'e164' && dest.number.length < 3) return refuse('number_incomplete', 'INVALID_NUMBER', account);
    const sim = await selectSim(this.deps.pool, account, null, hint ? Number(hint[1]) - 1 : undefined);
    if (sim === 'NO_SIM' || sim === 'SOURCE_NOT_ALLOWED') return refuse('congestion', 'NO_SIM', account, dest.number);
    const sub = await this.deps.pool.query<{ sub_id: number | null }>('SELECT sub_id FROM sim WHERE id=$1', [sim.simId]);
    const bridge = this.deps.bridge();
    if (!bridge) return refuse('congestion', 'UNAVAILABLE', account, dest.number);
    if (bridge.busy(sim.deviceId)) return refuse('busy', 'DEVICE_BUSY', account, dest.number);
    const audio = this.media.allocate();
    const c: SipCall = { id: channel.id, direction: 'out', login: login!, accountId: account.id, sipChannel: channel.id, mediaChannelId: 'em_' + ulid(), bridgeId: 'br_' + ulid(),
      audio, bridgeChannel: 1000 + audio, peer: dest.number, connected: false, startedAt: Date.now(), answeredAt: null };
    this.calls.set(c.id, c);
    try {
      await this.prepareMedia(c);
      await this.ari.request('POST', '/bridges/' + encodeURIComponent(c.bridgeId) + '/addChannel', { channel: c.sipChannel });
    } catch { await this.cleanup(c); return refuse('congestion', 'MEDIA_FAILED', account, dest.number); }
    const result = await bridge.sipOutbound({ platformCallId: c.id, channel: c.bridgeChannel, userId: c.login, accountId: account.id, to: dest.number,
      target: { deviceId: sim.deviceId, simId: sim.simId, slot: sim.slot, subId: sub.rows[0]?.sub_id ?? null } });
    if ('refused' in result) { await this.cleanup(c); return refuse(result.refused === 'DEVICE_BUSY' ? 'busy' : 'congestion', result.refused, account, dest.number); }
    c.cellCallId = result.callId;
    this.record({ accountId: account.id, accountName: account.name, operation: 'INVITE', direction: 'in', peerNumber: dest.number, simId: sim.simId, result: 'ok', detail: 'dialing' });
  }

  /** Diagnostic *44: SIP audio goes through external media to the Core and straight back (no cellular call). */
  private async onEcho(channel: { id: string; name: string }): Promise<void> {
    const login = loginOf(channel.name) ?? '';
    const found = await this.deps.repo.findCredential('sip', login);
    if (!found || !accountUsable(found.account)) { await this.ari.request('DELETE', '/channels/' + encodeURIComponent(channel.id)).catch(() => {}); return; }
    const audio = this.media.allocate();
    const c: SipCall = { id: channel.id, direction: 'out', login, accountId: found.account.id, sipChannel: channel.id, mediaChannelId: 'em_' + ulid(), bridgeId: 'br_' + ulid(),
      audio, bridgeChannel: -1 - audio, peer: '*44', connected: true, startedAt: Date.now(), answeredAt: Date.now() };
    this.calls.set(c.id, c);
    this.echo.add(audio);
    try {
      await this.prepareMedia(c);
      await this.ari.request('POST', '/bridges/' + encodeURIComponent(c.bridgeId) + '/addChannel', { channel: c.sipChannel });
      this.record({ accountId: found.account.id, accountName: found.account.name, operation: 'INVITE', direction: 'in', peerNumber: '*44', result: 'ok', detail: 'media echo test' });
    } catch { this.echo.delete(audio); await this.cleanup(c); await this.ari.request('DELETE', '/channels/' + encodeURIComponent(channel.id)).catch(() => {}); }
  }

  /** CallBridge ended a call; records the hang-up with its duration. */
  async ended(call: { platform: BridgePlatform; platformCallId: string; callId: string; cause: string; answeredAt: number | null; endedAt: number }): Promise<void> {
    if (call.platform !== 'sip') return;
    const session = await this.deps.pool.query<{ session_id: string; api_account_id: string | null; peer: string | null; sim_id: string | null }>(
      `SELECT l.session_id,s.api_account_id,s.peer,s.sim_id FROM call_leg l JOIN call_session s ON s.id=l.session_id
        WHERE l.type='cellular' AND l.ref_id=$1 ORDER BY l.created_at DESC LIMIT 1`, [call.callId]).catch(() => ({ rows: [] }));
    const row = session.rows[0];
    this.record({ accountId: row?.api_account_id ?? null, operation: 'BYE', direction: 'in', peerNumber: row?.peer ?? null, simId: row?.sim_id ?? null,
      result: 'ok', resultCode: call.cause, callSessionId: row?.session_id ?? null, durationMs: call.answeredAt ? call.endedAt - call.answeredAt : 0 });
  }

  // ---- SIP MESSAGE (docs/20261201 §7.6) ----
  private async onMessage(e: AriEvent): Promise<void> {
    const m = e.message as { from?: string; to?: string; body?: string } | undefined;
    const login = (e.endpoint as { resource?: string } | undefined)?.resource ?? userOf(m?.from ?? '');
    const found = await this.deps.repo.findCredential('sip', login);
    const account = found?.account;
    const to = userOf(m?.to ?? '');
    const fail = (code: string) => this.record({ accountId: account?.id ?? null, accountName: account?.name ?? null, attemptedLogin: account ? null : login,
      operation: 'MESSAGE', direction: 'in', peerNumber: to.slice(0, 32), result: 'error', resultCode: code });
    if (!account || !accountUsable(account) || !account.permissions.sipMessage || !account.permissions.smsSend) return fail('FORBIDDEN');
    const body = m?.body ?? '';
    const dest = normalizeDestination(to);
    if (!dest || !body) return fail(dest ? 'EMPTY' : 'INVALID_NUMBER');
    const sim = await selectSim(this.deps.pool, account, null);
    if (typeof sim === 'string') return fail('NO_SIM');
    const { smsQueueLimit } = await this.deps.repo.settings();
    const result = await this.deps.sms.submit({ accountId: account.id, key: 'sipmsg:' + ulid(), simId: sim.simId, to: dest.number, body, deliveryReport: false, queueLimit: smsQueueLimit });
    if ('refused' in result) return fail(result.refused);
    if (!result.task.scheduled) this.deps.wake(result.task.deviceId);
    this.record({ accountId: account.id, accountName: account.name, operation: 'MESSAGE', direction: 'in', peerNumber: dest.number, simId: sim.simId, result: 'ok', smsTaskId: result.task.id });
  }

  /** Forwards newly received SMS to registered SIP accounts allowed to receive them (no offline storage). */
  private async pushMessages(): Promise<void> {
    if (this.polling || !this.ari.connected) return;
    this.polling = true;
    try {
      const creds = await this.deps.repo.sipCredentials();
      for (const cred of creds) {
        if (!cred.usable || !this.available(cred.login)) continue;
        const account = await this.deps.repo.get(cred.accountId);
        if (!account || !account.permissions.sipMessage || !account.permissions.smsReceive) continue;
        const rows = await this.deps.pool.query<{ id: string; peer: string; body: string; sim_id: string | null }>(
          `SELECT m.id,m.peer,m.body,m.sim_id FROM sms_message m
            WHERE m.direction='in' AND m.created_at>greatest(now()-interval '2 minutes',to_timestamp($2/1000.0)) AND ($3::boolean OR m.sim_id=ANY($4::text[]))
              AND NOT EXISTS (SELECT 1 FROM api_call_record r WHERE r.account_id=$1 AND r.sms_message_id=m.id AND r.protocol='sip' AND r.operation='MESSAGE')
            ORDER BY m.created_at LIMIT 10`, [account.id, account.createdAt, account.allSims, account.simIds]);
        for (const m of rows.rows) {
          const ok = await this.ari.request('PUT', '/endpoints/sendMessage', { to: 'pjsip:' + cred.login, from: '<sip:' + m.peer + '@' + this.deps.realm + '>', body: m.body })
            .then(() => true, () => false);
          this.record({ accountId: account.id, accountName: account.name, operation: 'MESSAGE', direction: 'out', peerNumber: m.peer, simId: m.sim_id, smsMessageId: m.id,
            result: ok ? 'ok' : 'error', resultCode: ok ? null : 'SEND_FAILED' });
        }
      }
    } catch { /* next poll */ }
    finally { this.polling = false; }
  }

  // ---- AMI: registrations and authentication failures ----
  private onAmi(e: AmiEvent): void {
    if (e.Event === 'FullyBooted') return void this.amiContacts();
    if (e.Event === 'ContactStatus' || e.Event === 'ContactList') {
      const login = e.EndpointName ?? e.Endpoint ?? (e.AOR ?? e.Aor ?? '').split(';')[0]!;
      const uri = e.URI ?? e.Uri ?? '';
      const status = e.ContactStatus ?? e.Status ?? '';
      if (!login || !uri) return;
      if (status === 'Removed') return this.removeContact(login, uri);
      if (!this.contacts.get(login)?.has(uri)) void this.addContact(login, uri, e.Event === 'ContactStatus');
      return;
    }
    if (e.Event === 'InvalidAccountID' || e.Event === 'ChallengeResponseFailed' || e.Event === 'InvalidPassword' || e.Event === 'FailedACL') {
      const addr = amiAddress(e.RemoteAddress);
      this.record({ attemptedLogin: (e.AccountID ?? '').slice(0, 64) || null, operation: 'auth_failure', direction: 'in', sourceIp: addr.ip, sourcePort: addr.port,
        result: 'error', resultCode: e.Event, detail: e.Service ?? null });
    }
  }

  private amiContacts(): void { this.ami.send({ Action: 'PJSIPShowContacts' }); }

  private async addContact(login: string, uri: string, announce: boolean): Promise<void> {
    const found = await this.deps.repo.findCredential('sip', login);
    if (!found) return;
    const set = this.contacts.get(login) ?? new Map<string, string>();
    if (set.has(uri)) return;
    const id = this.deps.sessions.open({ accountId: found.account.id, protocol: 'sip', remote: /@([^;>]+)/.exec(uri)?.[1] ?? null, detail: uri.slice(0, 120),
      close: () => { this.removeContact(login, uri, false); void this.sync(); } });
    set.set(uri, id);
    this.contacts.set(login, set);
    if (announce) this.record({ accountId: found.account.id, accountName: found.account.name, operation: 'REGISTER', direction: 'in', result: 'ok', detail: uri.slice(0, 200) });
  }

  private removeContact(login: string, uri: string, announce = true): void {
    const set = this.contacts.get(login);
    const id = set?.get(uri);
    if (!set || !id) return;
    set.delete(uri);
    if (!set.size) this.contacts.delete(login);
    this.deps.sessions.closed(id);
    if (announce) this.record({ operation: 'REGISTER', direction: 'in', attemptedLogin: login, result: 'ok', resultCode: 'REMOVED', detail: uri.slice(0, 200) });
  }

  private dropContacts(login: string): void {
    for (const uri of [...(this.contacts.get(login)?.keys() ?? [])]) this.removeContact(login, uri, false);
  }
}
