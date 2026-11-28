package io.voipgw.gateway.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import io.voipgw.gateway.core.BootStartJournal.Outcome
import io.voipgw.gateway.core.BootStartJournal.Receipt
import io.voipgw.gateway.core.BootStartJournal.Snapshot

class BootStartJournalTest {
    private class Memory : BootStartJournal.Store {
        var row: Receipt? = null
        var readable = true
        var acknowledgeWrite = true
        var writeTakesEffect = true
        private var next = 0
        fun open() = BootStartJournal(this) { "attempt-${++next}" }
        override fun read(): Receipt? {
            check(readable)
            return row
        }
        override fun write(receipt: Receipt): Boolean {
            if (writeTakesEffect) row = receipt
            return acknowledgeWrite
        }
    }

    @Test fun aConfirmedFrameworkRequestCanBeReadAfterProcessRestartOnlyForItsBinding() {
        val disk = Memory()
        val journal = disk.open()
        val attempt = checkNotNull(journal.begin("old", 5))
        journal.finish(attempt, Outcome.REQUESTED)
        val restored = disk.open()
        assertEquals(Snapshot(Outcome.REQUESTED, true), restored.snapshot("old", 5))
        assertEquals(Snapshot(Outcome.REQUESTED, false), restored.snapshot("old", 6))
        assertEquals(Snapshot(Outcome.REQUESTED, null), restored.snapshot("old", 4))
        assertNull(restored.snapshot("new", 5))
        assertNull(restored.begin("old", 5))
        assertNull(restored.begin("old", 4))
        assertNull(restored.begin("old", null))
        assertNotNull(restored.begin("old", 6))
    }

    @Test fun absentOrUnconfirmedStorageNeverAdmitsAnAttemptInThisProcess() {
        val disk = Memory().also { it.acknowledgeWrite = false }
        val journal = disk.open()
        assertNull(journal.begin("old", 5))
        assertEquals(Snapshot(Outcome.UNCONFIRMED, null), journal.snapshot("old", 5))
        assertNull(journal.begin("old", 5))
        val restored = disk.open()
        assertEquals(Snapshot(Outcome.PENDING, true), restored.snapshot("old", 5))
        assertNull(restored.begin("old", 5))
        disk.readable = false
        assertNull(restored.begin("another", 5))
        assertEquals(Snapshot(Outcome.UNCONFIRMED, null), restored.snapshot("another", 5))
    }

    @Test fun unacknowledgedFinalWriteDoesNotClaimAndroidAcceptance() {
        val disk = Memory()
        val journal = disk.open()
        val attempt = checkNotNull(journal.begin("original", 8))
        disk.writeTakesEffect = false
        disk.acknowledgeWrite = false
        journal.finish(attempt, Outcome.REQUESTED)
        assertEquals(Snapshot(Outcome.UNCONFIRMED, null), journal.snapshot("original", 8))
        assertNull(journal.begin("original", 8))
        val restored = disk.open()
        assertEquals(Snapshot(Outcome.PENDING, true), restored.snapshot("original", 8))
        assertNull(restored.begin("original", 8))
    }

    @Test fun staleOrDuplicateCompletionDoesNotReplaceAnotherOriginalAttempt() {
        val disk = Memory()
        val journal = disk.open()
        val old = checkNotNull(journal.begin("old", 5))
        val new = checkNotNull(journal.begin("new", 5))
        journal.finish(old, Outcome.REQUESTED)
        assertNull(journal.snapshot("old", 5))
        assertEquals(Snapshot(Outcome.PENDING, true), journal.snapshot("new", 5))
        journal.finish(new, Outcome.NOT_ACCEPTED)
        journal.finish(new, Outcome.REQUESTED)
        assertEquals(Snapshot(Outcome.NOT_ACCEPTED, true), journal.snapshot("new", 5))
    }

    @Test fun unknownBootDoesNotPretendThatAStoredReceiptIsCurrent() {
        val disk = Memory()
        val journal = disk.open()
        val attempt = checkNotNull(journal.begin("old", null))
        journal.finish(attempt, Outcome.UNCONFIRMED)
        assertEquals(Snapshot(Outcome.UNCONFIRMED, null), journal.snapshot("old", null))
        assertEquals(Snapshot(Outcome.UNCONFIRMED, null), disk.open().snapshot("old", 42))
        assertNull(journal.begin("old", null))
        assertNull(journal.begin("old", 42))
        assertNull(disk.open().begin("old", null))
        assertNull(disk.open().begin("old", 42))
    }
}
