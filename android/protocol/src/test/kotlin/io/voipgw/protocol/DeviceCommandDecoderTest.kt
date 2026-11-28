package io.voipgw.protocol

import org.junit.Assert.*
import org.junit.Test

class DeviceCommandDecoderTest {
    private val suffix = "01ARZ3NDEKTSV4RRFFQ69G5FAV"
    private fun frame(type: String, payload: String) = """{"v":1,"id":"cmd_$suffix","type":"$type","ts":1,"payload":$payload}"""
    private fun decode(type: String, payload: String) = DeviceCommandDecoder.decode(frame(type, payload))
    private val text = """{"taskId":"tsk_$suffix","slot":0,"subId":null,"to":"+12025550100","body":"fixture"}"""
    private val quote: (String) -> String = { value -> "\"" + value + "\"" }

    @Test fun jsonMustBeBoundedUnambiguousAndNotCoerced() {
        assertNull(DeviceCommandDecoder.decode(frame("sms.send", text) + "{}"))
        assertNull(DeviceCommandDecoder.decode(frame("sms.send", text).replace("\"v\":1", "\"v\":1,\"v\":1")))
        assertNull(DeviceCommandDecoder.decode(frame("sms.send", text).replace("\"v\":1", "\"v\":\"1\"")))
        assertNull(decode("sms.send", text.replace("\"slot\":0", "\"slot\":0,\"slot\":1")))
        assertNull(decode("config.update", """{"locale":"\uD800"}"""))
        assertNull(decode("config.update", """{"locale":"en",}"""))
        assertNull(decode("config.update", "{\"locale\":" + "[".repeat(65) + "null" + "]".repeat(65) + "}"))
        assertNull(decode("config.update", "{\"locale\":\"" + "x".repeat(131_072) + "\"}"))
        assertTrue(decode("sms.send", text.replace(":0", ":0.0")) is DeviceCommandDecoder.InvalidAction)
        assertTrue(decode("sms.send", text.replace(":0", ":2147483648")) is DeviceCommandDecoder.InvalidAction)
        assertTrue(decode("sms.send", text.replace("fixture", "x".repeat(10_000))) is DeviceCommandDecoder.Sms)
        assertTrue(decode("sms.send", text.replace("fixture", "x".repeat(10_001))) is DeviceCommandDecoder.InvalidAction)
        assertTrue(decode("sms.send", text.replace("fixture", "word\\u0000word")) is DeviceCommandDecoder.InvalidAction)
        assertNull(decode("ack", """{"refId":"cmd_$suffix","ok":true,"error":null}"""))
    }

    @Test fun queuedPayloadKeepsOriginalSmsContractAndExactBody() {
        val escaped = text.replace("fixture", "SMS \\n \\uD83D\\uDE80")
        val sms = decode("sms.send", escaped) as DeviceCommandDecoder.Sms
        assertEquals("SMS \n 🚀", sms.values.body)
        assertNull(sms.values.subId)
        val simple = decode("sms.send", text) as DeviceCommandDecoder.Sms
        assertEquals(text, DeviceCommandDecoder.ledgerPayload(simple, quote))
        assertEquals(simple.values, DeviceCommandDecoder.decodeQueuedSms(text))
        assertNull(DeviceCommandDecoder.decodeQueuedSms(text.replace("\"subId\":null,", "")))
    }

    @Test fun malformedLedgerNumbersNeverRoundIntoTheSameCommand() {
        val a = decode("config.update", """{"heartbeatSec":9223372036854775808}""") as DeviceCommandDecoder.InvalidAction
        val b = decode("config.update", """{"heartbeatSec":9223372036854775809}""") as DeviceCommandDecoder.InvalidAction
        assertNotEquals(DeviceCommandDecoder.ledgerPayload(a, quote), DeviceCommandDecoder.ledgerPayload(b, quote))
        assertTrue(DeviceCommandDecoder.ledgerPayload(a, quote).contains("9223372036854775808"))
    }

    @Test fun syntaxNeverGrantsCallAuthorityAndMalformedHelloHasNoConfig() {
        assertTrue(decode("call.reject", """{"callId":"cal_$suffix"}""") is DeviceCommandDecoder.UnsupportedCall)
        assertTrue(decode("probe.run", """{"items":["smsSend","smsSend"]}""") is DeviceCommandDecoder.InvalidAction)
        assertTrue(decode("probe.run", """{"items":["not-a-probe"]}""") is DeviceCommandDecoder.InvalidAction)
        val hello = decode("hello.ok", """{"deviceId":"dev_$suffix","serverTime":1,"config":{"heartbeatSec":30}}""") as DeviceCommandDecoder.Hello
        assertEquals("dev_$suffix", hello.deviceId)
        assertNull(hello.config)
    }
}
