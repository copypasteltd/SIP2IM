package io.voipgw.gateway

import io.voipgw.gateway.ui.Semantic
import io.voipgw.gateway.ui.UiFormat
import org.junit.Assert.*
import org.junit.Test

class UiFormatTest {
    @Test fun durationNeedsAnAnsweredAndEndedCall() {
        assertNull(UiFormat.duration(null, 5_000))
        assertNull(UiFormat.duration(1_000, null))
        assertNull(UiFormat.duration(5_000, 1_000))
        assertEquals("02:37", UiFormat.duration(0, 157_000))
        assertEquals("1:00:05", UiFormat.duration(0, 3_605_000))
    }

    @Test fun heartbeatAgeIsUnknownBeforeTheFirstHeartbeatOrAfterAClockJump() {
        assertNull(UiFormat.secondsAgo(0, 10_000))
        assertEquals(3L, UiFormat.secondsAgo(7_000, 10_500))
        assertEquals(0L, UiFormat.secondsAgo(10_500, 10_000))
        assertNull(UiFormat.secondsAgo(200_000, 10_000))
    }

    @Test fun hostIsShownWithoutSchemeOrTrailingSlash() {
        assertEquals("sip.mwm.mom", UiFormat.host("https://sip.mwm.mom/"))
        assertEquals("192.168.1.10:47863", UiFormat.host("http://192.168.1.10:47863"))
        assertNull(UiFormat.host(null))
    }

    @Test fun phoneNumbersAreGroupedOnlyWhenTheFormatIsKnown() {
        assertEquals("+86 138 0013 8000", UiFormat.phone("+8613800138000"))
        assertEquals("138 0013 8000", UiFormat.phone("13800138000"))
        assertEquals("+12025550144", UiFormat.phone("+12025550144"))
        assertEquals("10086", UiFormat.phone("10086"))
    }

    @Test fun summaryCountsOnlyDecidedStates() {
        assertEquals(Triple(2, 2, 5), UiFormat.summary(listOf(Semantic.OK, Semantic.WARN, Semantic.OK, Semantic.ERR, Semantic.UNKNOWN)))
        assertTrue(UiFormat.incoming("platform_in"))
        assertFalse(UiFormat.incoming("platform_out"))
    }
}
