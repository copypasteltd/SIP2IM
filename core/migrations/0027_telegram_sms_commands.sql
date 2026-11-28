-- Existing rows stay unscoped. They cannot authorize a Telegram SMS or its feedback.
ALTER TABLE outbound_request ADD COLUMN telegram_account_id text CHECK (
  telegram_account_id IS NULL OR
  (platform='telegram' AND kind='sms' AND telegram_account_id ~ '^[1-9][0-9]{0,18}$')
);

CREATE INDEX outbound_request_telegram_sms_active
  ON outbound_request(telegram_account_id,paired_user_id,created_at DESC,id DESC)
  WHERE telegram_account_id IS NOT NULL;
CREATE INDEX outbound_request_telegram_sms_task
  ON outbound_request(sms_task_id) WHERE telegram_account_id IS NOT NULL AND sms_task_id IS NOT NULL;

CREATE TABLE telegram_sms_reply (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id text NOT NULL REFERENCES outbound_request(id),
  stage text NOT NULL CHECK (stage IN ('queued','rejected','sent','delivered','failed','unknown')),
  text text NOT NULL CHECK (length(text) BETWEEN 1 AND 512),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','sent','failed','unknown')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  claimed_at timestamptz,
  settled_at timestamptz,
  UNIQUE (request_id,stage),
  CHECK ((state='pending') = (claimed_at IS NULL)),
  CHECK ((state IN ('pending','sending')) = (settled_at IS NULL))
);
CREATE INDEX telegram_sms_reply_pending ON telegram_sms_reply(id,request_id) WHERE state='pending';
CREATE INDEX telegram_sms_reply_sending ON telegram_sms_reply(id) WHERE state='sending';
