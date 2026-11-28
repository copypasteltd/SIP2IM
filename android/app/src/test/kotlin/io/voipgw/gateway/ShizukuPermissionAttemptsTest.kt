package io.voipgw.gateway

import io.voipgw.gateway.platform.ShizukuPermissionAttempts
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShizukuPermissionAttemptsTest {
    @Test fun onlyTheSameBinderAndCodeCanSettleAnAttempt() {
        val attempts = ShizukuPermissionAttempts()
        val binder = Any()
        val code = checkNotNull(attempts.begin(binder))
        assertEquals(ShizukuPermissionAttempts.State.PENDING, attempts.stateFor(binder))
        assertNull(attempts.begin(binder))
        assertFalse(attempts.complete(Any(), code))
        assertFalse(attempts.complete(binder, code + 1))
        assertTrue(attempts.complete(binder, code))
        val next = checkNotNull(attempts.begin(binder))
        assertNotEquals(code, next)
        assertFalse(attempts.complete(binder, code))
        assertTrue(attempts.complete(binder, next))
    }

    @Test fun anUncertainSubmissionDoesNotFreeTheSameBindersAttempt() {
        val attempts = ShizukuPermissionAttempts()
        val binder = Any()
        val code = checkNotNull(attempts.begin(binder))
        attempts.uncertain(code + 1)
        assertEquals(ShizukuPermissionAttempts.State.PENDING, attempts.stateFor(binder))
        attempts.uncertain(code)
        attempts.retainFor(binder)
        assertEquals(ShizukuPermissionAttempts.State.UNKNOWN, attempts.stateFor(binder))
        assertNull(attempts.begin(binder))
        assertTrue(attempts.complete(binder, code))
    }

    @Test fun aDifferentBinderCannotInheritARequestOrItsResult() {
        val attempts = ShizukuPermissionAttempts()
        data class Handle(val id: Int)
        val before = Handle(1)
        val after = Handle(1)
        val oldCode = checkNotNull(attempts.begin(before))
        assertFalse(attempts.complete(after, oldCode))
        attempts.retainFor(null)
        assertNull(attempts.stateFor(before))
        val newCode = checkNotNull(attempts.begin(after))
        assertFalse(attempts.complete(after, oldCode))
        assertFalse(attempts.complete(before, newCode))
        assertTrue(attempts.complete(after, newCode))
    }
}
