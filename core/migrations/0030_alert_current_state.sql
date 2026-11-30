-- D08: alerts keep only their current state; resolved or acknowledged one-shot alerts are deleted.
-- The call record itself now carries whether a failure alert was raised, so deleting the alert
-- cannot cause a second alert for the same call.
ALTER TABLE call_session ADD COLUMN failure_alerted boolean NOT NULL DEFAULT false;
UPDATE call_session SET failure_alerted=true
  WHERE id IN (SELECT subject_id FROM alert WHERE type='call_failed' AND subject_type='call_session');

-- Notifications for a deleted alert are removed with it.
ALTER TABLE telegram_notification DROP CONSTRAINT IF EXISTS telegram_notification_alert_id_fkey;
ALTER TABLE telegram_notification ADD CONSTRAINT telegram_notification_alert_id_fkey
  FOREIGN KEY (alert_id) REFERENCES alert(id) ON DELETE CASCADE;
