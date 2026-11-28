package io.voipgw.gateway.core

/** Process-local projection of the exact service instance and durable connection generation. */
internal class ConnectionObservation {
    enum class State {
        UNKNOWN, CONNECTING, AWAITING_HELLO, CONNECTED, DISCONNECTING, RECONNECTING, RECONCILIATION, TERMINAL_CLOSED
    }

    private var instance: Any? = null
    private var connection: BindingConnection? = null
    private var bindingId: String? = null
    private var state = State.UNKNOWN
    private val observers = mutableSetOf<() -> Unit>()

    fun beginInstance(): Any {
        val token = Any()
        synchronized(this) {
            instance = token
            connection = null
            bindingId = null
            state = State.UNKNOWN
        }
        notifyObservers()
        return token
    }

    // Callers notify separately so observers can reread the latest snapshot without holding this lock.
    @Synchronized fun beginConnection(token: Any, active: BindingConnection): Boolean {
        if (instance !== token || connection != null || active.disconnected ||
            (bindingId != null && bindingId != active.identity.id) ||
            (state != State.UNKNOWN && state != State.RECONNECTING)
        ) return false
        connection = active
        bindingId = active.identity.id
        state = State.CONNECTING
        return true
    }

    fun awaitingHello(token: Any, active: BindingConnection): Boolean =
        advance(token, active, State.CONNECTING, State.AWAITING_HELLO)

    fun helloAccepted(token: Any, active: BindingConnection): Boolean =
        advance(token, active, State.AWAITING_HELLO, State.CONNECTED)

    @Synchronized private fun advance(token: Any, active: BindingConnection, from: State, to: State): Boolean {
        if (instance !== token || connection !== active || active.disconnected || state != from) return false
        state = to
        return true
    }

    @Synchronized fun observeDisconnect(token: Any, active: BindingConnection): Boolean {
        if (instance !== token || connection !== active || !active.disconnected) return false
        val next = if (active.terminalReason == null) State.DISCONNECTING else State.TERMINAL_CLOSED
        if (state == next) return false
        state = next
        return true
    }

    @Synchronized fun finishConnection(token: Any, active: BindingConnection, released: Boolean): Boolean {
        if (instance !== token || connection !== active) return false
        connection = null
        state = when {
            active.terminalReason != null -> State.TERMINAL_CLOSED
            !released -> State.RECONCILIATION
            else -> State.RECONNECTING
        }
        return true
    }

    @Synchronized fun endInstance(token: Any): Boolean {
        if (instance !== token) return false
        instance = null
        connection = null
        bindingId = null
        state = State.UNKNOWN
        return true
    }

    @Synchronized fun currentFor(expectedBindingId: String?): State =
        if (expectedBindingId != null && bindingId == expectedBindingId) stateNow() else State.UNKNOWN

    @Synchronized fun current(): State = stateNow()

    private fun stateNow(): State {
        val active = connection
        // The socket listener can observe a close before it acquires the service lock.
        if (active?.disconnected == true) {
            return if (active.terminalReason != null) State.TERMINAL_CLOSED else State.DISCONNECTING
        }
        return state
    }

    @Synchronized fun register(observer: () -> Unit) { observers.add(observer) }
    @Synchronized fun unregister(observer: () -> Unit) { observers.remove(observer) }

    fun notifyObservers() {
        val copy = synchronized(this) { observers.toList() }
        copy.forEach { try { it() } catch (_: RuntimeException) { } }
    }
}

internal object GatewayConnectionObservation {
    val state = ConnectionObservation()
}
