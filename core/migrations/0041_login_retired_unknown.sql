-- Explicit transport retirement is not ACK, authentication success or confirmed nonexecution.
-- This migration never updates/retires/releases any operation or authentication latch.
ALTER TABLE platform_login_operation DROP CONSTRAINT platform_login_terminal_evidence_check;
ALTER TABLE platform_login_operation ADD CONSTRAINT platform_login_terminal_evidence_check CHECK ((
 (terminal_outcome IS NULL AND terminal_at IS NULL) OR
 (terminal_outcome IS NOT NULL AND terminal_at IS NOT NULL AND isfinite(terminal_at)
  AND terminal_outcome IN ('ack','offline','invalid','retired_unknown'))
) IS TRUE);
ALTER TABLE platform_login_recovery_audit DROP CONSTRAINT platform_login_recovery_audit_terminal_outcome_check;
ALTER TABLE platform_login_recovery_audit ADD CONSTRAINT platform_login_recovery_audit_terminal_outcome_check
 CHECK ((terminal_outcome IN ('ack','offline','invalid','retired_unknown')) IS TRUE);
