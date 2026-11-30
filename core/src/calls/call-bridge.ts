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
  clock?: () => number;
  ringTimeoutMs?: number;
}
type Phase = 'platform_dialing' | 'answering' | 'bridged' | 'ending';
interface Live {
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
    if (!live || live.deviceId !== deviceId || live.callId !== p.callId) return;
    if (p.state === 'active' && live.phase === 'answering') {
      live.phase = 'bridged';
      if (live.deviceLeg) live.router = new MediaRouter(live.deviceLeg, live.adapterLeg);
    } else if (p.state === 'disconnected') {
      await this.end(live, 'remote_hangup', true, false);
    }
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
    const live: Live = { deviceId, callId, generation, from, platform, platformCallId: 'cal_' + ulid(), channel,
      sessionId: 'ses_' + ulid(), legId: 'leg_' + ulid(), phase: 'platform_dialing', ended: false,
      adapterLeg: undefined as unknown as MediaLeg };
    live.adapterLeg = new MediaLeg('adapter', frame => voice.sendAudio(channel, frame));
    this.live = live;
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
    if (state.state === 'connected' && live.phase === 'platform_dialing') void this.answerCell(live);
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

  private async end(live: Live, _cause: string, hangPlatform: boolean, hangDevice = true): Promise<void> {
    if (live.ended) return;
    live.ended = true;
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
