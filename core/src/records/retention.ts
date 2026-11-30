import type pg from 'pg';

/**
 * D08 retention: keep only the five record kinds and current operating state.
 * Every statement deletes rows that are no longer current; none of them can
 * cause an external action to repeat.
 */
export const RESOLVED_ALERT_GRACE = "interval '10 minutes'";

export const retentionStatements: readonly string[] = [
  // Resolved alerts stay briefly so late evidence for the same episode is still ordered, then go.
  // Acknowledged call failures are one-shot; their call record keeps failure_alerted.
  `DELETE FROM alert a
    WHERE ((a.resolved_at IS NOT NULL AND a.resolved_at < clock_timestamp() - ${RESOLVED_ALERT_GRACE})
        OR (a.type='call_failed' AND a.state='acked'))`,
  // Settled SMS notifications are not kept. Alert notifications stay while their alert exists,
  // because the next reminder is ordered after the previous accepted one.
  `DELETE FROM telegram_notification WHERE kind='sms' AND state IN ('accepted','failed','unknown','suppressed')`,
  `DELETE FROM telegram_pairing_reply WHERE state IN ('sent','failed','unknown')`,
  `DELETE FROM telegram_sms_reply WHERE state IN ('sent','failed','unknown')`,
  // Pairing keeps only the current pair, unused codes and the lockout window.
  `DELETE FROM pairing_attempt WHERE ts < clock_timestamp() - interval '1 hour'`,
  `DELETE FROM pairing_code WHERE used_at IS NOT NULL OR expires_at < clock_timestamp() - interval '10 minutes'`,
  // A revoked pair still referenced by a command (part of the sent-SMS/outgoing-call record) stays.
  `DELETE FROM paired_user p WHERE p.revoked_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM outbound_request r WHERE r.paired_user_id=p.id)`,
  // Device events older than the two-hour replay window can no longer be accepted, so their
  // dedupe rows are no longer needed; their effects live in the SMS and call records.
  `DELETE FROM device_event e WHERE e.received_at < clock_timestamp() - interval '3 hours'`,
  // Call events are kept only while a call can still be reconciled; the session and legs stay.
  `DELETE FROM call_event e USING call_session s WHERE s.id=e.session_id
    AND s.ended_at IS NOT NULL AND s.ended_at < clock_timestamp() - interval '1 hour' AND s.state <> 'unknown'`,
  // Platform message receipts are only replay guards: a command is accepted within 10 minutes and
  // a pairing lockout lasts 30, so a completed receipt older than an hour protects nothing (T1.4).
  `DELETE FROM platform_inbox_v1 WHERE state='completed' AND completed_at < clock_timestamp() - interval '1 hour'`,
  `DELETE FROM platform_inbox WHERE received_at < clock_timestamp() - interval '1 hour'`,
  `DELETE FROM platform_message WHERE ts < clock_timestamp() - interval '1 hour'`,
  // Login recovery rows only let a retried request read its outcome back (T1.8).
  `DELETE FROM platform_login_recovery_audit WHERE recovered_at < clock_timestamp() - interval '1 hour'`,
];

export async function sweepRetention(pool: Pick<pg.Pool, 'query'>, assertAdmission: () => void = () => {}): Promise<void> {
  for (const sql of retentionStatements) {
    assertAdmission();
    await pool.query(sql);
  }
}
