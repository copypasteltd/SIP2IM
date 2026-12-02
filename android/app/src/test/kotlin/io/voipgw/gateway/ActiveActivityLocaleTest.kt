package io.voipgw.gateway

import io.voipgw.gateway.core.LocaleCommitHints
import io.voipgw.gateway.ui.ActiveActivityLocale
import io.voipgw.gateway.ui.ActiveActivityLocale.*
import io.voipgw.gateway.ui.ActivityLocaleRefresh
import org.junit.Assert.*
import org.junit.Test

class ActiveActivityLocaleTest {
    @Test fun onlyExactSupportedTagsCanBeReadForTheCurrentBinding() {
        for ((tag, expected) in listOf("en" to ENGLISH, "zh-CN" to SIMPLIFIED_CHINESE, "zh-HK" to HONG_KONG_CHINESE, "ru" to RUSSIAN)) {
            assertEquals(expected, ActiveActivityLocale.readCurrent({ "current" }) { id ->
                assertEquals("current", id)
                tag
            })
        }
        for (tag in listOf(null, "", "en-US", "zh", "zh-TW", "zh_HK", "zh-hk", " en", "ru-RU", "RU")) {
            assertNull(ActiveActivityLocale.readCurrent({ "current" }) { tag })
        }
        assertNull(ActiveActivityLocale.readCurrent({ null }) { throw AssertionError("No eligible binding to read") })
        assertNull(ActiveActivityLocale.readCurrent({ "current" }) { throw IllegalStateException() })
    }

    @Test fun settingsLanguageChoicesMapToSupportedLocales() {
        assertNull(io.voipgw.gateway.ui.LanguageChoice.AUTO.locale)
        assertEquals(SIMPLIFIED_CHINESE, io.voipgw.gateway.ui.LanguageChoice.SIMPLIFIED_CHINESE.locale)
        assertEquals(ENGLISH, io.voipgw.gateway.ui.LanguageChoice.ENGLISH.locale)
        assertEquals(RUSSIAN, io.voipgw.gateway.ui.LanguageChoice.RUSSIAN.locale)
        assertEquals(listOf("auto", "zh-CN", "zh-HK", "en", "ru"), io.voipgw.gateway.ui.LanguageChoice.values().map { it.key })
    }

    @Test fun retiredOrReplacedBindingCannotSupplyTheDisplayedLocale() {
        var current: String? = "old"
        val stale = ActiveActivityLocale.readCurrent({ current }) { id ->
            assertEquals("old", id)
            current = "replacement"
            "en"
        }
        assertNull(stale)
        assertEquals(HONG_KONG_CHINESE, ActiveActivityLocale.readCurrent({ current }) { id ->
            assertEquals("replacement", id)
            "zh-HK"
        })
        current = null
        var readWhileUnbound = false
        assertNull(ActiveActivityLocale.readCurrent({ current }) { readWhileUnbound = true; "en" })
        assertFalse(readWhileUnbound)
    }

    @Test fun refreshWaitsForPostResumeAndIdleForegroundAndDoesNotReadAfterStateSave() {
        val gate = ActivityLocaleRefresh()
        var reads = 0
        val read = { ++reads; HONG_KONG_CHINESE }
        assertFalse(gate.request(true, ENGLISH, null, read))
        gate.postResume()
        assertFalse(gate.request(false, ENGLISH, null, read))
        gate.block() // MainActivity blocks before delegating to the parent save and on pause.
        assertFalse(gate.request(true, ENGLISH, null, read))
        assertEquals(0, reads)
        gate.postResume()
        assertTrue(gate.request(true, ENGLISH, null, read))
        assertFalse(gate.request(true, ENGLISH, null, read))
        assertEquals(1, reads)
        assertEquals(HONG_KONG_CHINESE, gate.requested)
    }

    @Test fun replacementDoesNotLoopOnTheDisplayedOrPreviouslyRequestedLocale() {
        val gate = ActivityLocaleRefresh().also { it.postResume() }
        assertFalse(gate.request(true, ENGLISH, null) { ENGLISH })
        assertFalse(gate.request(true, null, ENGLISH) { ENGLISH }) // Replacement could not read on attach.
        assertFalse(gate.request(true, ENGLISH, null) { null })
        assertTrue(gate.request(true, ENGLISH, ENGLISH) { SIMPLIFIED_CHINESE })
    }

    @Test fun queuedHintFromOldServiceOrBindingCannotNotifyAndHintCarriesNoValue() {
        val hints = LocaleCommitHints()
        val oldService = Any()
        val newService = Any()
        var count = 0
        var committed = "en"
        var reread: ActiveActivityLocale? = null
        val observer = {
            ++count
            reread = ActiveActivityLocale.readCurrent({ "current" }) { committed }
        }
        hints.register(observer)
        hints.begin(oldService)
        val late = { hints.publish(oldService) { true } }
        hints.begin(newService)
        hints.end(oldService)
        late()
        hints.publish(newService) { false }
        assertEquals(0, count)
        committed = "zh-HK"
        hints.publish(newService) { true }
        assertEquals(1, count)
        assertEquals(HONG_KONG_CHINESE, reread)
        hints.end(newService)
        hints.publish(newService) { true }
        hints.begin(newService)
        hints.unregister(observer)
        hints.publish(newService) { true }
        assertEquals(1, count)
    }
}
