-- No fresh authority is inferred for a level recorded before this migration.
ALTER TABLE device ADD COLUMN capability_observed_at timestamptz;

-- Repair invalid defaults without assigning a replacement device or SIM.
UPDATE device AS d SET default_sim_id=NULL, updated_at=now()
 WHERE d.default_sim_id IS NOT NULL
   AND (d.revoked_at IS NOT NULL OR NOT EXISTS (
     SELECT 1 FROM sim AS s WHERE s.id=d.default_sim_id AND s.device_id=d.id AND s.retired_at IS NULL
   ));

UPDATE setting AS st SET value='null'::jsonb, updated_at=now()
 WHERE st.key='default_device_id' AND st.value<>'null'::jsonb
   AND NOT EXISTS (SELECT 1 FROM device AS d WHERE d.revoked_at IS NULL AND st.value=to_jsonb(d.id));

CREATE INDEX audit_log_action_page ON audit_log(action,ts DESC,id DESC);
CREATE INDEX audit_log_target_type_page ON audit_log(target_type,ts DESC,id DESC) WHERE target_type IS NOT NULL;
CREATE INDEX audit_log_target_page ON audit_log(target_id,ts DESC,id DESC) WHERE target_id IS NOT NULL;
CREATE INDEX paired_user_admin_history ON paired_user(platform,paired_at DESC,id DESC);
CREATE INDEX alert_admin_page ON alert(first_at DESC,id DESC);
CREATE INDEX alert_admin_state_page ON alert(state,first_at DESC,id DESC);
CREATE INDEX outbound_request_admin_page ON outbound_request(created_at DESC,id DESC);
CREATE INDEX outbound_request_admin_platform_page ON outbound_request(platform,created_at DESC,id DESC);
CREATE INDEX outbound_request_admin_kind_page ON outbound_request(kind,created_at DESC,id DESC);
