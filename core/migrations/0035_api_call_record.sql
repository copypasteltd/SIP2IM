-- SIP / SMPP call records (D15): every send, query, dial, answer, connection and authentication.
-- Kept for access_setting.record_retention_days, then deleted by the retention sweep.
CREATE TABLE api_call_record (
  id text PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  account_id text,
  account_name text,
  attempted_login text CHECK (attempted_login IS NULL OR length(attempted_login) <= 64),
  protocol text NOT NULL CHECK (protocol IN ('smpp','sip')),
  operation text NOT NULL CHECK (length(operation) BETWEEN 1 AND 32),
  direction text NOT NULL CHECK (direction IN ('in','out')),
  source_ip text,
  source_port integer,
  peer_number text,
  sim_id text,
  result text NOT NULL CHECK (result IN ('ok','error')),
  result_code text,
  sms_task_id text,
  sms_message_id text,
  call_session_id text,
  duration_ms integer,
  detail text CHECK (detail IS NULL OR length(detail) <= 300)
);
CREATE INDEX api_call_record_time ON api_call_record(occurred_at DESC, id DESC);
CREATE INDEX api_call_record_account ON api_call_record(account_id, occurred_at DESC);
