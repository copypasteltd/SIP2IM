# Incoming SMS attribution

Incoming SMS messages still have a null SIM ID. Core retains the parsed payload, including optional broadcast observations, while writing the message and notification marker. On API 29+ Android may preserve documented keys when the protected `SMS_RECEIVED` broadcast actually supplies valid subscription/slot extras. The extras are not guaranteed for this action and do not identify a card generation. Unsupported or malformed observations are null; pre-22 no longer assumes slot zero.

The original first-PDU timestamp remains `receivedAt`; an optional `broadcast.observedAt` is the receiver’s local wall clock, not physical reception or the envelope timestamp. `broadcast.pduFormat` holds only a recognized format. Update Core/protocol before the APK to preserve the new fields: a legacy parser that removed them cannot supply exact replay evidence for a newer complete event. SIM server observations and reusable Android subscription IDs do not establish physical change time or the receiving card.

Consequently, even a single currently active SIM or a legacy device with API level below 22 no longer causes a slot-zero attribution. A future protocol would need authoritative identity tied to the same reception event, with reliable generation semantics, before assigning a SIM. Historical messages are not rewritten.
