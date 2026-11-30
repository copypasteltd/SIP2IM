import type pg from 'pg';
import { PairingService } from './pairing-service.js';
import { PairingRepository } from './pairing-repo.js';
import { normalizeNumber } from '../sms/create.js';

/**
 * QQ private text (simple path, D05): pairing, SMS commands, call requests and SMS forwarding.
 * Replies and forwards are best effort; an unconfirmed send is never retried (C08). The only
 * records kept are the SMS and call records themselves (D08).
 */
export interface QqTextDeps {
  pool: pg.Pool;
  features: { smsCommands: boolean; smsForward: boolean };
  send(userId: string, text: string): Promise<{ ok: boolean }>;
  createSms(key: string, simId: string, to: string, body: string): Promise<{ deviceId: string; conflict: boolean } | null>;
  wakeDevice(deviceId: string): void;
  callCommand?(payload: unknown): boolean;
  /** Result follow-up polling; tests shorten it. */
  resultPoll?: { intervalMs: number; timeoutMs: number };
}
type Message = { senderId?: unknown; senderName?: unknown; text?: unknown; chatType?: unknown; forwarded?: unknown; platformMessageId?: unknown };

const smsCommand = /^\s*(?:发短信|短信|发送|sms)[ \t\r\n]+(\+?[0-9()（）－\- ]{3,32}?)(?:[/／](\+?[0-9()（）－\- ]{3,32}?))?[ \t\r\n]+(\S[\s\S]*)$/iu;

const QQ_HELP = '未识别的指令。可用指令：\n短信 号码 内容（也可写“发送 号码 内容”）\n短信 本机号码/对方号码 内容（指定发送卡）\n拨打 号码';

export class QqText {
  private readonly pairing: PairingService;
  constructor(private readonly deps: QqTextDeps) { this.pairing = new PairingService(new PairingRepository(deps.pool)); }

  private async pairedUser(): Promise<string | null> {
    const r = await this.deps.pool.query<{ id: string }>("SELECT platform_user_id AS id FROM paired_user WHERE platform='qq' AND revoked_at IS NULL LIMIT 1");
    return r.rows[0]?.id ?? null;
  }

  private reply(userId: string, text: string): void { void this.deps.send(userId, text).catch(() => {}); }

  async accept(input: unknown): Promise<boolean> {
    const m = input as Message;
    if (!m || typeof m.text !== 'string' || typeof m.senderId !== 'string' || m.chatType !== 'private' || m.forwarded === true) return false;
    if (!/^[1-9][0-9]{4,12}$/.test(m.senderId) || m.text.length > 5000) return false;
    const pairing = /^\s*(?:绑定\s*)?([0-9]{8})\s*$/.exec(m.text);
    if (pairing) {
      const result = await this.pairing.redeem('qq', pairing[1]!, m.senderId, typeof m.senderName === 'string' ? m.senderName.slice(0, 64) : null);
      this.reply(m.senderId, result.status === 'paired' ? '配对成功。' : result.status === 'locked' ? '尝试次数过多，请稍后再试。' : '配对码无效或已过期。');
      return true;
    }
    if (await this.pairedUser() !== m.senderId) return false;
    if (this.deps.callCommand?.(m)) return true;
    const sms = smsCommand.exec(m.text);
    if (!sms || !this.deps.features.smsCommands) {
      // The paired user always gets an answer, so a mistyped or disabled command is never silently dropped.
      this.reply(m.senderId, !this.deps.features.smsCommands && sms ? '短信指令未开启，请在后台“平台账号配置”中开启 QQ 短信指令。' : QQ_HELP);
      return true;
    }
    const [, first, second, body] = sms;
    const to = normalizeNumber(second ?? first!);
    const from = second === undefined ? null : normalizeNumber(first!);
    if (!to || to.kind !== 'e164' || (second !== undefined && !from)) { this.reply(m.senderId, '短信请求未获受理：号码无效。'); return true; }
    const simId = await this.selectSim(from?.number ?? null);
    if (!simId) { this.reply(m.senderId, '短信请求未获受理：没有可用的 SIM。'); return true; }
    const key = 'qq-sms:' + m.senderId + ':' + String(m.platformMessageId ?? '');
    const created = await this.deps.createSms(key, simId, to.number, body!).catch(() => null);
    if (!created) { this.reply(m.senderId, '短信请求未获受理：设备或 SIM 未就绪。'); return true; }
    if (!created.conflict) this.deps.wakeDevice(created.deviceId);
    this.reply(m.senderId, '短信请求已排队，尚未确认发送。');
    if (!created.conflict) this.followResult(m.senderId as string, key);
    return true;
  }

  /** Tell the sender the device's final answer for this request (read-only polling; nothing is resent). */
  private followResult(userId: string, key: string): void {
    const { intervalMs, timeoutMs } = this.deps.resultPoll ?? { intervalMs: 3000, timeoutMs: 180_000 };
    const deadline = Date.now() + timeoutMs;
    const tick = async (): Promise<void> => {
      const r = await this.deps.pool.query<{ state: string; error_code: string | null }>(
        'SELECT state, error_code FROM sms_task WHERE idempotency_key=$1', [key]).catch(() => null);
      const row = r?.rows[0];
      const text = !row ? null
        : row.state === 'delivered' ? '短信已送达。'
        : row.state === 'sent' ? '短信已发出。'
        : row.state === 'failed' ? '短信发送失败' + (row.error_code ? '（' + row.error_code + '）' : '') + '，未重发。'
        : row.state === 'unknown' ? '短信发送结果未知，为避免重复未重发，请在后台查看。'
        : null;
      if (text) { this.reply(userId, text); return; }
      if (Date.now() >= deadline) { this.reply(userId, '短信仍未得到设备确认，请在后台查看结果。'); return; }
      setTimeout(() => { void tick(); }, intervalMs).unref?.();
    };
    setTimeout(() => { void tick(); }, intervalMs).unref?.();
  }

  private async selectSim(fromNumber: string | null): Promise<string | null> {
    if (fromNumber) {
      const r = await this.deps.pool.query<{ id: string }>(`SELECT s.id FROM sim_number n JOIN sim s ON s.id=n.sim_id
        WHERE n.number=$1 AND s.retired_at IS NULL AND s.state='ready' LIMIT 2`, [fromNumber]);
      return r.rows.length === 1 ? r.rows[0]!.id : null;
    }
    const r = await this.deps.pool.query<{ id: string }>(`SELECT s.id FROM setting x JOIN device d ON d.id=x.value #>> '{}'
      JOIN sim s ON s.id=d.default_sim_id WHERE x.key='default_device_id' AND d.enabled AND d.revoked_at IS NULL
      AND s.retired_at IS NULL AND s.state='ready'`);
    return r.rows[0]?.id ?? null;
  }

  /** Missed-call reminder to the paired QQ user (when SMS forwarding to QQ is on). */
  async notifyCall(kind: 'incoming' | 'missed', from: string | null): Promise<void> {
    if (kind !== 'missed' || !this.deps.features.smsForward) return;
    const user = await this.pairedUser();
    if (user) this.reply(user, '【未接来电】' + (from ?? '未知号码'));
  }

  /** Forward one received SMS (by device event ID) to the paired QQ user when enabled. */
  async forward(eventId: string): Promise<void> {
    if (!this.deps.features.smsForward) return;
    const on = await this.deps.pool.query("SELECT 1 FROM setting WHERE key='sms_forward' AND value='true'::jsonb");
    if (!on.rowCount) return;
    const user = await this.pairedUser();
    if (!user) return;
    const r = await this.deps.pool.query<{ peer: string; body: string; device: string | null; slot: number | null }>(`SELECT m.peer,m.body,d.name AS device,s.slot
      FROM sms_message m JOIN device d ON d.id=m.device_id LEFT JOIN sim s ON s.id=m.sim_id WHERE m.event_id=$1 AND m.direction='in'`, [eventId]);
    const sms = r.rows[0];
    if (!sms) return;
    const head = '【短信】来自 ' + sms.peer + (sms.device ? '（' + sms.device + (sms.slot === null ? '' : ' 卡' + (sms.slot + 1)) + '）' : '');
    this.reply(user, head + '\n' + sms.body);
  }
}
