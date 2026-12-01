package io.voipgw.gateway.sms

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MiuiConsentTest {
    private fun props(vararg pairs: Pair<String, String>): (String, String) -> String {
        val map = pairs.toMap()
        return { key, default -> map[key] ?: default }
    }

    @Test fun nonMiuiDevicesNeverUseTheShellPath() {
        assertFalse(SmsSender.miuiConsentExpected(props()))
    }

    @Test fun miuiWithOptimizationOnOrUnsetExpectsConsent() {
        assertTrue(SmsSender.miuiConsentExpected(props("ro.miui.ui.version.name" to "V140")))
        assertTrue(SmsSender.miuiConsentExpected(props("ro.mi.os.version.name" to "OS1.0", "persist.sys.miui_optimization" to "true")))
    }

    @Test fun hyperOsWithOptimizationOffUsesTheNormalPath() {
        assertFalse(SmsSender.miuiConsentExpected(props("ro.mi.os.version.name" to "OS1.0", "persist.sys.miui_optimization" to "false")))
    }
}
