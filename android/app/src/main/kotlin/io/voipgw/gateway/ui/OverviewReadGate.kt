package io.voipgw.gateway.ui

/** Main-thread read fence: never reuse another binding's data or accept a stale response after pause/replacement. */
internal class OverviewReadGate<T>(private val maxAgeMillis: Long = 65_000L) {
    private var binding: String? = null
    private var revision = 0L
    private var inFlight: Long? = null
    private var value: T? = null
    private var readAt = 0L

    fun begin(bindingId: String): Long? {
        if (binding != bindingId) clear(bindingId)
        if (inFlight != null) return null
        return (++revision).also { inFlight = it }
    }

    fun finish(bindingId: String, ticket: Long, result: T?, now: Long): Boolean {
        if (binding != bindingId || inFlight != ticket) return false
        inFlight = null
        value = result
        readAt = now
        return true
    }

    fun current(bindingId: String?, now: Long): T? {
        if (bindingId == null || binding != bindingId || now < readAt || now - readAt > maxAgeMillis) return null
        return value
    }

    fun clear(bindingId: String? = null) {
        revision++
        binding = bindingId
        inFlight = null
        value = null
        readAt = 0
    }
}
