-- Existing Telegram and QQ entries keep a NULL account_id; no authority is inferred.
ALTER TABLE pairing_code ADD COLUMN account_id text CHECK (
  account_id IS NULL OR (platform='telegram' AND account_id ~ '^[1-9][0-9]{0,18}$')
);
CREATE UNIQUE INDEX pairing_code_account_unused ON pairing_code(platform, account_id)
  WHERE account_id IS NOT NULL AND used_at IS NULL;
ALTER TABLE paired_user ADD COLUMN account_id text CHECK (
  account_id IS NULL OR (platform='telegram' AND account_id ~ '^[1-9][0-9]{0,18}$')
);

-- This path records only completed decisions. It never takes an inbox lease.
-- lock_started is the fifth failure; locked is a later blocked command, not a new failure.
ALTER TABLE platform_inbox_v1 ADD COLUMN telegram_pairing_result text CHECK (
  telegram_pairing_result IS NULL OR
  (platform='telegram' AND peer_type='user' AND state='completed'
    AND telegram_pairing_result IN ('paired','invalid','lock_started','locked'))
);
CREATE INDEX inbox_telegram_pairing_failure ON platform_inbox_v1(account_id, peer_id, completed_at DESC)
  WHERE platform='telegram' AND peer_type='user' AND namespace='server'
    AND telegram_pairing_result IN ('invalid','lock_started');

CREATE TABLE telegram_pairing_reply (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id text NOT NULL CHECK (account_id ~ '^[1-9][0-9]{0,18}$'),
  user_id text NOT NULL CHECK (user_id ~ '^[1-9][0-9]{0,18}$'),
  text text NOT NULL CHECK (length(text) BETWEEN 1 AND 512),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','sent','failed','unknown')),
  claimed_at timestamptz,
  settled_at timestamptz,
  CHECK ((state='pending') = (claimed_at IS NULL)),
  CHECK ((state IN ('pending','sending')) = (settled_at IS NULL))
);
CREATE INDEX telegram_pairing_reply_pending ON telegram_pairing_reply(account_id, id) WHERE state='pending';
CREATE INDEX telegram_pairing_reply_sending ON telegram_pairing_reply(id) WHERE state='sending';
