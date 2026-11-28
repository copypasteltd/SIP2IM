package io.voipgw.gateway.core

/** Diagnostic only; a returned Android start request does not prove the service or socket ran. */
internal class BootStartJournal(private val store: Store, private val newId: () -> String) {
    enum class Outcome { PENDING, REQUESTED, NOT_ACCEPTED, UNCONFIRMED }
    data class Receipt(val bindingId: String, val attemptId: String, val bootCount: Int?, val outcome: Outcome)
    data class Snapshot(val outcome: Outcome, val sameBoot: Boolean?)
    interface Store {
        /** null means absent; malformed, unavailable and absent are never conflated. */
        fun read(): Receipt?
        fun write(receipt: Receipt): Boolean
    }
    private var uncertainBinding: String? = null
    private var activeAttempt: Receipt? = null
    private var bootWithoutCountBinding: String? = null

    @Synchronized fun snapshot(bindingId: String, bootCount: Int?): Snapshot? {
        if (uncertainBinding == bindingId) return Snapshot(Outcome.UNCONFIRMED, null)
        val row = try { store.read() } catch (_: RuntimeException) { return Snapshot(Outcome.UNCONFIRMED, null) }
        if (row == null || row.bindingId != bindingId) return null
        val sameBoot = if (row.bootCount == null || bootCount == null || bootCount < row.bootCount) null
            else row.bootCount == bootCount
        return Snapshot(row.outcome, sameBoot)
    }

    @Synchronized fun begin(bindingId: String, bootCount: Int?): Receipt? {
        if (bindingId.isBlank() || bootCount?.let { it < 0 } == true || uncertainBinding == bindingId) return null
        val prior = try { store.read() } catch (_: RuntimeException) {
            uncertainBinding = bindingId
            return null
        }
        if (activeAttempt?.bindingId == bindingId || bootWithoutCountBinding == bindingId) return null
        if (prior != null && prior.bindingId == bindingId) {
            if (prior.bootCount != null && (bootCount == null || bootCount <= prior.bootCount)) return null
            // A broadcast with no comparable epoch cannot settle an already ambiguous attempt.
            if (prior.bootCount == null && (prior.outcome == Outcome.PENDING || prior.outcome == Outcome.UNCONFIRMED)) return null
        }
        if (bootCount == null) bootWithoutCountBinding = bindingId
        val id = newId().takeIf { it.isNotBlank() } ?: return null
        val pending = Receipt(bindingId, id, bootCount, Outcome.PENDING)
        activeAttempt = null
        if (!publish(pending)) return null
        activeAttempt = pending
        return pending
    }

    @Synchronized fun finish(pending: Receipt, outcome: Outcome) {
        if (outcome == Outcome.PENDING || activeAttempt !== pending) return
        activeAttempt = null
        val row = try { store.read() } catch (_: RuntimeException) {
            uncertainBinding = pending.bindingId
            return
        }
        if (row != pending) return // Late callback for a replaced attempt.
        publish(pending.copy(outcome = outcome))
    }

    private fun publish(row: Receipt): Boolean {
        uncertainBinding = row.bindingId
        val confirmed = try { store.write(row) && store.read() == row } catch (_: RuntimeException) { false }
        if (confirmed) uncertainBinding = null
        return confirmed
    }
}
