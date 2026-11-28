package io.voipgw.gateway.sms

/** Observations from one protected broadcast, never a receiving SIM identity. */
internal data class SmsInboundObservation(
    val observedAt: Long?,
    val pduFormat: String?,
    val subId: Int?,
    val slot: Int?,
) {
    companion object {
        fun fromExtras(observedAt: Long, format: String?, subscription: Any?, slot: Any?) = SmsInboundObservation(
            observedAt = observedAt.takeIf { it in 0L..8_640_000_000_000_000L },
            pduFormat = format.takeIf { it == "3gpp" || it == "3gpp2" },
            subId = observedIndex(subscription),
            slot = observedIndex(slot),
        )

        // An absent, mistyped, negative or default-sentinel extra is not an observation.
        private fun observedIndex(value: Any?): Int? = (value as? Int)?.takeIf { it in 0 until Int.MAX_VALUE }
    }
}
