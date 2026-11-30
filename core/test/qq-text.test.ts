import { describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { QqText } from '../src/channels/qq-text.js';

function pool(paired: string | null, sim: string | null = 'sim_1', taskStates: Array<[string, string | null]> = []) {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('FROM sms_task WHERE idempotency_key')) { const next = taskStates.shift(); return { rows: next ? [{ state: next[0], error_code: next[1] }] : [], rowCount: next ? 1 : 0 }; }
    if (sql.includes("FROM paired_user WHERE platform='qq'")) return { rows: paired ? [{ id: paired }] : [], rowCount: paired ? 1 : 0 };
    if (sql.includes("x.key='default_device_id'")) return { rows: sim ? [{ id: sim }] : [], rowCount: sim ? 1 : 0 };
    if (sql.includes("key='sms_forward'")) return { rows: [{}], rowCount: 1 };
    if (sql.includes('FROM sms_message m')) return { rows: [{ peer: '+8613800000000', body: '验证码 1234', device: 'Phone', slot: 0 }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  return { query } as unknown as pg.Pool;
}
const message = (text: string, senderId = '10001') => ({ senderId, senderName: 'A', text, chatType: 'private', forwarded: false, platformMessageId: 'm1' });

describe('QQ private text (simple path)', () => {
  it('queues an SMS command from the paired user on the default SIM and replies', async () => {
    const send = vi.fn(async () => ({ ok: true })), createSms = vi.fn(async () => ({ deviceId: 'dev', conflict: false })), wakeDevice = vi.fn();
    const qq = new QqText({ pool: pool('10001'), features: { smsCommands: true, smsForward: true }, send, createSms, wakeDevice });
    expect(await qq.accept(message('短信 13800000000 你好'))).toBe(true);
    expect(createSms).toHaveBeenCalledWith('qq-sms:10001:m1', 'sim_1', '+8613800000000', '你好');
    expect(wakeDevice).toHaveBeenCalledWith('dev');
    expect(send).toHaveBeenCalledWith('10001', '短信请求已排队，尚未确认发送。');
  });

  it('reports the device result for a queued SMS and never resends', async () => {
    const send = vi.fn(async () => ({ ok: true })), createSms = vi.fn(async () => ({ deviceId: 'dev', conflict: false }));
    const qq = new QqText({ pool: pool('10001', 'sim_1', [['dispatched', null], ['failed', 'CAPABILITY_UNSUPPORTED']]), features: { smsCommands: true, smsForward: true },
      send, createSms, wakeDevice: vi.fn(), resultPoll: { intervalMs: 5, timeoutMs: 1000 } });
    await qq.accept(message('短信 13800000000 你好'));
    await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith('10001', '短信发送失败（CAPABILITY_UNSUPPORTED），未重发。'));
    expect(createSms).toHaveBeenCalledTimes(1);
    const sent = vi.fn(async () => ({ ok: true }));
    const ok = new QqText({ pool: pool('10001', 'sim_1', [['sent', null]]), features: { smsCommands: true, smsForward: true },
      send: sent, createSms, wakeDevice: vi.fn(), resultPoll: { intervalMs: 5, timeoutMs: 1000 } });
    await ok.accept(message('短信 13800000000 你好'));
    await vi.waitFor(() => expect(sent).toHaveBeenLastCalledWith('10001', '短信已发出。'));
  });

  it('accepts “发送” as an SMS command and answers the paired user on unknown text', async () => {
    const send = vi.fn(async () => ({ ok: true })), createSms = vi.fn(async () => ({ deviceId: 'dev', conflict: false }));
    const qq = new QqText({ pool: pool('10001'), features: { smsCommands: true, smsForward: true }, send, createSms, wakeDevice: vi.fn(), resultPoll: { intervalMs: 5, timeoutMs: 10 } });
    expect(await qq.accept(message('发送 13543859557 你好呀'))).toBe(true);
    expect(createSms).toHaveBeenCalledWith('qq-sms:10001:m1', 'sim_1', '+8613543859557', '你好呀');
    expect(await qq.accept(message('你好'))).toBe(true);
    expect(send).toHaveBeenLastCalledWith('10001', expect.stringContaining('未识别的指令'));
  });

  it('ignores strangers and group messages; a disabled command is refused with a reply', async () => {
    const send = vi.fn(async () => ({ ok: true })), createSms = vi.fn();
    const deps = { pool: pool('10001'), send, createSms, wakeDevice: vi.fn() };
    expect(await new QqText({ ...deps, features: { smsCommands: true, smsForward: false } }).accept(message('短信 13800000000 hi', '20002'))).toBe(false);
    expect(await new QqText({ ...deps, features: { smsCommands: false, smsForward: false } }).accept(message('短信 13800000000 hi'))).toBe(true);
    expect(send).toHaveBeenLastCalledWith('10001', expect.stringContaining('短信指令未开启'));
    expect(await new QqText({ ...deps, features: { smsCommands: true, smsForward: false } }).accept({ ...message('短信 13800000000 hi'), chatType: 'group' })).toBe(false);
    expect(createSms).not.toHaveBeenCalled();
  });

  it('routes call requests to the bridge and forwards received SMS', async () => {
    const send = vi.fn(async () => ({ ok: true })), callCommand = vi.fn(() => true);
    const qq = new QqText({ pool: pool('10001'), features: { smsCommands: true, smsForward: true }, send, createSms: vi.fn(), wakeDevice: vi.fn(), callCommand });
    expect(await qq.accept(message('拨打 13800000000'))).toBe(true);
    expect(callCommand).toHaveBeenCalled();
    await qq.forward('evt_1');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(send).toHaveBeenCalledWith('10001', '【短信】来自 +8613800000000（Phone 卡1）\n验证码 1234');
  });
});
