package io.voipgw.gateway.telephony

import android.annotation.TargetApi
import io.voipgw.protocol.DeviceCommandDecoder

/** Maps decoded call commands to GatewayCalls. Returns an ACK error code or "" on submission. */
@TargetApi(33)
object CallCommands {
    fun execute(action: DeviceCommandDecoder.UnsupportedCall): String {
        val p = action.original
        val callId = p["callId"] as? String ?: return "BAD_MESSAGE"
        val generation = p["generation"] as? String
        return when (action.kind) {
            DeviceCommandDecoder.Kind.ANSWER -> GatewayCalls.answer(callId, media(p) ?: return "BAD_MESSAGE")
            DeviceCommandDecoder.Kind.REJECT -> GatewayCalls.reject(callId)
            DeviceCommandDecoder.Kind.HANGUP -> GatewayCalls.hangup(callId)
            DeviceCommandDecoder.Kind.DTMF -> GatewayCalls.dtmf(callId, p["digits"] as? String ?: return "BAD_MESSAGE")
            DeviceCommandDecoder.Kind.DIAL -> GatewayCalls.dial(callId, generation, number(p["slot"]) ?: return "BAD_MESSAGE",
                number(p["subId"]), p["to"] as? String ?: return "BAD_MESSAGE", media(p) ?: return "BAD_MESSAGE")
            else -> "BAD_MESSAGE"
        }
    }

    private fun number(value: Any?): Int? = when (value) { is Int -> value; is Long -> value.toInt(); is Number -> value.toInt(); else -> null }

    private fun media(p: Map<String, Any?>): GatewayCalls.Media? {
        @Suppress("UNCHECKED_CAST") val m = p["media"] as? Map<String, Any?> ?: return null
        return GatewayCalls.Media(m["sessionId"] as? String ?: return null, m["legId"] as? String ?: return null, m["path"] as? String ?: return null)
    }
}
