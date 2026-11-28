package io.voipgw.gateway.core

import android.content.Context
import android.os.Build

/** Process-local request outcome and exact owner. Boot observations are recorded separately. */
object GatewayStart {
    enum class State { UNKNOWN, REQUESTING, ACCEPTED, FAILED, UNCONFIRMED }
    internal data class Snapshot(val state: State, val fromBoot: Boolean)
    private var state = State.UNKNOWN
    private var bindingId: String? = null
    private var requestOwner: Any? = null
    private var fromBoot = false
    private val observers = mutableSetOf<() -> Unit>()

    internal fun current(expectedBindingId: String?): Snapshot = synchronized(this) {
        if (expectedBindingId != null && bindingId == expectedBindingId) Snapshot(state, fromBoot)
        else Snapshot(State.UNKNOWN, false)
    }
    fun register(observer: () -> Unit) { synchronized(this) { observers.add(observer) } }
    fun unregister(observer: () -> Unit) { synchronized(this) { observers.remove(observer) } }
    private fun notifyObservers() {
        val copy = synchronized(this) { observers.toList() }
        copy.forEach { try { it() } catch (_: RuntimeException) { } }
    }

    internal fun request(context: Context, retry: Boolean = false, expectedBindingId: String? = null) =
        requestStart(context, retry, expectedBindingId, boot = false)

    internal fun requestAtBoot(context: Context, bindingId: String) = requestStart(context, false, bindingId, boot = true)

    /** Automatic launcher and boot starts are best effort. A user may explicitly retry for the same binding. */
    private fun requestStart(context: Context, retry: Boolean, expectedBindingId: String?, boot: Boolean) {
        val app = context.applicationContext
        val fence = Credentials(app).fence
        val expected = fence.startBindingId() ?: return
        if (expectedBindingId != null && expected != expectedBindingId) return
        val owner = Any()
        val pending = synchronized(this) {
            if (fence.startBindingId() != expected) return
            val previous = if (bindingId == expected) state else State.UNKNOWN
            if (previous == State.REQUESTING || (!retry && previous != State.UNKNOWN)) return
            if (!boot && !retry && !GatewayBootReadback.mayAutoStartFromLauncher(app, expected)) return
            bindingId = expected
            requestOwner = owner
            fromBoot = boot
            state = State.REQUESTING
            // Publish the pending record while this exact owner still holds the admission lock.
            if (boot) GatewayBootReadback.begin(app, expected) else null
        }
        notifyObservers()
        val result = if (boot && pending == null) null else requestAndroid(app, expected, boot) {
            synchronized(this) { requestOwner === owner && fence.startBindingId() == expected }
        }
        if (pending != null && result != null) GatewayBootReadback.finish(app, pending, result)
        synchronized(this) {
            if (requestOwner !== owner) return
            requestOwner = null
            state = when (result) {
                BootStartJournal.Outcome.REQUESTED -> State.ACCEPTED
                BootStartJournal.Outcome.NOT_ACCEPTED -> State.FAILED
                BootStartJournal.Outcome.UNCONFIRMED -> State.UNCONFIRMED
                BootStartJournal.Outcome.PENDING, null -> State.UNKNOWN
            }
        }
        notifyObservers()
    }

    private fun requestAndroid(app: Context, expected: String, boot: Boolean, stillCurrent: () -> Boolean): BootStartJournal.Outcome {
        if (!stillCurrent()) return BootStartJournal.Outcome.UNCONFIRMED
        return try {
            val service = if (boot) GatewayService.bootStartIntent(app, expected) else GatewayService.startIntent(app, expected)
            val accepted = if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(service) else app.startService(service)
            if (accepted != null) BootStartJournal.Outcome.REQUESTED else BootStartJournal.Outcome.NOT_ACCEPTED
        } catch (_: SecurityException) { BootStartJournal.Outcome.NOT_ACCEPTED }
        catch (failure: RuntimeException) {
            if (Build.VERSION.SDK_INT >= 31 && Api31.foregroundStartDenied(failure)) BootStartJournal.Outcome.NOT_ACCEPTED
            else BootStartJournal.Outcome.UNCONFIRMED
        }
    }

    @android.annotation.TargetApi(31)
    private object Api31 {
        fun foregroundStartDenied(failure: RuntimeException): Boolean =
            failure is android.app.ForegroundServiceStartNotAllowedException
    }
}
