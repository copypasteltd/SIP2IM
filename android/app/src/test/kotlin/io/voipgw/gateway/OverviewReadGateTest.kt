package io.voipgw.gateway

import io.voipgw.gateway.ui.OverviewReadGate
import org.junit.Assert.*
import org.junit.Test

class OverviewReadGateTest {
    @Test fun rejectsPriorBindingsAndCancelledReads() {
        val gate = OverviewReadGate<String>()
        val old = gate.begin("a")!!
        gate.clear()
        val next = gate.begin("b")!!
        assertFalse(gate.finish("a", old, "private-a", 10))
        assertNull(gate.current("a", 10))
        assertTrue(gate.finish("b", next, "private-b", 10))
        assertEquals("private-b", gate.current("b", 10))
        assertNull(gate.current("a", 10))
    }
    @Test fun failuresAndExpiredReadsAreNotDisplayedAsCurrent() {
        val gate = OverviewReadGate<String>(100)
        val ticket = gate.begin("a")!!
        assertNull(gate.begin("a"))
        assertTrue(gate.finish("a", ticket, "sample", 50))
        assertEquals("sample", gate.current("a", 150))
        assertNull(gate.current("a", 151))
        assertNull(gate.current("a", 49))
        val second = gate.begin("a")!!
        gate.finish("a", second, null, 200)
        assertNull(gate.current("a", 200))
        gate.clear()
        assertFalse(gate.finish("a", second, "late", 201))
    }
}
