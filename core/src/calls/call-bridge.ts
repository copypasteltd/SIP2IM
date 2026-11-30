import { ulid } from 'ulid';
import type { MediaFrame } from '@voipgw/protocol';
import type { AdapterCallState } from '../channels/adapter-runtime.js';
import { MediaLeg } from '../media/leg.js';
import { MediaRouter } from '../media/router.js';
import type { CurrentCallAttachment } from '../ws-device/commands.js';

type Platform = 'qq' | 'telegram';
export interface VoiceTransport {
  ready(): boolean;
  call(type: 'call.dial' | 'call.hangup', payload: unknown): Promise<{ ok: boolean; error: string | null }>;
  sendAudio(channel: number, frame: MediaFrame): void;
}
export interface CallBridgeDeps {
  voicePlatform(): Promise<Platform>;
  pairedUserId(platform: Platform): Promise<string | null>;
  voice(platform: Platform): VoiceTransport;
  capture(deviceId: string): CurrentCallAttachment | null;
  provisionDeviceLeg(sessionId: string, legId: string, deviceId: string, current: () => boolean): MediaLeg;
  releaseLeg(sessionId: string, legId: string): void;
  /** Optional text reminders to both platforms (05 §5 step 2). Never throws. */
  notify?(text: { kind: 'incoming' | 'missed'; from: string | null }): void;
  /** Outbound target: the default device and its default SIM, when online. */
  outboundTarget?(): Promise<{ deviceId: string; simId: string; slot: number; subId: number | null } | null>;
  /** Normalizes a dialed number to E.164; null when invalid. */
  normalize?(raw: string): string | null;
  /** Call records (D08: incoming, outgoing and call records are kept). Never throws. */
  records?: {
    inbound(callId: string, platform: Platform): Promise<void>;
    outbound(call: { callId: string; deviceId: string; simId: string; to: string; platform: Platform }): Promise<void>;
    answered(callId: string): Promise<void>;
    ended(callId: string, cause: string): Promise<void>;
  };
  clock?: () => number;
  ringTimeoutMs?: number;
}
type Phase = 'platform_dialing' | 'answering' | 'bridged' | 'ending';
interface Live {
  direction: 'in' | 'out'; to?: string; slot?: number; subId?: number | null; answered?: boolean;
  deviceId: string; callId: string; generation?: string; from: string | null;
  platform: Platform; platformCallId: string; channel: number;
  sessionId: string; legId: string; phase: Phase;
  adapterLeg: MediaLeg; deviceLeg?: MediaLeg; router?: MediaRouter;
  timer?: ReturnType<typeof setTimeout>; ended: boolean;
}

const mediaPath = (session: string, leg: string) => '/ws/media?' + new URLSearchParams({ session, leg });

/**
 * Inbound cellular call → voice platform (P06): ring the paired user first, answer the
 * cellular call only after the platform reports a real connection, then bridge audio.
 * Platform refusal or timeout rejects the cellular call; it is never answered by mistake.
 * Results that are not confirmed are left alone (C08): nothing is retried or redialed.
 */
export class CallBridge {
  private live: Live | undefined;
  private nextChannel = 0;
  private readonly timer: ReturnType<typeof setInterval>;
  constructor(private readonly deps: CallBridgeDeps) {
    this.timer = setInterval(() => this.tick(), 20);
    this.timer.unref?.();
  }
  close(): void { clearInterval(this.timer); if (this.live) void this.end(this.live, 'cancelled', true); }
  busy(): boolean { return this.live !== undefined; }

  private now() { return (this.deps.clock ?? (() => performance.now()))(); }

  private tick(): void {
    const live = this.live;
    if (!live || live.phase !== 'bridged' || !live.router) return;
    live.router.tick(this.now());
  }

  /** Device events after they are persisted (call records stay with the device projection). */
  async onDeviceEvent(deviceId: string, event: { type: string; payload: unknown }): Promise<void> {
    const p = event.payload as { callId?: string; generation?: string; state?: string; from?: string | null };
    if (typeof p?.callId !== 'string') return;
    if (event.type === 'call.incoming') return this.incoming(deviceId, p.callId, p.generation, p.from ?? null);
    const live = this.live;
    const cause = typeof (p as { cause?: unknown }).cause === 'string' ? (p as { cause: string }).cause : 'remote_hangup';
    if (!live || live.deviceId !== deviceId || live.callId !== p.callId) {
      // A call left to the phone: close its record so it is not left open as unknown.
      if (p.state === 'disconnected') void this.record(r => r.ended(p.callId!, cause));
      return;
    }
    if (p.state === 'active' && live.phase === 'answering') {
      live.phase = 'bridged';
      if (live.deviceLeg) live.router = new MediaRouter(live.deviceLeg, live.adapterLeg);
    }
    if (p.state === 'active' && !live.answered) { live.answered = true; void this.record(r => r.answered(live.callId)); }
    if (p.state === 'disconnected') await this.end(live, cause, true, false);
  }

  private async incoming(deviceId: string, callId: string, generation: string | undefined, from: string | null): Promise<void> {
    if (this.live) return; // One call at a time; others are left to the phone.
    let platform: Platform;
    try { platform = await this.deps.voicePlatform(); } catch { return; }
    const voice = this.deps.voice(platform);
    const userId = await this.deps.pairedUserId(platform).catch(() => null);
    // Not configured yet: leave the call to the phone instead of rejecting real callers.
    if (!voice.ready() || !userId || !this.deps.capture(deviceId)?.current()) return;
    if (this.live) return;
    const channel = this.nextChannel; this.nextChannel = (this.nextChannel + 1) % 256;
    const live: Live = { direction: 'in', deviceId, callId, generation, from, platform, platformCallId: 'cal_' + ulid(), channel,
      sessionId: 'ses_' + ulid(), legId: 'leg_' + ulid(), phase: 'platform_dialing', ended: false,
      adapterLeg: undefined as unknown as MediaLeg };
    live.adapterLeg = new MediaLeg('adapter', frame => voice.sendAudio(channel, frame));
    this.live = live;
    void this.record(r => r.inbound(callId, platform));
    this.deps.notify?.({ kind: 'incoming', from });
    live.timer = setTimeout(() => { void this.platformRefused(live, 'timeout'); }, this.deps.ringTimeoutMs ?? 30_000);
    try {
      const ack = await voice.call('call.dial', { callId: live.platformCallId, userId, audioChannel: channel });
      if (!ack.ok) await this.platformRefused(live, ack.error ?? 'unreachable');
    } catch { await this.platformRefused(live, 'unknown'); }
  }

  onPlatformState(platform: Platform, state: AdapterCallState): void {
    const live = this.live;
    if (!live || live.platform !== platform || live.platformCallId !== state.callId) return;
    if (state.state === 'connected' && live.phase === 'platform_dialing') void (live.direction === 'in' ? this.answerCell(live) : this.dialCell(live));
    else if (state.state === 'ended' || state.state === 'failed') {
      if (live.phase === 'platform_dialing') void this.platformRefused(live, state.cause ?? 'unknown');
      else void this.end(live, state.cause ?? 'remote_hangup', true);
    }
  }

  onPlatformAudio(platform: Platform, channel: number, frame: MediaFrame): void {
    const live = this.live;
    if (!live || live.platform !== platform || live.channel !== channel) return;
    // MediaLeg decodes wire bytes; re-encode is avoided by feeding the decoded frame directly.
    live.adapterLeg.receiveFrame(frame, this.now());
  }

  private async answerCell(live: Live): Promise<void> {
    if (live.ended || live.phase !== 'platform_dialing') return;
    if (live.timer) clearTimeout(live.timer);
    const attachment = this.deps.capture(live.deviceId);
    if (!attachment?.current()) return this.end(live, 'network_error', true);
    live.phase = 'answering';
    live.deviceLeg = this.deps.provisionDeviceLeg(live.sessionId, live.legId, live.deviceId, () => this.live === live && !live.ended);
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
  onCommand(platform: Platform, payload: unknown): boolean {
    const p = payload as { senderId?: unknown; text?: unknown; chatType?: unknown; forwarded?: unknown };
    if (typeof p?.text !== 'string' || typeof p.senderId !== 'string' || p.chatType !== 'private' || p.forwarded === true) return false;
    const match = /^\s*(?:拨打|打电话|电话|call)\s*(\+?[0-9()（）\-－ ]{3,32})\s*$/iu.exec(p.text);
    if (!match) return false;
    void this.outbound(platform, p.senderId, match[1]!.replace(/[()（）\-－ ]/g, ''));
    return true;
  }

  private async outbound(platform: Platform, senderId: string, raw: string): Promise<void> {
    if (this.live) return;
    let voicePlatform: Platform;
    try { voicePlatform = await this.deps.voicePlatform(); } catch { return; }
    if (voicePlatform !== platform) return;
    const voice = this.deps.voice(platform);
    const paired = await this.deps.pairedUserId(platform).catch(() => null);
    if (!voice.ready() || paired !== senderId) return;
    const to = this.deps.normalize?.(raw) ?? null;
    const target = await this.deps.outboundTarget?.().catch(() => null) ?? null;
    if (!to || !target || this.live || !this.deps.capture(target.deviceId)?.current()) return;
    const channel = this.nextChannel; this.nextChannel = (this.nextChannel + 1) % 256;
    const live: Live = { direction: 'out', to, slot: target.slot, subId: target.subId, deviceId: target.deviceId,
      callId: 'cal_' + ulid(), generation: 'gen_' + ulid(), from: null, platform, platformCallId: 'cal_' + ulid(), channel,
      sessionId: 'ses_' + ulid(), legId: 'leg_' + ulid(), phase: 'platform_dialing', ended: false,
      adapterLeg: new MediaLeg('adapter', frame => voice.sendAudio(channel, frame)) };
    this.live = live;
    void this.record(r => r.outbound({ callId: live.callId, deviceId: target.deviceId, simId: target.simId, to, platform }));
    live.timer = setTimeout(() => { void this.end(live, 'no_answer', true, false); }, this.deps.ringTimeoutMs ?? 30_000);
    try {
      const ack = await voice.call('call.dial', { callId: live.platformCallId, userId: senderId, audioChannel: channel });
      if (!ack.ok) await this.end(live, ack.error ?? 'unreachable', false, false);
    } catch { await this.end(live, 'unknown', true, false); }
  }

  /** Platform user answered: place the cellular call and bridge immediately (early media passes through). */
  private async dialCell(live: Live): Promise<void> {
    if (live.ended || live.phase !== 'platform_dialing') return;
    if (live.timer) clearTimeout(live.timer);
    const attachment = this.deps.capture(live.deviceId);
    if (!attachment?.current()) return this.end(live, 'network_error', true, false);
    live.phase = 'bridged';
    live.deviceLeg = this.deps.provisionDeviceLeg(live.sessionId, live.legId, live.deviceId, () => this.live === live && !live.ended);
    live.router = new MediaRouter(live.deviceLeg, live.adapterLeg);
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

  private async end(live: Live, cause: string, hangPlatform: boolean, hangDevice = true): Promise<void> {
    if (live.ended) return;
    live.ended = true;
    void this.record(r => r.ended(live.callId, cause));
    live.phase = 'ending';
    if (live.timer) clearTimeout(live.timer);
    if (this.live === live) this.live = undefined;
    if (live.deviceLeg) this.deps.releaseLeg(live.sessionId, live.legId);
    if (hangPlatform) { try { await this.deps.voice(live.platform).call('call.hangup', { callId: live.platformCallId }); } catch { /* best effort */ } }
    if (live.deviceLeg && hangDevice) {
      const attachment = this.deps.capture(live.deviceId);
      try { if (attachment?.current()) await attachment.prepare('call.hangup', { callId: live.callId, ...(live.generation ? { generation: live.generation } : {}) }).send(); } catch { /* best effort */ }
    }
  }
}
