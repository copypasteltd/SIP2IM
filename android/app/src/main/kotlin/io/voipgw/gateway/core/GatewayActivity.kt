package io.voipgw.gateway.core

/** In-process, display-only observations for the app screen. Never persisted, logged or reported to the server. */
internal object GatewayActivity {
    /** Wall-clock time of the last heartbeat this process sent on an accepted connection; 0 when none yet. */
    private data class Heartbeat(val bindingId: String, val at: Long)
    @Volatile private var heartbeat: Heartbeat? = null

    fun heartbeatSent(bindingId: String, at: Long) { heartbeat = Heartbeat(bindingId, at) }
    fun heartbeatFor(bindingId: String?): Long = heartbeat?.takeIf { it.bindingId == bindingId }?.at ?: 0L
}
