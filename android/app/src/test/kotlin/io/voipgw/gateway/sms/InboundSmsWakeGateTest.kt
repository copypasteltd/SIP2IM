package io.voipgw.gateway.sms

import org.junit.Assert.*
import org.junit.Test

class InboundSmsWakeGateTest {
    private class Fixture {
        val gate = InboundSmsWakeGate()
        var written = 0L
        var persist = true
        fun request(elapsed: Long, wall: Long = 1_000_000L, id: String = "event", binding: String = "original") =
            gate.admit(binding, id, "consent", elapsed, wall, { written }) { time ->
                if (persist) { written = time; true } else false
            }
    }

    @Test fun exactOriginalBindingAndEventConsumeOnlyOnce() {
        val f = Fixture()
        val grant = f.request(1_000L)
        assertNotNull(grant)
        assertEquals(1_000_000L, f.written)
        assertNull(f.gate.consume("replacement", "event", 2_000L))
        assertNull(f.gate.consume("original", "other", 2_000L))
        assertEquals(grant, f.gate.consume("original", "event", 2_000L))
        assertNull(f.gate.consume("original", "event", 2_000L))
    }

    @Test fun admissionExpiresAndCannotSurviveOptOutOrFailedStart() {
        val old = Fixture()
        assertNotNull(old.request(100L))
        assertNull(old.gate.consume("original", "event", 15_100L))
        val disabled = Fixture()
        assertNotNull(disabled.request(100L))
        disabled.gate.revoke()
        assertNull(disabled.gate.consume("original", "event", 101L))
        val refused = Fixture()
        val grant = checkNotNull(refused.request(100L))
        refused.gate.cancel(grant)
        assertNull(refused.gate.consume("original", "event", 101L))
        assertNull(refused.request(102L, 1_070_000L, "other"))
    }

    @Test fun spacingUsesBothClocksAndPersistsAcrossFreshGateInstances() {
        val f = Fixture()
        assertNotNull(f.request(1_000L))
        assertNotNull(f.gate.consume("original", "event", 1_001L))
        assertNull(f.request(60_999L, 2_000_000L, "other"))
        assertNull(f.request(61_000L, 1_059_999L, "other"))
        val restarted = Fixture().also { it.written = f.written }
        assertNull(restarted.request(10L, 900_000L))
        assertNull(restarted.request(10L, 1_059_999L))
        assertNotNull(restarted.request(10L, 1_060_000L))
    }

    @Test fun absentOrUncertainReceiptAuthorizesNothing() {
        val f = Fixture()
        assertNull(f.request(1L, id = ""))
        f.persist = false
        assertNull(f.request(10L))
        assertNull(f.gate.consume("original", "event", 100L))
        f.persist = true
        assertNull(f.request(100L, 2_000_000L, "another"))
        assertNotNull(f.request(60_010L, 2_000_000L, "another"))
    }
}
