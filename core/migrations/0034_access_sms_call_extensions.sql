-- SIP / SMPP access on the five record kinds (docs/20261201 §8).
-- API tasks use origin 'api' with origin_ref = access account id. A scheduled task (D21) is stored
-- with created_at = scheduled time, so the existing FIFO order and 24-hour expiry count from then.
ALTER TABLE sms_task DROP CONSTRAINT IF EXISTS sms_task_origin_check;
ALTER TABLE sms_task ADD CONSTRAINT sms_task_origin_check CHECK (origin IN ('admin','command','api'));
ALTER TABLE sms_task ADD COLUMN scheduled boolean NOT NULL DEFAULT false;
ALTER TABLE sms_task ADD COLUMN expires_at timestamptz;
ALTER TABLE sms_task ADD COLUMN delivery_report boolean NOT NULL DEFAULT false;
CREATE INDEX sms_task_api_ref ON sms_task(origin_ref) WHERE origin='api';

ALTER TABLE call_session DROP CONSTRAINT IF EXISTS call_session_kind_check;
ALTER TABLE call_session ADD CONSTRAINT call_session_kind_check CHECK (kind IN ('web_out','platform_in','platform_out','sip_in','sip_out'));
ALTER TABLE call_session ADD COLUMN api_account_id text;
ALTER TABLE call_session ADD COLUMN recording_path text;
ALTER TABLE call_session ADD COLUMN recording_bytes bigint;
ALTER TABLE call_session ADD COLUMN recording_complete boolean;
ALTER TABLE call_session ADD COLUMN recording_deleted_at timestamptz;
CREATE INDEX call_session_recording ON call_session(started_at DESC) WHERE recording_path IS NOT NULL;

ALTER TABLE call_leg DROP CONSTRAINT IF EXISTS call_leg_type_check;
ALTER TABLE call_leg ADD CONSTRAINT call_leg_type_check CHECK (type IN ('cellular','platform','browser','sip'));
