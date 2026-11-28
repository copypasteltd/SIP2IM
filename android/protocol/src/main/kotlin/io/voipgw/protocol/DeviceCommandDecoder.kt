package io.voipgw.protocol

/** Only Android's supported v1 command ingress. A decoded frame supplies no device authority. */
object DeviceCommandDecoder {
    val probeNames: List<String> = listOf("smsSend", "smsReceive", "dial", "answer", "hangup", "dtmf", "downlink", "uplink", "earlyMedia")

    enum class Kind(val wire: String) {
        SMS("sms.send"), CONFIG("config.update"), PROBE("probe.run"),
        DIAL("call.dial"), ANSWER("call.answer"), REJECT("call.reject"), HANGUP("call.hangup"), DTMF("call.dtmf")
    }

    sealed interface Frame
    sealed interface ReadyFrame : Frame
    // Preserve the identity check even for a malformed hello payload. Invalid config cannot make a connection ready.
    data class Hello(val deviceId: String?, val config: ConfigValues?) : Frame
    data class Ack(val refId: String, val ok: Boolean) : ReadyFrame

    sealed interface Action : ReadyFrame {
        val id: String
        val kind: Kind
        val original: Map<String, Any?>
    }
    data class SmsValues(val taskId: String, val slot: Int, val subId: Int?, val to: String, val body: String)
    data class ConfigValues(val heartbeatSec: Int?, val locale: String?) {
        fun strings(): Map<String, String> = buildMap {
            heartbeatSec?.let { put("heartbeatSec", it.toString()) }
            locale?.let { put("locale", it) }
        }
    }
    data class Sms(override val id: String, override val original: Map<String, Any?>, val values: SmsValues) : Action {
        override val kind = Kind.SMS
    }
    data class Config(override val id: String, override val original: Map<String, Any?>, val values: ConfigValues) : Action {
        override val kind = Kind.CONFIG
    }
    data class Probe(override val id: String, override val original: Map<String, Any?>, val names: List<String>) : Action {
        override val kind = Kind.PROBE
    }
    /** Only a typed denial path; this carries no call or media admission. */
    data class UnsupportedCall(override val id: String, override val kind: Kind, override val original: Map<String, Any?>) : Action
    data class InvalidAction(override val id: String, override val kind: Kind, override val original: Map<String, Any?>) : Action

    private val kinds = Kind.entries.associateBy { it.wire }
    private val suffix = Regex("[0-7][0-9A-HJKMNP-TV-Z]{25}")
    private val digits = Regex("[0-9*#]+")
    private val errors = setOf(
        "BAD_REQUEST", "BAD_MESSAGE", "IDEMPOTENCY_KEY_REQUIRED", "UNAUTHORIZED",
        "LOGIN_LOCKED", "NOT_FOUND", "CONFLICT", "EVENT_TOO_LARGE",
        "BINDING_INVALID", "BINDING_EXPIRED", "BINDING_RATE_LIMITED", "DEVICE_OFFLINE",
        "DEVICE_BUSY", "DEVICE_DISABLED", "CALL_NOT_ENABLED", "CAPABILITY_UNSUPPORTED",
        "SMS_PERMISSION_MISSING", "CALL_PERMISSION_MISSING", "SIM_NOT_FOUND", "SIM_AMBIGUOUS",
        "SIM_NOT_READY", "NO_DEFAULT_DEVICE", "NUMBER_INVALID", "NUMBER_EMERGENCY",
        "NUMBER_REGION", "CHANNEL_UNAVAILABLE", "CHANNEL_BUSY", "NOT_PAIRED",
        "PAIRING_INVALID", "PAIRING_LOCKED", "CALL_NOT_RINGING", "CALL_NOT_ACTIVE",
        "CALL_NOT_FOUND", "TIMEOUT_UNKNOWN", "INTERNAL"
    )

    fun decode(text: String): Frame? {
        val message = DeviceCommandJson.objectOrNull(text) ?: return null
        val id = message["id"] as? String ?: return null
        val type = message["type"] as? String ?: return null
        if (integer(message["v"]) != 1L || !validId(id, "cmd") || !timestamp(message["ts"])) return null
        val payload = objectValue(message["payload"])
        return when (type) {
            "hello.ok" -> {
                val device = payload?.get("deviceId") as? String
                val config = if (payload != null && timestamp(payload["serverTime"])) {
                    objectValue(payload["config"])?.let { config(it, complete = true) }
                } else null
                Hello(device?.takeIf { validId(it, "dev") }, config)
            }
            "ack" -> payload?.let(::ack)
            else -> payload?.let { action(id, type, it) }
        }
    }

    /** Revalidate the same typed payload after reading it from the durable SMS queue. */
    fun decodeQueuedSms(text: String): SmsValues? = DeviceCommandJson.objectOrNull(text)?.let(::sms)

    /** Valid SMS reservations keep their existing queue encoding. Other commands keep original fields
     * so a malformed value, including an exact numeric token, cannot alias an admitted request. */
    fun ledgerPayload(action: Action, quote: (String) -> String): String {
        val sms = (action as? Sms)?.values
        val payload = if (sms == null) action.original else linkedMapOf(
            "taskId" to sms.taskId, "slot" to sms.slot, "subId" to sms.subId, "to" to sms.to, "body" to sms.body
        )
        // Legacy SMS rejections retained source field order; other ledgers sorted their keys.
        return DeviceCommandJson.encodeObject(payload, sortKeys = action.kind != Kind.SMS, quote = quote)
    }

    internal fun action(id: String, type: String, payload: Map<String, Any?>): Action? {
        if (!validId(id, "cmd")) return null
        val kind = kinds[type] ?: return null
        val accepted: Action? = when (kind) {
            Kind.SMS -> sms(payload)?.let { Sms(id, payload, it) }
            Kind.CONFIG -> config(payload)?.let { Config(id, payload, it) }
            Kind.PROBE -> probes(payload)?.let { Probe(id, payload, it) }
            else -> if (supportedCallShape(kind, payload)) UnsupportedCall(id, kind, payload) else null
        }
        return accepted ?: InvalidAction(id, kind, payload)
    }

    private fun ack(payload: Map<String, Any?>): Ack? {
        val ref = payload["refId"] as? String ?: return null
        val ok = payload["ok"] as? Boolean ?: return null
        if (!validId(ref, "evt") || !payload.containsKey("error")) return null
        val error = payload["error"]
        if (ok && error != null || !ok && (error !is String || error !in errors)) return null
        return Ack(ref, ok)
    }

    private fun sms(payload: Map<String, Any?>): SmsValues? {
        val task = payload["taskId"] as? String ?: return null
        val slot = int(payload["slot"]) ?: return null
        val to = nonblank(payload["to"])?.takeIf { it.length <= 64 && '\u0000' !in it } ?: return null
        val body = nonblank(payload["body"])?.takeIf { it.length <= 10_000 && '\u0000' !in it } ?: return null
        if (!validId(task, "tsk") || slot < 0 || !subscription(payload)) return null
        return SmsValues(task, slot, int(payload["subId"]), to, body)
    }

    private fun config(payload: Map<String, Any?>, complete: Boolean = false): ConfigValues? {
        if (ConfigUpdate.error(payload) != null) return null
        val heartbeat = int(payload["heartbeatSec"])
        val locale = payload["locale"] as? String
        if (complete && (heartbeat == null || locale == null)) return null
        return ConfigValues(heartbeat, locale)
    }

    private fun probes(payload: Map<String, Any?>): List<String>? {
        val items = payload["items"] as? List<*> ?: return null
        if (payload.size != 1 || items.size !in 1..probeNames.size) return null
        val names = items.map { it as? String ?: return null }
        return names.takeIf { it.toSet().size == it.size && it.all(probeNames::contains) }
    }

    private fun supportedCallShape(kind: Kind, payload: Map<String, Any?>): Boolean {
        if (!validId(payload["callId"], "cal")) return false
        if (payload.containsKey("generation") && !validId(payload["generation"], "gen")) return false
        return when (kind) {
            Kind.DIAL -> (int(payload["slot"]) ?: -1) >= 0 && subscription(payload) && nonblank(payload["to"]) != null && media(payload)
            Kind.ANSWER -> media(payload)
            Kind.DTMF -> (payload["digits"] as? String)?.let(digits::matches) == true
            Kind.HANGUP, Kind.REJECT -> true
            else -> false
        }
    }

    private fun media(payload: Map<String, Any?>): Boolean {
        val value = objectValue(payload["media"]) ?: return false
        return validId(value["sessionId"], "ses") && validId(value["legId"], "leg") &&
            nonblank(value["path"]) != null && integer(value["format"]) == 2L
    }
    private fun subscription(payload: Map<String, Any?>): Boolean =
        payload.containsKey("subId") && (payload["subId"] == null || int(payload["subId"]) != null)
    private fun validId(value: Any?, prefix: String): Boolean = value is String && value.length == 30 &&
        value.startsWith(prefix + "_") && suffix.matches(value.substring(4))
    private fun nonblank(value: Any?): String? = (value as? String)?.takeIf { it.isNotBlank() }
    private fun timestamp(value: Any?): Boolean = integer(value)?.let { it in 0L..8_640_000_000_000_000L } == true
    private fun integer(value: Any?): Long? = when (value) { is Int -> value.toLong(); is Long -> value; else -> null }
    private fun int(value: Any?): Int? = integer(value)?.takeIf { it in Int.MIN_VALUE.toLong()..Int.MAX_VALUE.toLong() }?.toInt()

    // These maps are made only by DeviceCommandJson, which admits string keys and rejects duplicates.
    @Suppress("UNCHECKED_CAST")
    private fun objectValue(value: Any?): Map<String, Any?>? = value as? Map<String, Any?>
}
