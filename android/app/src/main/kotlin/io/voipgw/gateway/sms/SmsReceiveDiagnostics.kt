package io.voipgw.gateway.sms

import io.voipgw.protocol.SmsParts

/** One process-local current summary, never message/sender/PDU/exception text or a business log. */
internal object SmsReceiveDiagnostics {
    enum class Reason { NONE, EXTRAS_UNAVAILABLE, PDUS_UNAVAILABLE, PDU_TYPE, PDU_NULL, DECODE_EXCEPTION,
        SENDER_NULL, BODY_NULL, EMPTY_PARTS, MIXED_SENDERS, ENQUEUE_FAILED, NOTIFY_UNCONFIRMED, WAKE_UNCONFIRMED }
    data class Snapshot(val broadcasts: Int = 0, val rejected: Int = 0, val lastReason: Reason = Reason.NONE)
    private var current = Snapshot()
    @Synchronized fun received() { current = current.copy(broadcasts = increment(current.broadcasts)) }
    @Synchronized fun reject(reason: Reason) { current = current.copy(rejected = increment(current.rejected), lastReason = reason) }
    @Synchronized fun snapshot(): Snapshot = current
    private fun increment(value: Int) = if (value == Int.MAX_VALUE) value else value + 1
}

/** Same broadcast / supplied order, with no sender-number restriction and no SIM inference. */
internal object SmsBroadcastDecoder {
    data class Part(val from: String?, val body: String?, val receivedAt: Long)
    data class Result(val message: SmsParts.Message? = null, val reason: SmsReceiveDiagnostics.Reason = SmsReceiveDiagnostics.Reason.NONE)
    fun decode(pdus: Array<*>?, read: (ByteArray) -> Part?): Result {
        if (pdus == null) return Result(reason = SmsReceiveDiagnostics.Reason.PDUS_UNAVAILABLE)
        if (pdus.isEmpty()) return Result(reason = SmsReceiveDiagnostics.Reason.EMPTY_PARTS)
        val parts = ArrayList<SmsParts.Part>()
        try {
            for (raw in pdus) {
                val bytes = raw as? ByteArray ?: return Result(reason = SmsReceiveDiagnostics.Reason.PDU_TYPE)
                val sms = read(bytes) ?: return Result(reason = SmsReceiveDiagnostics.Reason.PDU_NULL)
                val from = sms.from ?: return Result(reason = SmsReceiveDiagnostics.Reason.SENDER_NULL)
                val body = sms.body ?: return Result(reason = SmsReceiveDiagnostics.Reason.BODY_NULL)
                parts.add(SmsParts.Part(from, body, sms.receivedAt))
            }
        } catch (_: RuntimeException) { return Result(reason = SmsReceiveDiagnostics.Reason.DECODE_EXCEPTION) }
        return try { Result(message = SmsParts.assemble(parts)) }
            catch (_: IllegalArgumentException) { Result(reason = SmsReceiveDiagnostics.Reason.MIXED_SENDERS) }
    }
}
