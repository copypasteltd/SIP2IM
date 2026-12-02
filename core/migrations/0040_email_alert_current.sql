-- D08: a single fixed current delivery state on the original active alert episode.
-- Only an INSERT can capture an initial intent; existing rows and conflict UPDATEs are not backfilled.
ALTER TABLE alert ADD COLUMN email_result jsonb;
ALTER TABLE alert ADD CONSTRAINT alert_email_result_valid CHECK (valid_email_forward_result(email_result) IS TRUE);
CREATE INDEX alert_email_current ON alert(id) WHERE state='open' AND email_result IS NOT NULL;
CREATE FUNCTION prepare_new_alert_email() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c email_configuration%ROWTYPE;
BEGIN
  IF NEW.state<>'open' OR NEW.email_result IS NOT NULL THEN RETURN NEW; END IF;
  -- Snapshot only, no config lock after the alert lock. Claim/handoff recheck the original scope.
  SELECT * INTO c FROM email_configuration WHERE id=true;
  IF NOT FOUND OR c.config->'enabled'<>'true'::jsonb OR c.config->'alertsEnabled'<>'true'::jsonb
    OR NEW.severity NOT IN ('warning','critical')
    OR (c.config->'alerts'->>'minSeverity'='critical' AND NEW.severity<>'critical') THEN RETURN NEW; END IF;
  UPDATE alert SET email_result=jsonb_build_object(
    'schemaVersion',1,'state','prepared','scope',jsonb_build_object('installationId',c.installation_id,'epoch',c.epoch,'revision',c.revision),
    'attemptId',NULL,'reason','READY','stage','admission','settledAt',NULL,
    'createdAt',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    WHERE id=NEW.id AND state='open' AND email_result IS NULL;
  RETURN NEW;
END;
$$;
CREATE TRIGGER alert_email_on_insert AFTER INSERT ON alert FOR EACH ROW EXECUTE FUNCTION prepare_new_alert_email();
