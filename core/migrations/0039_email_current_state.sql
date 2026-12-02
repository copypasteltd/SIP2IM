-- D08: current singleton configuration/mailbox state and original SMS projections only.
-- No received-mail archive, delivery ledger, message copy, historical backfill or network action.
CREATE FUNCTION email_json_keys(v jsonb, keys text[]) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF jsonb_typeof(v) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
  RETURN (v ?& keys AND (v-keys)='{}'::jsonb) IS TRUE;
END;
$$;
CREATE FUNCTION email_uuid(v text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(v ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',false)
$$;
CREATE FUNCTION email_reason(v text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(v IN ('DISABLED','NOT_CONFIGURED','CONFIG_CHANGED','OWNERSHIP_LOST','AUTH_FAILED','TLS_FAILED',
    'TRANSPORT_ERROR','PROTOCOL_ERROR','DEADLINE_EXCEEDED','UPSTREAM_REJECTED','UPSTREAM_ACCEPTED','UNKNOWN_RESULT',
    'INTERRUPTED_BEFORE_HANDOFF','INTERRUPTED_AFTER_HANDOFF','COMMIT_UNKNOWN','UIDL_REQUIRED','MAILBOX_LIMIT',
    'MAILBOX_INVALID','BASELINE_REQUIRED','COMMAND_REJECTED','READY','NOT_OBSERVED'),false)
$$;
CREATE FUNCTION email_safe_text(v jsonb, max_chars integer) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(jsonb_typeof(v)='string' AND length(v#>>'{}')<=max_chars AND (v#>>'{}') !~ '[[:cntrl:]]',false)
$$;
CREATE FUNCTION email_address(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $func$
  SELECT COALESCE(email_safe_text(v,254) AND (v#>>'{}') ~
    $re$^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$$re$,false)
$func$;
CREATE FUNCTION email_iso(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF jsonb_typeof(v) IS DISTINCT FROM 'string' OR (v#>>'{}') !~
    '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$' THEN RETURN false; END IF;
  RETURN isfinite((v#>>'{}')::timestamptz);
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RETURN false;
END;
$$;
CREATE FUNCTION valid_email_intent(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF NOT email_json_keys(v,ARRAY['installationId','epoch','revision']) THEN RETURN false; END IF;
  IF jsonb_typeof(v->'revision') IS DISTINCT FROM 'number' OR v->>'revision' !~ '^[0-9]+$' THEN RETURN false; END IF;
  RETURN (jsonb_typeof(v->'installationId')='string' AND email_uuid(v->>'installationId')
    AND jsonb_typeof(v->'epoch')='string' AND email_uuid(v->>'epoch')
    AND (v->>'revision')::numeric BETWEEN 0 AND 9007199254740991) IS TRUE;
END;
$$;
CREATE FUNCTION valid_email_config(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE s jsonb; p jsonb; a jsonb; x jsonb; k text;
BEGIN
  IF NOT email_json_keys(v,ARRAY['enabled','smsForwardEnabled','smsCommandsEnabled','alertsEnabled','smtp','pop3','alerts'])
    OR octet_length(v::text)>32768 THEN RETURN false; END IF;
  FOREACH k IN ARRAY ARRAY['enabled','smsForwardEnabled','smsCommandsEnabled','alertsEnabled'] LOOP
    IF jsonb_typeof(v->k) IS DISTINCT FROM 'boolean' THEN RETURN false; END IF;
  END LOOP;
  s:=v->'smtp'; p:=v->'pop3'; a:=v->'alerts';
  IF NOT email_json_keys(s,ARRAY['host','port','security','username','from','recipients'])
    OR NOT email_json_keys(p,ARRAY['host','port','security','username','mailboxAddress','allowedSenders','pollIntervalSec'])
    OR NOT email_json_keys(a,ARRAY['minSeverity','reminderIntervalSec']) THEN RETURN false; END IF;
  FOREACH x IN ARRAY ARRAY[s,p] LOOP
    IF NOT email_safe_text(x->'host',253) OR (x->>'host') ~ '[[:space:]/@?#]' OR (x->>'host') LIKE '%://%'
      OR NOT email_safe_text(x->'username',256) OR jsonb_typeof(x->'security') IS DISTINCT FROM 'string'
      OR (x->>'security') NOT IN ('tls','starttls') OR jsonb_typeof(x->'port') IS DISTINCT FROM 'number'
      OR (x->>'port') !~ '^[0-9]+$' THEN RETURN false; END IF;
    IF (x->>'port')::numeric NOT BETWEEN 1 AND 65535 THEN RETURN false; END IF;
  END LOOP;
  IF NOT email_safe_text(s->'from',254) OR (s->>'from'<>'' AND NOT email_address(s->'from'))
    OR NOT email_safe_text(p->'mailboxAddress',254) OR (p->>'mailboxAddress'<>'' AND NOT email_address(p->'mailboxAddress'))
    OR jsonb_typeof(s->'recipients') IS DISTINCT FROM 'array' OR jsonb_typeof(p->'allowedSenders') IS DISTINCT FROM 'array'
    THEN RETURN false; END IF;
  IF jsonb_array_length(s->'recipients')>8 OR jsonb_array_length(p->'allowedSenders')>32 THEN RETURN false; END IF;
  FOR x IN SELECT value FROM jsonb_array_elements(s->'recipients') UNION ALL SELECT value FROM jsonb_array_elements(p->'allowedSenders') LOOP
    IF NOT email_address(x) THEN RETURN false; END IF;
  END LOOP;
  IF jsonb_typeof(p->'pollIntervalSec') IS DISTINCT FROM 'number' OR p->>'pollIntervalSec' !~ '^[0-9]+$'
    OR jsonb_typeof(a->'reminderIntervalSec') IS DISTINCT FROM 'number' OR a->>'reminderIntervalSec' !~ '^[0-9]+$'
    OR jsonb_typeof(a->'minSeverity') IS DISTINCT FROM 'string' OR a->>'minSeverity' NOT IN ('warning','critical') THEN RETURN false; END IF;
  IF (p->>'pollIntervalSec')::numeric NOT BETWEEN 30 AND 3600 OR (a->>'reminderIntervalSec')::numeric NOT BETWEEN 300 AND 86400 THEN RETURN false; END IF;
  IF v->'enabled'='true'::jsonb AND (v->'smsForwardEnabled'='true'::jsonb OR v->'alertsEnabled'='true'::jsonb)
    AND (s->>'host'='' OR s->>'from'='' OR jsonb_array_length(s->'recipients')=0) THEN RETURN false; END IF;
  IF v->'enabled'='true'::jsonb AND v->'smsCommandsEnabled'='true'::jsonb
    AND (p->>'host'='' OR p->>'username'='' OR p->>'mailboxAddress'='' OR jsonb_array_length(p->'allowedSenders')=0) THEN RETURN false; END IF;
  RETURN true;
END;
$$;
CREATE FUNCTION valid_email_secrets(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE k text;
BEGIN
  IF NOT email_json_keys(v,ARRAY['smtpPassword','pop3Password','commandKey']) OR octet_length(v::text)>65536 THEN RETURN false; END IF;
  FOREACH k IN ARRAY ARRAY['smtpPassword','pop3Password'] LOOP
    IF v->k<>'null'::jsonb AND (NOT email_safe_text(v->k,4096) OR length(v->>k)<1) THEN RETURN false; END IF;
  END LOOP;
  RETURN (v->'commandKey'='null'::jsonb OR (jsonb_typeof(v->'commandKey')='string' AND v->>'commandKey' ~ '^[A-Za-z0-9_-]{43}$')) IS TRUE;
END;
$$;
CREATE FUNCTION valid_email_health(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE k text; x jsonb;
BEGIN
  IF NOT email_json_keys(v,ARRAY['smtp','pop3','mailbox','delivery']) OR octet_length(v::text)>2048
    OR v->'delivery' IS DISTINCT FROM '"unobserved"'::jsonb THEN RETURN false; END IF;
  FOREACH k IN ARRAY ARRAY['smtp','pop3','mailbox'] LOOP
    x:=v->k;
    IF NOT email_json_keys(x,ARRAY['state','reason','observedAt']) OR jsonb_typeof(x->'state') IS DISTINCT FROM 'string'
      OR jsonb_typeof(x->'reason') IS DISTINCT FROM 'string' OR NOT email_reason(x->>'reason') THEN RETURN false; END IF;
    IF k='mailbox' THEN
      IF x->>'state' NOT IN ('uninitialized','ready','blocked') THEN RETURN false; END IF;
    ELSIF x->>'state' NOT IN ('disabled','unknown','ready','auth_failed','tls_failed','unavailable') THEN RETURN false;
    END IF;
    IF x->'observedAt'<>'null'::jsonb THEN
      IF jsonb_typeof(x->'observedAt') IS DISTINCT FROM 'number' OR x->>'observedAt' !~ '^[0-9]+$' THEN RETURN false; END IF;
      IF (x->>'observedAt')::numeric NOT BETWEEN 0 AND 9007199254740991 THEN RETURN false; END IF;
    END IF;
  END LOOP;
  RETURN true;
END;
$$;
CREATE TABLE email_configuration (
  id boolean PRIMARY KEY DEFAULT true CHECK (id IS TRUE),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision BETWEEN 0 AND 9007199254740991),
  installation_id uuid NOT NULL, epoch uuid NOT NULL, key_id uuid NOT NULL,
  config jsonb NOT NULL CHECK (valid_email_config(config) IS TRUE),
  secrets jsonb NOT NULL CHECK (valid_email_secrets(secrets) IS TRUE),
  health jsonb NOT NULL CHECK (valid_email_health(health) IS TRUE),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO email_configuration(id,revision,installation_id,epoch,key_id,config,secrets,health) VALUES (
  true,0,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
  '{"enabled":false,"smsForwardEnabled":false,"smsCommandsEnabled":false,"alertsEnabled":false,"smtp":{"host":"","port":465,"security":"tls","username":"","from":"","recipients":[]},"pop3":{"host":"","port":995,"security":"tls","username":"","mailboxAddress":"","allowedSenders":[],"pollIntervalSec":60},"alerts":{"minSeverity":"warning","reminderIntervalSec":1800}}',
  '{"smtpPassword":null,"pop3Password":null,"commandKey":null}',
  '{"smtp":{"state":"disabled","reason":"DISABLED","observedAt":null},"pop3":{"state":"disabled","reason":"DISABLED","observedAt":null},"mailbox":{"state":"uninitialized","reason":"BASELINE_REQUIRED","observedAt":null},"delivery":"unobserved"}'
);
CREATE FUNCTION valid_email_uidls(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE x jsonb; n integer;
BEGIN
  IF jsonb_typeof(v) IS DISTINCT FROM 'array' OR octet_length(v::text)>147456 THEN RETURN false; END IF;
  n:=jsonb_array_length(v); IF n>2048 THEN RETURN false; END IF;
  FOR x IN SELECT value FROM jsonb_array_elements(v) LOOP
    IF jsonb_typeof(x) IS DISTINCT FROM 'string' OR (x#>>'{}') !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
  END LOOP;
  RETURN (SELECT count(DISTINCT value)=n FROM jsonb_array_elements(v));
END;
$$;
CREATE TABLE email_mailbox_state (
  id boolean PRIMARY KEY DEFAULT true CHECK (id IS TRUE),
  epoch uuid NOT NULL, initialized boolean NOT NULL DEFAULT false,
  activated_at timestamptz, seen_uidls jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (valid_email_uidls(seen_uidls) IS TRUE),
  blocked_reason text CHECK (blocked_reason IS NULL OR email_reason(blocked_reason) IS TRUE),
  observed_at timestamptz,
  CHECK ((initialized AND activated_at IS NOT NULL AND isfinite(activated_at)) OR (NOT initialized AND activated_at IS NULL))
);
INSERT INTO email_mailbox_state(id,epoch) SELECT true,epoch FROM email_configuration WHERE id=true;
CREATE FUNCTION valid_email_forward_result(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF v IS NULL THEN RETURN true; END IF;
  IF NOT email_json_keys(v,ARRAY['schemaVersion','state','scope','attemptId','reason','stage','settledAt','createdAt'])
    OR octet_length(v::text)>2048 OR v->'schemaVersion' IS DISTINCT FROM '1'::jsonb
    OR jsonb_typeof(v->'state') IS DISTINCT FROM 'string' OR v->>'state' NOT IN ('prepared','handoff','accepted','rejected','unknown','suppressed')
    OR NOT valid_email_intent(v->'scope') OR jsonb_typeof(v->'reason') IS DISTINCT FROM 'string' OR NOT email_reason(v->>'reason')
    OR jsonb_typeof(v->'stage') IS DISTINCT FROM 'string' OR v->>'stage' NOT IN ('admission','handoff','settled','recovery')
    OR NOT email_iso(v->'createdAt') THEN RETURN false; END IF;
  IF v->'attemptId'<>'null'::jsonb AND (jsonb_typeof(v->'attemptId') IS DISTINCT FROM 'string' OR NOT email_uuid(v->>'attemptId')) THEN RETURN false; END IF;
  IF v->>'state' IN ('prepared','handoff') THEN
    IF v->'settledAt' IS DISTINCT FROM 'null'::jsonb THEN RETURN false; END IF;
  ELSIF NOT email_iso(v->'settledAt') THEN RETURN false;
  END IF;
  IF v->>'state' IN ('handoff','accepted','rejected','unknown') AND v->'attemptId'='null'::jsonb THEN RETURN false; END IF;
  RETURN true;
END;
$$;
ALTER TABLE sms_message ADD COLUMN email_forward_result jsonb;
ALTER TABLE sms_message ADD CONSTRAINT sms_message_email_forward_result_valid
  CHECK (((email_forward_result IS NULL OR direction='in') AND valid_email_forward_result(email_forward_result)) IS TRUE);
CREATE INDEX sms_message_email_forward_inflight ON sms_message(id)
  WHERE email_forward_result->>'state' IN ('prepared','handoff');
ALTER TABLE sms_task DROP CONSTRAINT sms_task_origin_check;
ALTER TABLE sms_task ADD CONSTRAINT sms_task_origin_check CHECK (origin IN ('admin','command','api','email'));
ALTER TABLE sms_task ADD COLUMN email_scope jsonb, ADD COLUMN email_request_id uuid, ADD COLUMN payload_hash text;
ALTER TABLE sms_task ADD CONSTRAINT sms_task_email_origin_valid CHECK ((
  (origin='email' AND valid_email_intent(email_scope) AND email_request_id IS NOT NULL
    AND payload_hash ~ '^[0-9a-f]{64}$' AND expires_at IS NOT NULL AND isfinite(expires_at)
    AND origin_ref=email_scope->>'installationId'
    AND idempotency_key='email:'||(email_scope->>'installationId')||':'||email_request_id::text)
  OR (origin<>'email' AND email_scope IS NULL AND email_request_id IS NULL AND payload_hash IS NULL)) IS TRUE);
CREATE UNIQUE INDEX sms_task_email_request ON sms_task((email_scope->>'installationId'),email_request_id) WHERE origin='email';
