package io.voipgw.gateway

import android.app.ApplicationExitInfo
import io.voipgw.gateway.platform.ProcessExitHistory
import io.voipgw.gateway.platform.ProcessExitHistory.Entry
import io.voipgw.gateway.platform.ProcessExitHistory.Reason
import io.voipgw.gateway.platform.ProcessExitHistory.Result
import org.junit.Assert.assertEquals
import org.junit.Test

class ProcessExitHistoryTest {
    private val name = "example.synthetic.gateway"
    private val now = 1_000_000_000L
    private val week = 7 * 24L * 60 * 60 * 1000

    @Test fun platformBeforeApi30DoesNotReadProcessIdentityOrHistory() {
        assertEquals(Result.Unsupported, sample(sdk = 29, clock = ::unexpectedRead, mainProcess = ::unexpectedRead) {
            unexpectedRead()
        })
    }

    @Test fun accessDenialAndReadFailureAreNotEmptyHistory() {
        assertEquals(Result.AccessDenied, sample { throw SecurityException("synthetic private detail") })
        assertEquals(Result.Unavailable, sample { throw IllegalStateException("synthetic private detail") })
        assertEquals(Result.Unavailable, sample { throw NoSuchMethodError() })
        assertEquals(Result.Unavailable, sample { null })
        assertEquals(Result.Unavailable, sample(mainProcess = { " " }) { unexpectedRead() })
        assertEquals(Result.Unavailable, sample(clock = { 0 }) { unexpectedRead() })
        assertEquals(Result.NotObserved, sample { emptyList() })
    }

    @Test fun findsLatestAllowedReasonForExactMainProcessOnly() {
        assertEquals(Result.Observed(now - 3, Reason.NATIVE_CRASH), sample {
            listOf(
                Entry(name, now - 5, ApplicationExitInfo.REASON_ANR),
                Entry("$name:worker", now, ApplicationExitInfo.REASON_CRASH),
                Entry("$name.other", now - 1, ApplicationExitInfo.REASON_CRASH),
                Entry(null, now - 1, ApplicationExitInfo.REASON_CRASH),
                Entry(name, now - 2, ApplicationExitInfo.REASON_USER_REQUESTED),
                Entry(name, now - 3, ApplicationExitInfo.REASON_CRASH_NATIVE),
                Entry(name, now - 4, ApplicationExitInfo.REASON_CRASH),
            )
        })
    }

    @Test fun observesOnlyTheExplicitCrashAndAnrCategories() {
        for ((code, expected) in listOf(
            ApplicationExitInfo.REASON_CRASH to Reason.JAVA_CRASH,
            ApplicationExitInfo.REASON_CRASH_NATIVE to Reason.NATIVE_CRASH,
            ApplicationExitInfo.REASON_ANR to Reason.ANR,
        )) {
            assertEquals(Result.Observed(now, expected), sample { listOf(Entry(name, now, code)) })
        }
        assertEquals(Result.NotObserved, sample {
            listOf(
                ApplicationExitInfo.REASON_EXIT_SELF,
                ApplicationExitInfo.REASON_SIGNALED,
                ApplicationExitInfo.REASON_LOW_MEMORY,
                ApplicationExitInfo.REASON_INITIALIZATION_FAILURE,
                ApplicationExitInfo.REASON_UNKNOWN,
                Int.MAX_VALUE,
            ).map { Entry(name, now, it) }
        })
    }

    @Test fun appliesASevenDayWindowAndRejectsInvalidOrFutureTimestamps() {
        assertEquals(Result.Observed(now - week, Reason.JAVA_CRASH), sample {
            listOf(Entry(name, now - week, ApplicationExitInfo.REASON_CRASH))
        })
        assertEquals(Result.NotObserved, sample {
            listOf(now - week - 1, 0L, -1L, now + 1).map { Entry(name, it, ApplicationExitInfo.REASON_CRASH) }
        })
    }

    @Test fun requestsAtMostEightRecordsAndNeverConsidersEntriesBeyondThatLimit() {
        var reads = 0
        assertEquals(Result.NotObserved, sample { limit ->
            reads++
            assertEquals(8, limit)
            List(limit) { Entry(name, now, ApplicationExitInfo.REASON_EXIT_SELF) } +
                Entry(name, now, ApplicationExitInfo.REASON_CRASH)
        })
        assertEquals(1, reads)
    }

    private fun sample(
        sdk: Int = 30,
        clock: () -> Long = { now },
        mainProcess: () -> String? = { name },
        load: (limit: Int) -> List<Entry>?,
    ) = ProcessExitHistory.read(sdk, clock, mainProcess, load)

    private fun unexpectedRead(): Nothing = throw AssertionError("Read an inapplicable Android exit-history input")
}
