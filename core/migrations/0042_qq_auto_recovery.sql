-- One fixed current failure fingerprint per QQ channel, not an action history.
-- This marker prevents repeated automatic worker resets across Core reconnect/restart.
ALTER TABLE channel ADD COLUMN qq_auto_recovery_key text;
ALTER TABLE channel ADD CONSTRAINT channel_qq_auto_recovery_key_check CHECK ((
 qq_auto_recovery_key IS NULL OR
 (platform='qq' AND qq_auto_recovery_key ~ '^[0-9a-f]{64}$')
) IS TRUE);
