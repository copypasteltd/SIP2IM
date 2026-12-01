-- deliver_sm records double as the push ledger: a message or receipt is pushed to an account once.
CREATE INDEX api_call_record_delivered_message ON api_call_record(account_id, sms_message_id) WHERE operation='deliver_sm' AND result='ok' AND sms_message_id IS NOT NULL;
CREATE INDEX api_call_record_delivered_task ON api_call_record(account_id, sms_task_id) WHERE operation='deliver_sm' AND result='ok' AND sms_task_id IS NOT NULL;
CREATE INDEX sms_message_inbound_recent ON sms_message(created_at) WHERE direction='in';
