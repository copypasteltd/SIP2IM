import { ulid } from 'ulid';
import type { MediaFrame } from '@voipgw/protocol';
import type { AdapterCallState } from '../channels/adapter-runtime.js';
import { MediaLeg } from '../media/leg.js';
import { MediaRouter } from '../media/router.js';
import type { CurrentCallAttachment } from '../ws-device/commands.js';

type VoicePlatform = 'qq' | 'telegram';
export type BridgePlatform = VoicePlatform | 'sip';
export interface VoiceTransport {
  ready(): boolean;
  /** Optional per-user availability (a SIP account must be registered). */
  available?(userId: string): boolean;
  call(type: 'call.dial' | 'call.hangup', payload: unknown): Promise<{ ok: boolean; error: string | null }>;
  sendAudio(channel: number, frame: MediaFrame): void;
}
export interface CallRecordingHandle { write(cell: Uint8Array, other: Uint8Array): void; close(): void }
export interface CallBridgeDeps {
  voicePlatform(): Promise<VoicePlatform>;
  pairedUserId(platform: VoicePlatform): Promise<string | null>;
  voice(platform: BridgePlatform): VoiceTransport;
  capture(deviceId: string): CurrentCallAttachment | null;
  provisionDeviceLeg(sessionId: string, legId: string, deviceId: string, current: () => boolean): MediaLeg;
  releaseLeg(sessionId: string, legId: string): void;
  /** Optional text reminders to both platforms (05 §5 step 2). Never throws. */
  notify?(text: { kind: 'incoming' | 'missed'; from: string | null }): void;
  /** Outbound target: the default device and its default SIM, when online. */
  outboundTarget?(): Promise<{ deviceId: string; simId: string; slot: number; subId: number | null } | null>;
  /** Per-SIM inbound target (docs/20261201 §7.4); null keeps the voice platform. */
  inboundTarget?(deviceId: string, slot: number | null): Promise<{ userId: string; accountId: string } | null>;
  /** Normalizes a dialed number to E.164; null when invalid. */
  normalize?(raw: string): string | null;
  /** Call records (D08: incoming, outgoing and call records are kept). Never throws. */
  records?: {
    inbound(callId: string, platform: BridgePlatform, apiAccountId?: string | null): Promise<void>;
    outbound(call: { callId: string; deviceId: string; simId: string; to: string; platform: BridgePlatform; apiAccountId?: string | null }): Promise<void>;
    answered(callId: string): Promise<void>;
    ended(callId: string, cause: string): Promise<void>;
  };
  /** Optional call recording (D18); returns null when disabled. */
  recording?(callId: string): Promise<CallRecordingHandle | null>;
  /** Called when a call ends, with the platform call id (for SIP call records). */
  ended?(call: { platform: BridgePlatform; platformCallId: string; callId: string; deviceId: string; cause: string; direction: 'in' | 'out'; answeredAt: number | null; endedAt: number }): void;
  /** The cellular callee answered an outbound call (the SIP leg is answered then). */
  cellAnswered?(platform: BridgePlatform, platformCallId: string): void;
  clock?: () => number;
  ringTimeoutMs?: number;
}
type Phase = 'platform_dialing' | 'answering' | 'bridged' | 'ending';
interface Live {
  direction: 'in' | 'out'; to?: string; slot?: number; subId?: number | null; answered?: boolean; answeredAt?: number;
  deviceId: string; callId: string; generation?: string; from: string | null;
  platform: BridgePlatform; platformCallId: string; channel: number;
  sessionId: string; legId: string; phase: Phase;
  adapterLeg: MediaLeg; deviceLeg?: MediaLeg; router?: MediaRouter; recording?: CallRecordingHandle | null;
  timer?: ReturnType<typeof setTimeout>; ended: boolean; userId?: string | null; startedAt: number;
}

const mediaPath = (session: string, leg: string) => '/ws/media?' + new URLSearchParams({ session, leg });
export interface CallDiagnostics {
  callId: string; platform: BridgePlatform; direction: 'in' | 'out'; phase: string; startedAt: number; endedAt: number | null; cause: string | null;
  device: { format: number | null; rx: number; tx: number; rxPeak: number; txPeak: number } | null;
  other: { format: number | null; rx: number; tx: number; rxPeak: number; txPeak: number };
}
export type SipOutboundRefusal = 'DEVICE_BUSY' | 'DEVICE_OFFLINE';

/**
 * Inbound cellular call → voice platform or SIP account (P06): ring the target first, answer the
 * cellular call only after a real connection, then bridge audio. A refusal or timeout rejects the
 * cellular call; it is never answered by mistake. Results that are not confirmed are left alone (C08).
 * Each device carries at most one call; different devices are independent (D20). QQ and Telegram
 * carry one call each; SIP accounts one call each.
 */
export class CallBridge {
  private readonly lives = new Map<string, Live>();
  private readonly finished: CallDiagnostics[] = [];
  private nextChannel = 0;
  private readonly timer: ReturnType<typeof setInterval>;
  constructor(private readonly deps: CallBridgeDeps) {
    this.timer = setInterval(() => this.tick(), 20);
    this.timer.unref?.();
  }
  /** In-memory media counters of live calls and the last 10 finished calls (diagnostics; never persisted). */
  diagnostics(): CallDiagnostics[] {
    return [...[...this.lives.values()].map(l => this.snapshot(l, null)), ...this.finished];
  }
  private snapshot(live: Live, cause: string | null): CallDiagnostics {
    const leg = (l: MediaLeg) => ({ format: l.format ?? null, ...l.counters });
    return { callId: live.callId, platform: live.platform, direction: live.direction, phase: live.phase, startedAt: live.startedAt,
      endedAt: cause === null ? null : Date.now(), cause, device: live.deviceLeg ? leg(live.deviceLeg) : null, other: leg(live.adapterLeg) };
  }
  close(): void { clearInterval(this.timer); for (const live of [...this.lives.values()]) void this.end(live, 'cancelled', true); }
  /** True when the device (or, without an argument, any device) has a call. */
  busy(deviceId?: string): boolean { return deviceId === undefined ? this.lives.size > 0 : this.lives.has(deviceId); }
  private platformBusy(platform: BridgePlatform, userId?: string): boolean {
    for (const live of this.lives.values()) if (live.platform === platform && (platform !== 'sip' || live.userId === userId)) return true;
    return false;
  }
  private byPlatformCall(platform: BridgePlatform, id: string): Live | undefined {
    for (const live of this.lives.values()) if (live.platform === platform && live.platformCallId === id) return live;
    return undefined;
  }
  private current(live: Live): boolean { return this.lives.get(live.deviceId) === live && !live.ended; }
  private allocateChannel(): number { const c = this.nextChannel; this.nextChannel = (this.nextChannel + 1) % 256; return c; }

  private now() { return (this.deps.clock ?? (() => performance.now()))(); }

  private tick(): void {
    const now = this.now();
    for (const live of this.lives.values()) if (live.phase === 'bridged' && live.router) live.router.tick(now);
  }

  private bridge(live: Live): void {
    if (!live.deviceLeg) return;
    const rec = live.recording;
    live.router = new MediaRouter(live.deviceLeg, live.adapterLeg, rec ? (cell, other) => rec.write(cell, other) : undefined);
  }

  /** Device events after they are persisted (call records stay with the device projection). */
  async onDeviceEvent(deviceId: string, event: { type: string; payload: unknown }): Promise<void> {
    const p = event.payload as { callId?: string; generation?: string; state?: string; from?: string | null; slot?: number | null };
    if (typeof p?.callId !== 'string') return;
    if (event.type === 'call.incoming') return this.incoming(deviceId, p.callId, p.generation, p.from ?? null, p.slot ?? null);
    const live = this.lives.get(deviceId);
    const cause = typeof (p as { cause?: unknown }).cause === 'string' ? (p as { cause: string }).cause : 'remote_hangup';
    if (!live || live.callId !== p.callId) {
      // A call left to the phone: close its record so it is not left open as unknown.
      if (p.state === 'disconnected') void this.record(r => r.ended(p.callId!, cause));
      return;
    }
    if (p.state === 'active' && live.phase === 'answering') { live.phase = 'bridged'; this.bridge(live); }
    if (p.state === 'active' && !live.answered) {
      live.answered = true; live.answeredAt = Date.now(); void this.record(r => r.answered(live.callId));
      if (live.direction === 'out') { try { this.deps.cellAnswered?.(live.platform, live.platformCallId); } catch { /* best effort */ } }
    }
    if (p.state === 'disconnected') await this.end(live, cause, true, false);
  }

  private async incoming(deviceId: string, callId: string, generation: string | undefined, from: string | null, slot: number | null): Promise<void> {
    if (this.lives.has(deviceId)) return; // D20: this device is busy; the call stays on the phone.
    let platform: BridgePlatform | null = null, userId: string | null = null, accountId: string | null = null;
    const sip = await this.deps.inboundTarget?.(deviceId, slot).catch(() => null) ?? null;
    if (sip) {
      const voice = this.deps.voice('sip');
      if (voice.ready() && (voice.available?.(sip.userId) ?? true) && !this.platformBusy('sip', sip.userId)) { platform = 'sip'; userId = sip.userId; accountId = sip.accountId; }
    }
    if (!platform) {
      let voicePlatform: VoicePlatform;
      try { voicePlatform = await this.deps.voicePlatform(); } catch { return; }
      // R4: the platform is carrying another device's call; leave this one to the phone.
      if (this.platformBusy(voicePlatform)) return;
      platform = voicePlatform;
      userId = await this.deps.pairedUserId(voicePlatform).catch(() => null);
    }
    const voice = this.deps.voice(platform);
    // Not configured yet: leave the call to the phone instead of rejecting real callers.
    if (!voice.ready() || !userId || !this.deps.capture(deviceId)?.current()) return;
    if (this.lives.has(deviceId) || this.platformBusy(platform, userId)) return;
    const channel = this.allocateChannel();
    const live: Live = { direction: 'in', deviceId, callId, generation, from, platform, platformCallId: 'cal_' + ulid(), channel,
      sessionId: 'ses_' + ulid(), legId: 'leg_' + ulid(), phase: 'platform_dialing', ended: false, startedAt: Date.now(), userId,
      adapterLeg: new MediaLeg(platform === 'sip' ? 'sip' : 'adapter', frame => voice.sendAudio(channel, frame)) };
    this.lives.set(deviceId, live);
    void this.record(r => r.inbound(callId, platform!, accountId));
    this.deps.notify?.({ kind: 'incoming', from });
    live.timer = setTimeout(() => { void this.platformRefused(live, 'timeout'); }, this.deps.ringTimeoutMs ?? 30_000);
    try {
      const ack = await voice.call('call.dial', { callId: live.platformCallId, userId, audioChannel: channel, from });
      if (!ack.ok) await this.platformRefused(live, ack.error ?? 'unreachable');
    } catch { await this.platformRefused(live, 'unknown'); }
  }

  onPlatformState(platform: BridgePlatform, state: AdapterCallState): void {
    const live = this.byPlatformCall(platform, state.callId);
    if (!live) return;
    if (state.state === 'connected' && live.phase === 'platform_dialing') void (live.direction === 'in' ? this.answerCell(live) : this.dialCell(live));
    else if (state.state === 'ended' || state.state === 'failed') {
      if (live.phase === 'platform_dialing') void (live.direction === 'in' ? this.platformRefused(live, state.cause ?? 'unknown') : this.end(live, state.cause ?? 'unknown', false, false));
      else void this.end(live, state.cause ?? 'remote_hangup', true);
    }
  }

  onPlatformAudio(platform: BridgePlatform, channel: number, frame: MediaFrame): void {
    for (const live of this.lives.values()) {
      if (live.platform !== platform || live.channel !== channel) continue;
      // MediaLeg decodes wire bytes; re-encode is avoided by feeding the decoded frame directly.
      live.adapterLeg.receiveFrame(frame, this.now());
      return;
    }
  }

  private async answerCell(live: Live): Promise<void> {
    if (live.ended || live.phase !== 'platform_dialing') return;
    if (live.timer) clearTimeout(live.timer);
    const attachment = this.deps.capture(live.deviceId);
    if (!attachment?.current()) return this.end(live, 'network_error', true);
    live.phase = 'answering';
    live.deviceLeg = this.deps.provisionDeviceLeg(live.sessionId, live.legId, live.deviceId, () => this.current(live));
    live.recording = await this.deps.recording?.(live.callId).catch(() => null) ?? null;
    try {
      const ack = await attachment.prepare('call.answer', { callId: live.callId, ...(live.generation ? { generation: live.generation } : {}),
        media: { sessionId: live.sessionId, legId: live.legId, path: mediaPath(live.sessionId, live.legId), format: 2 } }).send();
      if (!ack.ok) await this.end(live, 'network_error', true);
    } catch { await this.end(live, 'unknown', true); }
  }

  private record(action: (r: NonNullable<CallBridgeDeps['records']>) => Promise<void>): Promise<void> {
    const records = this.deps.records;
    return records ? action(records).catch(() => {}) : Promise.resolve();
  }

  /**
   * Outbound request from the voice platform's paired user (T7.2). The platform user is rung
   * first; the cellular call is placed only after they answer, so the callee never answers into
   * silence and no call is placed for an absent user. Returns false when the message is not a
   * call request; true when it was handled (accepted or refused).
   */
  onCommand(platform: VoicePlatform, payload: unknown): boolean {
    const p = payload as { senderId?: unknown; text?: unknown; chatType?: unknown; forwarded?: unknown };
    if (typeof p?.text !== 'string' || typeof p.senderId !== 'string' || p.chatType !== 'private' || p.forwarded === true) return false;
    const match = /^\s*(?:拨打|打电话|电话|call)\s*(\+?[0-9()（）\-－ ]{3,32})\s*$/iu.exec(p.text);
    if (!match) return false;
    void this.outbound(platform, p.senderId, match[1]!.replace(/[()（）\-－ ]/g, ''));
    return true;
  }

  private async outbound(platform: VoicePlatform, senderId: string, raw: string): Promise<void> {
    if (this.platformBusy(platform)) return;
    let voicePlatform: VoicePlatform;
    try { voicePlatform = await this.deps.voicePlatform(); } catch { return; }
    if (voicePlatform !== platform) return;
    const voice = this.deps.voice(platform);
    const paired = await this.deps.pairedUserId(platform).catch(() => null);
    if (!voice.ready() || paired !== senderId) return;
    const to = this.deps.normalize?.(raw) ?? null;
    const target = await this.deps.outboundTarget?.().catch(() => null) ?? null;
    if (!to || !target || this.lives.has(target.deviceId) || this.platformBusy(platform) || !this.deps.capture(target.deviceId)?.current()) return;
    const channel = this.allocateChannel();
    const live: Live = { direction: 'out', to, slot: target.slot, subId: target.subId, deviceId: target.deviceId,
      callId: 'cal_' + ulid(), generation: 'gen_' + ulid(), from: null, platform, platformCallId: 'cal_' + ulid(), channel,
      sessionId: 'ses_' + ulid(), legId: 'leg_' + ulid(), phase: 'platform_dialing', ended: false, startedAt: Date.now(), userId: senderId,
      adapterLeg: new MediaLeg('adapter', frame => voice.sendAudio(channel, frame)) };
    this.lives.set(target.deviceId, live);
    void this.record(r => r.outbound({ callId: live.callId, deviceId: target.deviceId, simId: target.simId, to, platform }));
    live.timer = setTimeout(() => { void this.end(live, 'no_answer', true, false); }, this.deps.ringTimeoutMs ?? 30_000);
    try {
      const ack = await voice.call('call.dial', { callId: live.platformCallId, userId: senderId, audioChannel: channel });
      if (!ack.ok) await this.end(live, ack.error ?? 'unreachable', false, false);
    } catch { await this.end(live, 'unknown', true, false); }
  }

  /**
   * SIP caller → cellular (docs/20261201 §7.3). The SIP side is already on the line; the cellular
   * call is placed at once and the SIP leg is answered when the callee answers (onDeviceEvent).
   */
  async sipOutbound(call: { platformCallId: string; channel: number; userId: string; accountId: string; to: string;
    target: { deviceId: string; simId: string; slot: number; subId: number | null } }): Promise<{ callId: string } | { refused: SipOutboundRefusal }> {
    if (this.lives.has(call.target.deviceId)) return { refused: 'DEVICE_BUSY' };
    if (!this.deps.capture(call.target.deviceId)?.current()) return { refused: 'DEVICE_OFFLINE' };
    const voice = this.deps.voice('sip');
    const live: Live = { direction: 'out', to: call.to, slot: call.target.slot, subId: call.target.subId, deviceId: call.target.deviceId,
      callId: 'cal_' + ulid(), generation: 'gen_' + ulid(), from: null, platform: 'sip', platformCallId: call.platformCallId, channel: call.channel,
      sessionId: 'ses_' + ulid(), legId: 'leg_' + ulid(), phase: 'platform_dialing', ended: false, startedAt: Date.now(), userId: call.userId,
      adapterLeg: new MediaLeg('sip', frame => voice.sendAudio(call.channel, frame)) };
    this.lives.set(call.target.deviceId, live);
    void this.record(r => r.outbound({ callId: live.callId, deviceId: call.target.deviceId, simId: call.target.simId, to: call.to, platform: 'sip', apiAccountId: call.accountId }));
    void this.dialCell(live);
    return { callId: live.callId };
  }

  /** Placing the cellular call after the calling side is connected (early media passes through). */
  private async dialCell(live: Live): Promise<void> {
    if (live.ended || live.phase !== 'platform_dialing') return;
    if (live.timer) clearTimeout(live.timer);
    const attachment = this.deps.capture(live.deviceId);
    if (!attachment?.current()) return this.end(live, 'network_error', true, false);
    live.phase = 'bridged';
    live.deviceLeg = this.deps.provisionDeviceLeg(live.sessionId, live.legId, live.deviceId, () => this.current(live));
    live.recording = await this.deps.recording?.(live.callId).catch(() => null) ?? null;
    if (live.ended) return;
    this.bridge(live);
    try {
      const ack = await attachment.prepare('call.dial', { callId: live.callId, generation: live.generation, slot: live.slot, subId: live.subId ?? null,
        to: live.to, media: { sessionId: live.sessionId, legId: live.legId, path: mediaPath(live.sessionId, live.legId), format: 2 } }).send();
      if (!ack.ok) await this.end(live, 'network_error', true, false);
    } catch { await this.end(live, 'unknown', true, false); }
  }

  /** The platform side did not connect: reject the still-ringing cellular call (05 §5). */
  private async platformRefused(live: Live, cause: string): Promise<void> {
    if (live.ended || live.phase !== 'platform_dialing') return;
    this.deps.notify?.({ kind: 'missed', from: live.from });
    const attachment = this.deps.capture(live.deviceId);
    try {
      if (attachment?.current()) await attachment.prepare('call.reject', { callId: live.callId, ...(live.generation ? { generation: live.generation } : {}) }).send();
    } catch { /* unknown outcome; not retried */ }
    await this.end(live, cause, true, false);
  }

  /** Forwards keypad digits from the platform side to the cellular call (RFC 4733 from SIP). */
  async dtmf(platform: BridgePlatform, platformCallId: string, digits: string): Promise<void> {
    const live = this.byPlatformCall(platform, platformCallId);
    if (!live || live.ended || !live.deviceLeg || !/^[0-9*#]+$/.test(digits)) return;
    const attachment = this.deps.capture(live.deviceId);
    try { if (attachment?.current()) await attachment.prepare('call.dtmf', { callId: live.callId, ...(live.generation ? { generation: live.generation } : {}), digits }).send(); }
    catch { /* not retried */ }
  }

  /** Ends whatever call the SIP side identified by its call id (hangup from the SIP client). */
  hangupPlatform(platform: BridgePlatform, platformCallId: string, cause = 'remote_hangup'): void {
    const live = this.byPlatformCall(platform, platformCallId);
    if (live) void (live.direction === 'in' && live.phase === 'platform_dialing' ? this.platformRefused(live, cause) : this.end(live, cause, false));
  }

  private async end(live: Live, cause: string, hangPlatform: boolean, hangDevice = true): Promise<void> {
    if (live.ended) return;
    live.ended = true;
    this.finished.unshift(this.snapshot(live, cause)); this.finished.length = Math.min(this.finished.length, 10);
    void this.record(r => r.ended(live.callId, cause));
    live.phase = 'ending';
    if (live.timer) clearTimeout(live.timer);
    if (this.lives.get(live.deviceId) === live) this.lives.delete(live.deviceId);
    try { live.recording?.close(); } catch { /* best effort */ }
    try { this.deps.ended?.({ platform: live.platform, platformCallId: live.platformCallId, callId: live.callId, deviceId: live.deviceId, cause,
      direction: live.direction, answeredAt: live.answeredAt ?? null, endedAt: Date.now() }); } catch { /* best effort */ }
    if (live.deviceLeg) this.deps.releaseLeg(live.sessionId, live.legId);
    if (hangPlatform) { try { await this.deps.voice(live.platform).call('call.hangup', live.platform === 'sip' ? { callId: live.platformCallId, cause } : { callId: live.platformCallId }); } catch { /* best effort */ } }
    if (live.deviceLeg && hangDevice) {
      const attachment = this.deps.capture(live.deviceId);
      try { if (attachment?.current()) await attachment.prepare('call.hangup', { callId: live.callId, ...(live.generation ? { generation: live.generation } : {}) }).send(); } catch { /* best effort */ }
    }
  }
}
