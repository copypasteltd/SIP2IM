package io.voipgw.gateway.sms

import org.junit.Assert.*
import org.junit.Test

class SmsBroadcastDecoderTest {
    @Test fun ordinaryLong106AndAlphanumericSendersPassSingleAndMultipartUnchanged() {
        for (sender in listOf("13800138000", "106", "10690000000000000000", "ALIYUN", "Aliyun-SMS", "+861069", "")) {
            for (count in 1..3) {
                val result = SmsBroadcastDecoder.decode(Array(count) { byteArrayOf(it.toByte()) }) { bytes ->
                    SmsBroadcastDecoder.Part(sender, "part" + bytes.single(), 100 + bytes.single().toLong())
                }
                assertEquals(sender, result.message?.from)
                assertEquals((0 until count).joinToString("") { "part$it" }, result.message?.body)
                assertEquals(count, result.message?.parts)
                assertEquals(100L, result.message?.receivedAt)
                assertEquals(SmsReceiveDiagnostics.Reason.NONE, result.reason)
            }
        }
    }
    @Test fun nullPduTypeDecodeExceptionAndNullableFieldsUseFixedReasons() {
        assertEquals(SmsReceiveDiagnostics.Reason.PDUS_UNAVAILABLE, SmsBroadcastDecoder.decode(null) { error("decode") }.reason)
        assertEquals(SmsReceiveDiagnostics.Reason.EMPTY_PARTS, SmsBroadcastDecoder.decode(emptyArray<Any>()) { error("decode") }.reason)
        assertEquals(SmsReceiveDiagnostics.Reason.PDU_TYPE, SmsBroadcastDecoder.decode(arrayOf("bad")) { error("decode") }.reason)
        assertEquals(SmsReceiveDiagnostics.Reason.PDU_NULL, SmsBroadcastDecoder.decode(arrayOf(byteArrayOf())) { null }.reason)
        assertEquals(SmsReceiveDiagnostics.Reason.DECODE_EXCEPTION, SmsBroadcastDecoder.decode(arrayOf(byteArrayOf())) { throw IllegalStateException("sensitive message") }.reason)
        assertEquals(SmsReceiveDiagnostics.Reason.SENDER_NULL, SmsBroadcastDecoder.decode(arrayOf(byteArrayOf())) { SmsBroadcastDecoder.Part(null, "body", 0) }.reason)
        assertEquals(SmsReceiveDiagnostics.Reason.BODY_NULL, SmsBroadcastDecoder.decode(arrayOf(byteArrayOf())) { SmsBroadcastDecoder.Part("sender", null, 0) }.reason)
    }
    @Test fun mixedSenderBroadcastRejectedWithoutPartialMessage() {
        val result = SmsBroadcastDecoder.decode(arrayOf(byteArrayOf(1), byteArrayOf(2))) {
            SmsBroadcastDecoder.Part(it.single().toString(), "body", 0)
        }
        assertNull(result.message); assertEquals(SmsReceiveDiagnostics.Reason.MIXED_SENDERS, result.reason)
    }
    @Test fun diagnosticsKeepOnlyCurrentFixedCountsAndReason() {
        val before = SmsReceiveDiagnostics.snapshot()
        SmsReceiveDiagnostics.received()
        SmsReceiveDiagnostics.reject(SmsReceiveDiagnostics.Reason.PDU_NULL)
        SmsReceiveDiagnostics.reject(SmsReceiveDiagnostics.Reason.DECODE_EXCEPTION)
        val after = SmsReceiveDiagnostics.snapshot()
        assertEquals(before.broadcasts + 1, after.broadcasts)
        assertEquals(before.rejected + 2, after.rejected)
        assertEquals(SmsReceiveDiagnostics.Reason.DECODE_EXCEPTION, after.lastReason)
    }
}
