-- External SIP / SMPP access accounts (docs/20261201SIP-SMPP接口接入适配方案.md §5, D17).
-- Current configuration only; call records live in api_call_record (D15).
CREATE TABLE api_account (
  id text PRIMARY KEY,
  name text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 64),
  enabled boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  note text CHECK (note IS NULL OR length(note) <= 500),
  perm_sms_send boolean NOT NULL DEFAULT false,
  perm_sms_receive boolean NOT NULL DEFAULT false,
  perm_call_out boolean NOT NULL DEFAULT false,
  perm_call_in boolean NOT NULL DEFAULT false,
  perm_sip_message boolean NOT NULL DEFAULT false,
  all_sims boolean NOT NULL DEFAULT true,
  default_sim_id text REFERENCES sim(id) ON DELETE SET NULL,
  long_sms_mode text NOT NULL DEFAULT 'udh' CHECK (long_sms_mode IN ('udh','payload')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One credential per protocol. SMPP keeps an Argon2id hash; SIP keeps only the digest HA1.
CREATE TABLE api_credential (
  account_id text NOT NULL REFERENCES api_account(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('smpp','sip')),
  login text NOT NULL CHECK (login ~ '^[A-Za-z0-9_.-]{1,32}$'),
  secret_hash text,
  sip_ha1 text CHECK (sip_ha1 IS NULL OR sip_ha1 ~ '^[0-9a-f]{32}$'),
  sip_realm text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, kind),
  UNIQUE (kind, login),
  CHECK ((kind='smpp' AND secret_hash IS NOT NULL AND length(login) <= 16) OR (kind='sip' AND sip_ha1 IS NOT NULL AND sip_realm IS NOT NULL))
);

-- SIMs an account may use when all_sims is false.
CREATE TABLE api_account_sim (
  account_id text NOT NULL REFERENCES api_account(id) ON DELETE CASCADE,
  sim_id text NOT NULL REFERENCES sim(id) ON DELETE CASCADE,
  PRIMARY KEY (account_id, sim_id)
);

-- Optional source address allow list (N3): empty means unrestricted.
CREATE TABLE api_ip_allow (
  account_id text NOT NULL REFERENCES api_account(id) ON DELETE CASCADE,
  cidr text NOT NULL CHECK (length(cidr) <= 64),
  PRIMARY KEY (account_id, cidr)
);

-- Per-SIM inbound call target (C5): NULL keeps the voice platform.
CREATE TABLE api_route (
  sim_id text PRIMARY KEY REFERENCES sim(id) ON DELETE CASCADE,
  call_target_account_id text REFERENCES api_account(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Access settings, kept apart from the strict console settings table.
CREATE TABLE access_setting (
  key text PRIMARY KEY CHECK (key IN ('sms_queue_limit','record_retention_days','recording_enabled')),
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO access_setting(key, value) VALUES
  ('sms_queue_limit', '10'),
  ('record_retention_days', '90'),
  ('recording_enabled', 'false');
