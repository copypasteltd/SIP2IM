package io.voipgw.gateway.sms

import org.junit.Assert.assertEquals
import org.junit.Test

class SmsInboundObservationTest {
    @Test fun absentOrInvalidExtrasNeverDefaultToSlotZero() {
        for (unknown in listOf(null, -1, Int.MIN_VALUE, Int.MAX_VALUE, "0", 0L, false)) {
            assertEquals(SmsInboundObservation(120L, null, null, null),
                SmsInboundObservation.fromExtras(120L, "unrecognized", unknown, unknown))
        }
    }

    @Test fun typedExplicitIndicesAreIndependentObservations() {
        assertEquals(SmsInboundObservation(100L, "3gpp", 7, 0),
            SmsInboundObservation.fromExtras(100L, "3gpp", 7, 0))
        assertEquals(SmsInboundObservation(100L, "3gpp2", null, 1),
            SmsInboundObservation.fromExtras(100L, "3gpp2", -1, 1))
        assertEquals(SmsInboundObservation(100L, null, 0, null),
            SmsInboundObservation.fromExtras(100L, null, 0, "1"))
    }

    @Test fun unusableReceiverClockDoesNotSubstituteAnotherTime() {
        for (invalid in listOf(-1L, 8_640_000_000_000_001L, Long.MAX_VALUE)) {
            assertEquals(SmsInboundObservation(null, "3gpp", 7, null),
                SmsInboundObservation.fromExtras(invalid, "3gpp", 7, null))
        }
    }
}
