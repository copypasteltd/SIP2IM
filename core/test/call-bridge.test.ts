import { afterEach, describe, expect, it, vi } from 'vitest';
import { CallBridge, type CallBridgeDeps } from '../src/calls/call-bridge.js';
import { MediaLeg } from '../src/media/leg.js';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
function fixture(overrides: Partial<CallBridgeDeps> = {}) {
  const deviceCommands: { type: string; payload: Record<string, unknown> }[] = [];
  const platformCommands: { type: string; payload: Record<string, unknown> }[] = [];
  const attachment = {
    connectionId: 'c', current: () => true,
    prepare: (type: string, payload: unknown) => ({ commandId: 'cmd', send: async () => { deviceCommands.push({ type, payload: payload as Record<string, unknown> }); return { ok: true, error: null }; } }),
  };
  const voice = { ready: () => true, sendAudio: vi.fn(),
    call: vi.fn(async (type: 'call.dial' | 'call.hangup', payload: unknown) => { platformCommands.push({ type, payload: payload as Record<string, unknown> }); return { ok: true, error: null }; }) };
  const released: string[] = [];
  const deps: CallBridgeDeps = {
    voicePlatform: async () => 'telegram', pairedUserId: async () => '424242', voice: () => voice,
    capture: () => attachment as never,
    provisionDeviceLeg: () => new MediaLeg('device', () => {}),
    releaseLeg: (_s, leg) => { released.push(leg); },
    ringTimeoutMs: 50,
    normalize: raw => /^\+?[0-9]{5,15}$/.test(raw) ? (raw.startsWith('+') ? raw : '+86' + raw) : null,
    outboundTarget: async () => ({ deviceId: 'dev', simId: 'sim', slot: 0, subId: 3 }),
    ...overrides,
  };
  const bridge = new CallBridge(deps);
  return { bridge, deviceCommands, platformCommands, voice, released };
}
const incoming = { type: 'call.incoming', payload: { callId: 'cal_1', generation: 'gen_1', from: '+8613800000000' } };

describe('inbound cellular call bridge (P06)', () => {
  let bridge: CallBridge | undefined;
  afterEach(() => bridge?.close());

  it('dials the platform first and answers the cellular call only after the platform connects', async () => {
    const f = fixture(); bridge = f.bridge;
    await f.bridge.onDeviceEvent('dev', incoming);
    expect(f.platformCommands).toEqual([{ type: 'call.dial', payload: expect.objectContaining({ userId: '424242' }) }]);
    expect(f.deviceCommands).toEqual([]);
    const platformCallId = f.platformCommands[0]!.payload.callId as string;
    f.bridge.onPlatformState('telegram', { callId: platformCallId, state: 'ringing', cause: null });
    await flush();
    expect(f.deviceCommands).toEqual([]);
    f.bridge.onPlatformState('telegram', { callId: platformCallId, state: 'connected', cause: null });
    await flush();
    expect(f.deviceCommands).toEqual([{ type: 'call.answer', payload: expect.objectContaining({ callId: 'cal_1', generation: 'gen_1',
      media: expect.objectContaining({ format: 2, path: expect.stringMatching(/^\/ws\/media\?session=ses_.+&leg=leg_/) }) }) }]);
    await f.bridge.onDeviceEvent('dev', { type: 'call.state', payload: { callId: 'cal_1', state: 'active' } });
    expect(f.bridge.busy()).toBe(true);
    await f.bridge.onDeviceEvent('dev', { type: 'call.state', payload: { callId: 'cal_1', state: 'disconnected' } });
    expect(f.bridge.busy()).toBe(false);
    expect(f.platformCommands.at(-1)).toEqual({ type: 'call.hangup', payload: { callId: platformCallId } });
    expect(f.released).toHaveLength(1);
  });

  it('rejects, never answers, when the platform declines or does not answer in time', async () => {
    const declined = fixture(); bridge = declined.bridge;
    await declined.bridge.onDeviceEvent('dev', incoming);
    declined.bridge.onPlatformState('telegram', { callId: declined.platformCommands[0]!.payload.callId as string, state: 'failed', cause: 'busy' });
    await flush();
    expect(declined.deviceCommands.map(c => c.type)).toEqual(['call.reject']);
    declined.bridge.close();

    const silent = fixture(); bridge = silent.bridge;
    await silent.bridge.onDeviceEvent('dev', incoming);
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(silent.deviceCommands.map(c => c.type)).toEqual(['call.reject']);
    expect(silent.platformCommands.map(c => c.type)).toEqual(['call.dial', 'call.hangup']);
  });

  it('cancels the platform call when the caller hangs up first', async () => {
    const f = fixture(); bridge = f.bridge;
    await f.bridge.onDeviceEvent('dev', incoming);
    await f.bridge.onDeviceEvent('dev', { type: 'call.state', payload: { callId: 'cal_1', state: 'disconnected' } });
    expect(f.platformCommands.map(c => c.type)).toEqual(['call.dial', 'call.hangup']);
    expect(f.deviceCommands).toEqual([]);
  });

  it('leaves the call to the phone when the voice platform is not ready or not paired', async () => {
    for (const overrides of [{ voice: () => ({ ready: () => false, call: vi.fn(), sendAudio: vi.fn() }) }, { pairedUserId: async () => null }] as Partial<CallBridgeDeps>[]) {
      const f = fixture(overrides); bridge = f.bridge;
      await f.bridge.onDeviceEvent('dev', incoming);
      expect(f.deviceCommands).toEqual([]);
      expect(f.bridge.busy()).toBe(false);
      f.bridge.close();
    }
  });

  it('outbound: rings the paired platform user first, then dials the cellular number after they answer', async () => {
    const f = fixture(); bridge = f.bridge;
    expect(f.bridge.onCommand('telegram', { senderId: '424242', chatType: 'private', forwarded: false, text: '拨打 138 0000 0000' })).toBe(true);
    await flush(); await flush();
    expect(f.platformCommands).toEqual([{ type: 'call.dial', payload: expect.objectContaining({ userId: '424242' }) }]);
    expect(f.deviceCommands).toEqual([]);
    f.bridge.onPlatformState('telegram', { callId: f.platformCommands[0]!.payload.callId as string, state: 'connected', cause: null });
    await flush();
    expect(f.deviceCommands).toEqual([{ type: 'call.dial', payload: expect.objectContaining({ to: '+8613800000000', slot: 0, subId: 3,
      media: expect.objectContaining({ format: 2 }) }) }]);
  });

  it('outbound: ignores ordinary text, other senders and an unanswered platform call places nothing', async () => {
    const f = fixture(); bridge = f.bridge;
    expect(f.bridge.onCommand('telegram', { senderId: '424242', chatType: 'private', text: 'hello' })).toBe(false);
    f.bridge.onCommand('telegram', { senderId: '999', chatType: 'private', text: 'call 13800000000' });
    await flush(); await flush();
    expect(f.platformCommands).toEqual([]);
    f.bridge.onCommand('telegram', { senderId: '424242', chatType: 'private', text: 'call 13800000000' });
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(f.platformCommands.map(c => c.type)).toEqual(['call.dial', 'call.hangup']);
    expect(f.deviceCommands).toEqual([]);
  });

  it('moves audio both ways once the cellular call is active (16 kHz device, 48 kHz platform)', async () => {
    const toDevice: number[] = [];
    let deviceLeg: MediaLeg | undefined;
    const f = fixture({ provisionDeviceLeg: () => (deviceLeg = new MediaLeg('device', frame => { toDevice.push(frame.pcm.length); }, () => {}, performance.now())) });
    bridge = f.bridge;
    await f.bridge.onDeviceEvent('dev', incoming);
    const platformCallId = f.platformCommands[0]!.payload.callId as string;
    f.bridge.onPlatformState('telegram', { callId: platformCallId, state: 'connected', cause: null });
    await flush();
    await f.bridge.onDeviceEvent('dev', { type: 'call.state', payload: { callId: 'cal_1', state: 'active' } });
    const tone = (rate: number, seq: number) => {
      const pcm = new Uint8Array(rate / 50 * 2); const view = new DataView(pcm.buffer);
      for (let i = 0; i < rate / 50; i++) view.setInt16(i * 2, Math.round(8000 * Math.sin(2 * Math.PI * 440 * (seq * rate / 50 + i) / rate)), true);
      return pcm;
    };
    for (let seq = 0; seq < 40; seq++) {
      const now = performance.now();
      f.bridge.onPlatformAudio('telegram', f.platformCommands[0]!.payload.audioChannel as number, { format: 3, flags: 0, seq, captureTs: Math.floor(now), pcm: tone(48000, seq) });
      deviceLeg!.receiveFrame({ format: 2, flags: 0, seq, captureTs: Math.floor(now), pcm: tone(16000, seq) }, now);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const sent = f.voice.sendAudio.mock.calls.map(([, frame]) => (frame as { format: number; pcm: Uint8Array }));
    expect(sent.length).toBeGreaterThan(10);
    expect(sent.every(frame => frame.format === 3)).toBe(true);
    expect(sent.some(frame => frame.pcm.length === 1920)).toBe(true);
    expect(toDevice.filter(length => length === 640).length).toBeGreaterThan(10);
  });
});
