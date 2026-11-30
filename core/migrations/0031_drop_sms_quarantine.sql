-- D08: inbound SMS is never quarantined. Unstorable text is normalised and stored as an ordinary
-- received-SMS record, so the custody tables and their access history are removed.
DROP TABLE IF EXISTS sms_received_quarantine_access;
DROP TABLE IF EXISTS sms_received_quarantine CASCADE;
DROP FUNCTION IF EXISTS check_sms_received_quarantine_links() CASCADE;
DROP FUNCTION IF EXISTS reject_sms_received_quarantine_mutation() CASCADE;
DELETE FROM alert WHERE type='sms_receive_quarantined';
