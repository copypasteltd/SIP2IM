package io.voipgw.gateway.platform

/** Main-thread, process-local bookkeeping. A result only closes its own Binder's request. */
internal class ShizukuPermissionAttempts {
    enum class State { PENDING, UNKNOWN }

    private data class Attempt(val binder: Any, val code: Int, val state: State)
    private var active: Attempt? = null
    private var nextCode = 1

    fun retainFor(binder: Any?) {
        if (active?.binder !== binder) active = null
    }

    fun stateFor(binder: Any): State? = active?.takeIf { it.binder === binder }?.state

    fun begin(binder: Any): Int? {
        retainFor(binder)
        if (active != null || nextCode == Int.MAX_VALUE) return null
        return (nextCode++).also { active = Attempt(binder, it, State.PENDING) }
    }

    fun uncertain(code: Int) {
        active?.takeIf { it.code == code }?.let { active = it.copy(state = State.UNKNOWN) }
    }

    fun complete(binder: Any, code: Int): Boolean {
        val attempt = active ?: return false
        if (attempt.binder !== binder || attempt.code != code) return false
        active = null
        return true
    }
}
