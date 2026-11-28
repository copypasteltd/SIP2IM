import type pg from 'pg';

const alertBatchSize = 16;
// Only public category labels. Do not read alert detail, subject identity, or SMS records.
const alertText = {
  'zh-CN': {
    device_offline: '设备离线。',
    shizuku_stopped: 'Shizuku 不可用。',
    sim_not_ready: 'SIM 未就绪。',
    sms_permission_missing: '缺少短信权限。',
    channel_down: '渠道不可用。',
    call_failed: '通话失败或结果未知。',
    protocol_mismatch: '协议不兼容。',
    shizuku_autostart_failed: 'Shizuku 自启失败。',
  },
  'zh-HK': {
    device_offline: '裝置離線。',
    shizuku_stopped: 'Shizuku 無法使用。',
    sim_not_ready: 'SIM 未就緒。',
    sms_permission_missing: '缺少短訊權限。',
    channel_down: '渠道無法使用。',
    call_failed: '通話失敗或結果不明。',
    protocol_mismatch: '協定不相容。',
    shizuku_autostart_failed: 'Shizuku 自動啟動失敗。',
  },
  en: {
    device_offline: 'Device offline.',
    shizuku_stopped: 'Shizuku unavailable.',
    sim_not_ready: 'SIM not ready.',
    sms_permission_missing: 'SMS permission missing.',
    channel_down: 'Channel unavailable.',
    call_failed: 'Call failed or outcome unknown.',
    protocol_mismatch: 'Incompatible protocol.',
    shizuku_autostart_failed: 'Shizuku autostart failed.',
  },
} as const;
const serializedAlertText = JSON.stringify(alertText);
type AlertCategory=keyof (typeof alertText)['en'];

/** A pending row supplies no authority to export arbitrary text or alert details. */
export function matchesTelegramAlertText(id:string,category:string,text:string):boolean {
  if(id.length!==30 || !/^alr_[0-9A-HJKMNP-TV-Z]{26}$/.test(id) || !Object.hasOwn(alertText.en,category))return false;
  return Object.values(alertText).some(labels=>text===labels[category as AlertCategory]+' ['+id+']');
}

/** Enqueue only. Caller owns the transaction and holds the current opted-in Telegram
 * channel lock, then the active original scoped pairing lock. Roll back on rejection
 * (including the post-insert fence), and fence again immediately before COMMIT. */
export async function enqueueTelegramAlertNotifications(client: pg.PoolClient, accountId: string,
  pair: { id: string; userId: string }, admit?: () => void): Promise<void> {
  admit?.();
  // Select the latest history before checking scope: re-pairing cannot make it a first send.
  await client.query(`WITH cadence AS MATERIALIZED (
    SELECT statement_timestamp() - make_interval(secs => seconds::double precision) AS cutoff
    FROM (
      SELECT CASE WHEN jsonb_typeof(value)='number' THEN value::numeric END AS seconds
      FROM setting WHERE key='alert_push_interval_sec'
    ) AS configured
    WHERE seconds BETWEEN 60 AND 86400 AND seconds=trunc(seconds)
  ), templates AS (
    SELECT $4::jsonb -> (CASE (SELECT value FROM setting WHERE key='bot_locale')
      WHEN '"en"'::jsonb THEN 'en' WHEN '"zh-HK"'::jsonb THEN 'zh-HK' ELSE 'zh-CN' END) AS messages
  ), eligible AS (
    SELECT a.id, COALESCE(previous.ordinal + 1, 1) AS ordinal,
      (templates.messages ->> a.type) || ' [' || a.id || ']' AS text
    FROM paired_user p
    JOIN alert a ON a.first_at>p.paired_at
    CROSS JOIN cadence
    CROSS JOIN templates
    LEFT JOIN LATERAL (
      SELECT n.id,n.kind,n.account_id,n.paired_user_id,n.ordinal,n.state,n.settled_at
      FROM telegram_notification n WHERE n.alert_id=a.id
      ORDER BY n.ordinal DESC LIMIT 1
    ) AS previous ON true
    WHERE p.platform='telegram' AND p.account_id=$1 AND p.id=$2 AND p.platform_user_id=$3
      AND p.revoked_at IS NULL AND p.platform_user_id<>p.account_id AND isfinite(p.paired_at)
      AND a.state='open' AND a.resolved_at IS NULL AND a.first_at<=statement_timestamp()
      AND a.id COLLATE "C" ~ '^alr_[0-9A-HJKMNP-TV-Z]{26}$' AND templates.messages ? a.type
      AND (previous.id IS NULL OR (
        previous.kind='alert' AND previous.account_id=$1 AND previous.paired_user_id=$2
        AND previous.ordinal BETWEEN 1 AND 2147483646
        AND previous.state='accepted' AND isfinite(previous.settled_at) AND previous.settled_at<=cadence.cutoff
      ))
    ORDER BY COALESCE(previous.settled_at,a.first_at),a.id
    LIMIT $5 FOR SHARE OF a SKIP LOCKED
  )
  INSERT INTO telegram_notification (kind,account_id,paired_user_id,sms_message_id,alert_id,ordinal,policy_epoch,text)
  SELECT 'alert',$1,$2,NULL,eligible.id,eligible.ordinal,NULL,eligible.text FROM eligible
  ON CONFLICT (alert_id,ordinal) DO NOTHING`, [accountId, pair.id, pair.userId, serializedAlertText, alertBatchSize]);
  admit?.();
}
