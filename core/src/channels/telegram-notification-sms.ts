import type pg from 'pg';
import { hasPostgresInvalidString } from '../devices/sms-quarantine-codec.js';

/** Call only after inserting the normal inbound SMS, on the same transaction client. */
export async function enqueueTelegramSmsForward(client: pg.PoolClient, accountId: string, smsId: string): Promise<void> {
  // Use one statement snapshot without locking the channel or pair under the device lock.
  // A disconnected adapter is not a reason to discard the current pairing; dispatch rechecks it.
  const result = await client.query(`INSERT INTO telegram_notification
    (kind, account_id, paired_user_id, sms_message_id, policy_epoch, text)
    SELECT 'sms', p.account_id, p.id, m.id, s.telegram_forward_epoch, NULL
    FROM sms_message m CROSS JOIN paired_user p CROSS JOIN setting s
    WHERE m.id=$2 AND m.direction='in'
      AND m.occurred_at BETWEEN statement_timestamp()-interval '15 minutes' AND statement_timestamp()+interval '1 minute'
      AND p.platform='telegram' AND p.account_id=$1 AND p.revoked_at IS NULL
      AND s.key='sms_forward' AND s.value='true'::jsonb AND s.telegram_forward_epoch IS NOT NULL
      AND m.occurred_at > p.paired_at AND m.occurred_at > s.telegram_forward_since
    ON CONFLICT (sms_message_id) DO NOTHING`, [accountId, smsId]);
  if (result.rowCount !== 0 && result.rowCount !== 1) throw new Error('TELEGRAM_SMS_FORWARD_ENQUEUE_UNCONFIRMED');
}

const MAX_TEXT_UNITS = 4096;

/** Format one plain-text message. A missing or invalid slot observation stays unknown. */
export function formatTelegramSmsForward(
  input: { sender: string; body: string; deviceName: string; simSlot: number | null },
  locale: unknown,
): string | null {
  const { sender, body, deviceName, simSlot } = input;
  if (sender.length + body.length + deviceName.length > MAX_TEXT_UNITS) return null;
  // Stored slots are zero-based; labels use the same one-based convention as the admin UI.
  const slot = simSlot !== null && Number.isSafeInteger(simSlot) && simSlot >= 0 && simSlot < Number.MAX_SAFE_INTEGER
    ? simSlot + 1 : null;
  const header = locale === 'en'
    ? `SMS from ${sender} (${deviceName} / ${slot === null ? 'Unknown SIM' : `SIM slot ${slot}`}):`
    : `${locale === 'zh-HK' ? '短訊來自' : '短信来自'} ${sender}（${deviceName} / ${slot === null ? '未知 SIM' : `SIM 卡槽 ${slot}`}）：`;
  const text = `${header}\n\n${body}`;
  return text.length <= MAX_TEXT_UNITS && !hasPostgresInvalidString(text) ? text : null;
}
