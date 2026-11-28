package io.voipgw.gateway

import io.voipgw.gateway.core.BindingFence
import io.voipgw.gateway.ui.BindingLink
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BindingLinkTest {
    @Test fun currentCoreFormatYieldsOnlyAnOriginAndAZeroPrefixedCode() {
        val draft = checkNotNull(BindingLink.parse("voipgw://bind?host=192.0.2.10&port=47860&code=012345"))
        assertEquals("http://192.0.2.10:47860", draft.origin)
        assertEquals("012345", draft.code)
        val name = checkNotNull(BindingLink.parse("voipgw://bind?code=012345&host=gateway.example.test&port=65535"))
        assertEquals("http://gateway.example.test:65535", name.origin)
    }

    @Test fun alternateEndpointsAndAmbiguousOrInjectedParametersAreRejected() {
        val query = "host=gateway.example.test&port=47860&code=012345"
        val base = "voipgw://bind?"
        for (raw in listOf(
            null, "https://bind?$query", "voipgw:bind?$query", "VOIPGW://bind?$query", "voipgw://other?$query",
            "voipgw://user@bind?$query", "voipgw://bind:47860?$query", "voipgw://bind/?$query",
            "voipgw://bind/setup?$query", "$base$query#", "$base$query&", "$base$query&code=654321",
            "$base$query&token=synthetic", base + query.replace("host=", "%68ost="),
            base + query.replace("&port=47860", ""), base + query.replace("47860", "0"),
            base + query.replace("47860", "65536"), base + query.replace("47860", "047860"),
            base + query.replace("012345", "12345"), base + query.replace("012345", "012345%26ignored"),
            base + query.replace("gateway.example.test", "http%3A%2F%2Fexample.test"),
            base + query.replace("gateway.example.test", "original.test%40different.test"),
            base + query.replace("gateway.example.test", "gateway.example.test%2Fsomewhere"),
            base + query.replace("gateway.example.test", "gateway.example.test%3A65535"),
            base + query.replace("gateway.example.test", "gateway.example.test%0A"),
            base + query.replace("gateway.example.test", "%ZZ"), base + "x".repeat(1024)
        )) assertNull(raw, BindingLink.parse(raw))
    }

    @Test fun prefillCannotReplaceAStoredBindingOrAnInFlightAction() {
        assertTrue(BindingLink.mayPrefill(BindingFence.State.UNBOUND, busy = false))
        for (state in BindingFence.State.values()) {
            assertFalse(BindingLink.mayPrefill(state, busy = true))
            if (state != BindingFence.State.UNBOUND) assertFalse(BindingLink.mayPrefill(state, busy = false))
        }
    }
}
