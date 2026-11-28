package io.voipgw.protocol

/** Compatibility entry point for callers that already decoded an action payload. */
object CommandValidation {
    fun valid(id: String, type: String, p: Map<String, Any?>): Boolean =
        DeviceCommandDecoder.action(id, type, p)?.let { it !is DeviceCommandDecoder.InvalidAction } == true
}
