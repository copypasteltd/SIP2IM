-- D08: two fixed projections on the original received-SMS row; no ledger, body copy or backfill.
-- NULL is unobserved, NOT pending. No migration discovers or schedules old SMS/notifications.
CREATE FUNCTION valid_sms_forward_result(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  s jsonb; b jsonb; k text;
BEGIN
  IF v IS NULL THEN RETURN true; END IF;
  IF jsonb_typeof(v)<>'object' OR octet_length(v::text)>2048 THEN RETURN false; END IF;
  IF NOT (v ?& ARRAY['schemaVersion','state','scope','attemptId','reason','stage','settledAt','noRetry'])
    OR (v - ARRAY['schemaVersion','state','scope','attemptId','reason','stage','settledAt','noRetry'])<>'{}'::jsonb
    OR v->'schemaVersion'<>'1'::jsonb OR v->'noRetry'<>'true'::jsonb THEN RETURN false; END IF;
  IF jsonb_typeof(v->'state')<>'string' OR v->>'state' NOT IN
    ('not_observed','suppressed','rejected','unknown','accepted','prepared','handoff') THEN RETURN false; END IF;
  IF v->'reason'<>'null'::jsonb AND (jsonb_typeof(v->'reason')<>'string' OR v->>'reason' NOT IN
    ('disabled','not_paired','not_ready','identity_changed','ownership_lost','reauth_required','auth_failed',
     'unsupported','upstream_rejected','transport_unknown','commit_unknown','interrupted_before_handoff',
     'interrupted_after_handoff','accepted','unknown')) THEN RETURN false; END IF;
  IF v->'stage'<>'null'::jsonb AND (jsonb_typeof(v->'stage')<>'string' OR v->>'stage' NOT IN
    ('admission','handoff','settled','recovery')) THEN RETURN false; END IF;
  IF v->'attemptId'<>'null'::jsonb AND (jsonb_typeof(v->'attemptId')<>'string' OR v->>'attemptId' !~*
    '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') THEN RETURN false; END IF;
  IF v->'settledAt'<>'null'::jsonb AND (jsonb_typeof(v->'settledAt')<>'string' OR length(v->>'settledAt')>64
    OR v->>'settledAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+]00(:00)?)$') THEN RETURN false; END IF;
  IF v->>'state' IN ('prepared','handoff') AND v->'settledAt'<>'null'::jsonb THEN RETURN false; END IF;
  IF v->>'state'='handoff' AND v->'attemptId'='null'::jsonb THEN RETURN false; END IF;
  IF v->>'state' IN ('suppressed','rejected','unknown','accepted') AND v->'settledAt'='null'::jsonb THEN RETURN false; END IF;
  IF v->'settledAt'<>'null'::jsonb AND NOT isfinite((v->>'settledAt')::timestamptz) THEN RETURN false; END IF;
  s:=v->'scope';
  IF s='null'::jsonb THEN RETURN v->>'state' NOT IN ('prepared','handoff','accepted','rejected'); END IF;
  IF jsonb_typeof(s)<>'object' THEN RETURN false; END IF;
  IF NOT (s ?& ARRAY['accountId','authEpoch','scope','pairId','policyRevision'])
    OR (s - ARRAY['accountId','authEpoch','scope','pairId','policyRevision'])<>'{}'::jsonb THEN RETURN false; END IF;
  FOREACH k IN ARRAY ARRAY['accountId','pairId'] LOOP
    IF s->k<>'null'::jsonb AND (jsonb_typeof(s->k)<>'string' OR length(s->>k) NOT BETWEEN 1 AND 256
      OR s->>k ~ '[[:cntrl:]]') THEN RETURN false; END IF;
  END LOOP;
  IF s->'accountId'='null'::jsonb THEN RETURN false; END IF;
  IF s->'authEpoch'<>'null'::jsonb AND (jsonb_typeof(s->'authEpoch')<>'string' OR s->>'authEpoch' !~*
    '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') THEN RETURN false; END IF;
  IF s->'policyRevision'<>'null'::jsonb AND (jsonb_typeof(s->'policyRevision')<>'string'
    OR length(s->>'policyRevision')>64 OR s->>'policyRevision' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+]00(:00)?)$') THEN RETURN false; END IF;
  IF s->'policyRevision'<>'null'::jsonb AND NOT isfinite((s->>'policyRevision')::timestamptz) THEN RETURN false; END IF;
  b:=s->'scope';
  IF b='null'::jsonb THEN RETURN s->'authEpoch'='null'::jsonb; END IF;
  IF jsonb_typeof(b)<>'object' THEN RETURN false; END IF;
  IF NOT (b ?& ARRAY['instanceId','connectionId','accountId','authEpoch'])
    OR (b - ARRAY['instanceId','connectionId','accountId','authEpoch'])<>'{}'::jsonb
    OR b->'accountId'<>s->'accountId' OR b->'authEpoch'<>s->'authEpoch' THEN RETURN false; END IF;
  FOREACH k IN ARRAY ARRAY['instanceId','connectionId','authEpoch'] LOOP
    IF jsonb_typeof(b->k)<>'string' OR b->>k !~*
      '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RETURN false;
END;
$$;
ALTER TABLE sms_message ADD COLUMN qq_forward_result jsonb, ADD COLUMN telegram_forward_result jsonb;
ALTER TABLE sms_message ADD CONSTRAINT sms_message_qq_forward_result_valid
  CHECK ((qq_forward_result IS NULL OR direction='in') AND valid_sms_forward_result(qq_forward_result));
ALTER TABLE sms_message ADD CONSTRAINT sms_message_telegram_forward_result_valid
  CHECK ((telegram_forward_result IS NULL OR direction='in') AND valid_sms_forward_result(telegram_forward_result));
CREATE INDEX sms_message_qq_forward_inflight ON sms_message(id)
  WHERE qq_forward_result->>'state' IN ('prepared','handoff');
