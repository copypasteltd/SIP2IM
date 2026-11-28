# Offline source and model checks; this does not execute Kotlin or Android.
from pathlib import Path
import unittest

ANDROID = Path(__file__).resolve().parents[1] / "android"
SOURCE = ANDROID / "protocol/src/main/kotlin/io/voipgw/protocol/SmsParts.kt"


def assemble(parts):
    if not parts or any(part[0] != parts[0][0] for part in parts):
        raise ValueError("empty parts or mixed senders")
    return parts[0][0], "".join(part[1] for part in parts), parts[0][2], len(parts)


class SmsPartsSourceTest(unittest.TestCase):
    def test_source_contract(self):
        source = SOURCE.read_text(encoding="utf-8")
        body = source.split("fun assemble(parts: List<Part>): Message {", 1)[1].split("\n    }", 1)[0]
        self.assertIn("require(parts.isNotEmpty())", body)
        self.assertIn("require(parts.all { it.from == first.from })", body)
        self.assertIn('Message(first.from, parts.joinToString("") { it.body }, first.receivedAt, parts.size)', body)
        self.assertEqual(body.count("require("), 2)
        self.assertNotIn("it.receivedAt", body)

    def test_receiver_only_requests_cold_start_after_a_committed_unhandled_event(self):
        app = ANDROID / "app/src/main/kotlin/io/voipgw/gateway"
        receiver = (app / 'sms/SmsReceiver.kt').read_text(encoding='utf-8')
        hook = (app / 'core/OutboxWake.kt').read_text(encoding='utf-8')
        outbox = (app / 'core/Outbox.kt').read_text(encoding='utf-8')
        cold = (app / 'sms/InboundSmsWake.kt').read_text(encoding='utf-8')
        stages = ('extras.get("pdus")', 'for (raw in pdus)', 'SmsParts.assemble(parts)',
                  'Outbox.shared(context).enqueueInboundSms(payload.toString())', 'OutboxWake.notifyCommitted()',
                  'if (!signalled) InboundSmsWake.request(context, committed)')
        positions = [receiver.index(stage) for stage in stages]
        self.assertEqual(positions, sorted(positions))
        self.assertIn('observation.subId ?: JSONObject.NULL', receiver)
        for unsupported in ('startService(', 'startForegroundService(', 'GatewayStart'):
            self.assertNotIn(unsupported, receiver)
            self.assertNotIn(unsupported, hook)
        enqueue = outbox.partition('private fun enqueueCommitted(')[2].partition('internal fun hasPendingInboundSms(')[0]
        proof = ('db.insertOrThrow("outbox"', 'db.setTransactionSuccessful()', 'db.endTransaction()',
                 'return CommittedEvent(id, committedBindingId)')
        self.assertEqual([enqueue.index(step) for step in proof], sorted(enqueue.index(step) for step in proof))
        self.assertIn('id = ? AND binding_id = ? AND type =', outbox)
        self.assertIn('val bindingId = committed.bindingId ?: return', cold)
        self.assertIn('Credentials(app).fence.startBindingId() != bindingId', cold)
        self.assertIn('currentConsent(context.applicationContext, bindingId) == grant.consent && outbox.hasPendingInboundSms(bindingId, id)', cold)

    def test_model_large_gap_order_and_rejections(self):
        parts = [("sender", "first", 2**63 - 1), ("sender", " second", -(2**63)), ("sender", " third", 0)]
        self.assertEqual(assemble(parts), ("sender", "first second third", 2**63 - 1, 3))
        for invalid in ([], [("a", "x", 0), ("b", "y", 0)]):
            with self.assertRaises(ValueError):
                assemble(invalid)


if __name__ == "__main__":
    unittest.main()
