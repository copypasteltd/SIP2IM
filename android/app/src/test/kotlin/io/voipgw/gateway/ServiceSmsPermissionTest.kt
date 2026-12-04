package io.voipgw.gateway

import io.voipgw.gateway.platform.ServiceSmsPermission as P
import org.junit.Assert.*
import org.junit.Test

class ServiceSmsPermissionTest {
    @Test fun requiresMiuiAndExactlyVerifiedReflectionMapping() {
        assertEquals(10018, P.verifiedOp(true, 10018))
        for (value in listOf(null, 16, 14, 10028, 10017, 10020)) assertNull(P.verifiedOp(true, value))
        assertNull(P.verifiedOp(false, 10018))
    }
    @Test fun effectiveAllowBlockAndUnknownUseOnlyExistingWireResults() {
        assertEquals("ok", P.observation(P.Readback(P.state(0)), 10).result)
        for (mode in listOf(1, 2)) {
            val result = P.observation(P.Readback(P.state(mode)), 10)
            assertEquals("fail", result.result); assertEquals(P.BLOCKED, result.detail)
        }
        for (mode in listOf(null, -1, 3, 4, 99)) {
            val result = P.observation(P.Readback(P.state(mode)), 10)
            assertEquals("untested", result.result); assertEquals(P.UNOBSERVED, result.detail)
        }
    }
    @Test fun uidOutputNeverBorrowsOtherOperationsAndNoOperationsIsUnknown() {
        assertEquals(P.State.ALLOWED, P.shellMode("Uid mode: CAMERA: ignore\nMIUIOP(10018): allow; time=1"))
        assertEquals(P.State.BLOCKED, P.shellMode("Uid mode: MIUIOP(10018): ignore\nMIUIOP(10020): allow", uidScope = true))
        for (text in listOf(null, "No operations.", "MIUIOP(10017): ignore", "MIUIOP(10020): ignore",
            "MIUIOP(10018): default", "MIUIOP(10018): foreground", "MIUIOP(10018): allow\nMIUIOP(10018): ignore"))
            assertEquals(P.State.UNOBSERVED, P.shellMode(text))
    }
    @Test fun packageAndUidRowsAreSeparatedAndBothBlockedScopesAreRepaired() {
        val both = "Uid mode: MIUIOP(10018): ignore\nMIUIOP(10018): ignore; time=1"
        assertEquals(P.State.BLOCKED, P.shellMode(both))
        assertEquals(P.State.BLOCKED, P.shellMode(both, uidScope = true))
        val writes = mutableListOf<String>()
        var reads = 0
        val result = P.repair(10018, { if (reads++ == 0) P.State.BLOCKED else P.State.ALLOWED },
            { P.shellMode(both) }, { P.shellMode(both, uidScope = true) },
            { writes.add("package"); true }, { writes.add("uid"); true })
        assertEquals(listOf("package", "uid"), writes)
        assertEquals(P.Repair.REPAIRED, result.repair)
        val different = "Uid mode: MIUIOP(10018): allow\nMIUIOP(10018): ignore"
        assertEquals(P.State.BLOCKED, P.shellMode(different))
        assertEquals(P.State.ALLOWED, P.shellMode(different, uidScope = true))
    }
    @Test fun periodicRepairCannotCaptureAnInitiallyRejectedCaller() {
        assertNull(P.repairTarget("io.voipgw.gateway", 10024, 10025, true))
        assertNull(P.repairTarget("io.voipgw.gateway", 10024, 10024, false))
        assertNull(P.repairTarget("io.voipgw.gateway", 2000, 2000, true))
        assertEquals(P.RepairTarget("io.voipgw.gateway", 10024), P.repairTarget("io.voipgw.gateway", 10024, 10024, true))
    }
    @Test fun allowedReadDoesNotReadShellOrWrite() {
        val result = P.repair(10018, { P.State.ALLOWED }, { error("shell read") }, { error("shell read") },
            { error("write") }, { error("write") })
        assertEquals(P.Repair.NOT_NEEDED, result.repair)
    }
    @Test fun unknownMappingDoesNotReadOrWrite() {
        val result = P.repair(null, { error("read") }, { error("read") }, { error("read") }, { error("write") }, { error("write") })
        assertEquals(P.Readback(), result)
    }
    @Test fun unknownEffectiveOrMissingExactRowsNeverGrants() {
        for (state in listOf(P.State.UNOBSERVED, P.State.BLOCKED)) {
            val result = P.repair(10018, { state }, { P.State.UNOBSERVED }, { P.State.UNOBSERVED },
                { error("write") }, { error("write") })
            assertEquals(state, result.state); assertEquals(P.Repair.UNOBSERVED, result.repair)
        }
    }
    @Test fun onlyBlockedScopeIsWrittenAndEffectiveReadbackMustAllow() {
        val order = mutableListOf<String>()
        var read = 0
        val result = P.repair(10018, { order.add("effective"); if (read++ == 0) P.State.BLOCKED else P.State.ALLOWED },
            { order.add("package"); P.State.BLOCKED }, { order.add("uid"); P.State.UNOBSERVED },
            { order.add("allow-package"); true }, { error("uid was not observed blocked") })
        assertEquals(listOf("effective", "package", "uid", "allow-package", "effective"), order)
        assertEquals(P.Repair.REPAIRED, result.repair)
    }
    @Test fun exitZeroStillBlockedAndFailedWriteCannotClaimRepair() {
        for (accepted in listOf(true, false)) {
            val result = P.repair(10018, { P.State.BLOCKED }, { P.State.BLOCKED }, { P.State.ALLOWED }, { accepted }, { error("uid write") })
            assertEquals(P.State.BLOCKED, result.state); assertEquals(P.Repair.BLOCKED, result.repair)
        }
    }
    @Test fun readbackFailureAfterWriteNeverGreen() {
        var reads = 0
        val result = P.repair(10018, { if (reads++ == 0) P.State.BLOCKED else P.State.UNOBSERVED },
            { P.State.BLOCKED }, { P.State.ALLOWED }, { true }, { error("uid write") })
        assertEquals("untested", P.observation(result, 10).result)
        assertEquals(P.Repair.UNOBSERVED, result.repair)
    }
}
