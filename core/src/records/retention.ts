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
        OR (a.type='call_failed' AND a.state='acked'))
      AND NOT EXISTS (SELECT 1 FROM sms_received_quarantine q WHERE q.alert_id=a.id)`,
  // Settled SMS notifications are not kept. Alert notifications stay while their alert exists,
  // because the next reminder is ordered after the previous accepted one.
  `DELETE FROM telegram_notification WHERE kind='sms' AND state IN ('accepted','failed','unknown','suppressed')`,
  `DELETE FROM telegram_pairing_reply WHERE state IN ('sent','failed','unknown')`,
  `DELETE FROM telegram_sms_reply WHERE state IN ('sent','failed','unknown')`,
];

export async function sweepRetention(pool: Pick<pg.Pool, 'query'>, assertAdmission: () => void = () => {}): Promise<void> {
  for (const sql of retentionStatements) {
    assertAdmission();
    await pool.query(sql);
  }
}
