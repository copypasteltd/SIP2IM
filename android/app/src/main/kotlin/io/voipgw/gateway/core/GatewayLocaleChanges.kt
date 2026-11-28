package io.voipgw.gateway.core

/** Main-thread-only invalidation. No binding data, settings, or replay state are sent to observers. */
internal class LocaleCommitHints {
    private var owner: Any? = null
    private val observers = mutableSetOf<() -> Unit>()

    fun begin(token: Any) { owner = token }
    fun end(token: Any) { if (owner === token) owner = null }
    fun register(observer: () -> Unit) { observers.add(observer) }
    fun unregister(observer: () -> Unit) { observers.remove(observer) }

    fun publish(token: Any, bindingStillCurrent: () -> Boolean) {
        if (owner !== token || observers.isEmpty() || !bindingStillCurrent()) return
        for (observer in observers.toList()) {
            try { observer() } catch (_: RuntimeException) { }
        }
    }
}

internal object GatewayLocaleChanges {
    val hints = LocaleCommitHints()
}
