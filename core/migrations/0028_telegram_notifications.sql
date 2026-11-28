-- A historical/default true setting is not consent to export SMS. Do not backfill an epoch.
ALTER TABLE setting ADD COLUMN telegram_forward_epoch uuid, ADD COLUMN telegram_forward_since timestamptz;
ALTER TABLE setting ADD CHECK ((telegram_forward_epoch IS NULL) = (telegram_forward_since IS NULL));
ALTER TABLE setting ADD CHECK (telegram_forward_epoch IS NULL OR (key='sms_forward' AND value='true'::jsonb));

CREATE FUNCTION set_telegram_sms_forward_epoch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.key='sms_forward' AND NEW.value='true'::jsonb THEN
    IF TG_OP='INSERT' THEN
      NEW.telegram_forward_epoch:=gen_random_uuid();
      NEW.telegram_forward_since:=clock_timestamp();
    ELSIF OLD.value IS DISTINCT FROM NEW.value OR OLD.key IS DISTINCT FROM NEW.key THEN
      NEW.telegram_forward_epoch:=gen_random_uuid();
      NEW.telegram_forward_since:=clock_timestamp();
    ELSE
      NEW.telegram_forward_epoch:=OLD.telegram_forward_epoch;
      NEW.telegram_forward_since:=OLD.telegram_forward_since;
    END IF;
  ELSE
    NEW.telegram_forward_epoch:=NULL;
    NEW.telegram_forward_since:=NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER telegram_sms_forward_epoch BEFORE INSERT OR UPDATE OF key,value ON setting
FOR EACH ROW EXECUTE FUNCTION set_telegram_sms_forward_epoch();

CREATE TABLE telegram_notification (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('sms','alert')),
  account_id text NOT NULL CHECK (account_id ~ '^[1-9][0-9]{0,18}$'),
  -- Snapshot only: an implicit foreign-key lock here would reverse the SMS ingress lock order.
  paired_user_id text NOT NULL,
  sms_message_id text REFERENCES sms_message(id),
  alert_id text REFERENCES alert(id),
  ordinal int NOT NULL DEFAULT 1 CHECK (ordinal >= 1),
  policy_epoch uuid,
  text text,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','accepted','failed','unknown','suppressed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  claimed_at timestamptz,
  settled_at timestamptz,
  UNIQUE (sms_message_id),
  UNIQUE (alert_id,ordinal),
  CHECK ((kind='sms' AND sms_message_id IS NOT NULL AND alert_id IS NULL AND ordinal=1 AND policy_epoch IS NOT NULL AND text IS NULL)
      OR (kind='alert' AND sms_message_id IS NULL AND alert_id IS NOT NULL AND policy_epoch IS NULL AND text IS NOT NULL AND length(text) BETWEEN 1 AND 512)),
  CHECK (state<>'pending' OR claimed_at IS NULL),
  CHECK (state NOT IN ('sending','accepted','failed','unknown') OR claimed_at IS NOT NULL),
  CHECK ((state IN ('pending','sending')) = (settled_at IS NULL))
);
CREATE INDEX telegram_notification_pending ON telegram_notification(account_id,kind,id) WHERE state='pending';
CREATE INDEX telegram_notification_sending ON telegram_notification(id) WHERE state='sending';
CREATE INDEX telegram_notification_pending_cleanup ON telegram_notification(id) WHERE state='pending';
