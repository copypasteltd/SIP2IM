-- Current account state context for the console (D08: overwritten in place, not a log).
ALTER TABLE channel ADD COLUMN state_detail text CHECK (state_detail IS NULL OR length(state_detail) <= 300);
ALTER TABLE channel ADD COLUMN state_since timestamptz;
