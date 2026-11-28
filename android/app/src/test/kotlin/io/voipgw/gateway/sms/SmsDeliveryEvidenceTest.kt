package io.voipgw.gateway.sms

import android.app.Activity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SmsDeliveryEvidenceTest {
    private val attempt = SmsSendAttempt(
        "tsk_00000000000000000000000000",
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
    )
    private val recipient = "+8613800138000"
    private val sent = SmsPartEvidence.SENT
    private val failed = SmsPartEvidence.FAILED
    private val waiting = SmsDeliveryEvidence.Waiting
    private val delivered = SmsDeliveryEvidence.Final(true, 0x35)
    private val deliveredOther = SmsDeliveryEvidence.Final(true, 0x36)
    private val notDelivered = SmsDeliveryEvidence.Final(false, 0x35)
    private val conflict = SmsCallbackEvidence.Result("unknown", "SMS_CALLBACK_CONFLICT")

    @Test fun deliveryTokenIsSeparateAndScopesEachOriginalPart() {
        val uri = attempt.deliveryReceiptUri(1)
        assertEquals(SmsSendAttempt.Receipt(attempt, 1, SmsSendAttempt.ReceiptKind.DELIVERY), SmsSendAttempt.parseReceipt(uri))
        assertNull(SmsSendAttempt.parseSentReceipt(uri))
        assertNotEquals(uri, attempt.sentReceiptUri(1))
        assertNotEquals(uri, attempt.deliveryReceiptUri(0))
        assertNotEquals(uri, attempt.copy(taskId = "tsk_00000000000000000000000001").deliveryReceiptUri(1))
        val other = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
        assertNotEquals(uri, attempt.copy(bindingId = other).deliveryReceiptUri(1))
        assertNotEquals(uri, attempt.copy(connectionId = other).deliveryReceiptUri(1))
        for (invalid in listOf(uri.replace("/1/", "/01/"), uri.replace("/v2/", "/v1/"),
            uri.replace("/1/", "/2147483648/"), uri + "?format=3gpp", uri + "#delivered")) {
            assertNull(invalid, SmsSendAttempt.parseReceipt(invalid))
        }
    }

    @Test fun reportMustContainExplicitSupportedFinalCarrierEvidence() {
        for (status in listOf(0x01, 0x02, 0x1F, 0x20, 0x25, 0x3F, 0x4A, 0x5F, 0x66, 0x7F, 0x80)) {
            assertNull("TP-Status "+status, parse(statusPdu(status)))
        }
        val ok = statusPdu(0x00)
        assertEquals(SmsDeliveryReport(recipient, delivered), parse(ok))
        assertEquals(SmsDeliveryReport(recipient, delivered), parse(ok + byteArrayOf(0)))
        assertEquals(SmsDeliveryReport(recipient, notDelivered), parse(statusPdu(0x46)))
        assertEquals(SmsDeliveryReport(recipient, notDelivered), parse(statusPdu(0x60)))
        assertNull(parse(null))
        assertNull(parse(ok, format = null))
        assertNull(parse(ok, format = "3gpp2"))
        assertNull(parse(ok, result = Activity.RESULT_CANCELED))
    }

    @Test fun parserRejectsAmbiguousOrMalformedStatusReportShapes() {
        val ok = statusPdu(0x00)
        for (length in 0 until ok.size) assertNull(parse(ok.copyOf(length)))
        fun change(index: Int, octet: Int) = ok.copyOf().also { it[index] = octet.toByte() }
        assertNull(parse(change(0, 0xFF))) // invalid SMSC length
        assertNull(parse(change(1, 0x00))) // SMS-DELIVER, not SMS-STATUS-REPORT
        assertNull(parse(change(1, 0x22))) // report on an SMS-COMMAND
        assertNull(parse(change(3, 0x15))) // invalid recipient length
        assertNull(parse(change(4, 0xD0))) // alphanumeric recipient
        assertNull(parse(change(11, 0x00))) // missing odd-digit filler
        assertNull(parse(change(14, 0x23))) // impossible day 32
        assertNull(parse(ok + byteArrayOf(1))) // TP-PI claims an absent field
        assertNull(parse(ok + byteArrayOf(0, 0))) // unknown trailing data
    }

    @Test fun earlyReportsPersistAsEvidenceButSentMustComeFirst() {
        val receivedEarly = listOf(SmsCallbackPart(null, delivered), SmsCallbackPart(null, waiting))
        val bothDelivered = listOf(receivedEarly.first(), receivedEarly.last().copy(delivery = deliveredOther))
        assertEquals(emptyList<SmsCallbackEvidence.Result>(), SmsCallbackEvidence.newResults(receivedEarly, bothDelivered, "unknown"))
        val firstSent = listOf(bothDelivered.first().copy(sent = sent), bothDelivered.last())
        assertEquals(emptyList<SmsCallbackEvidence.Result>(), SmsCallbackEvidence.newResults(bothDelivered, firstSent, "unknown"))
        val allSent = firstSent.map { it.copy(sent = sent) }
        assertEquals(listOf(SmsCallbackEvidence.Result("sent"), SmsCallbackEvidence.Result("delivered")),
            SmsCallbackEvidence.newResults(firstSent, allSent, "unknown"))
        assertEquals(emptyList<SmsCallbackEvidence.Result>(), SmsCallbackEvidence.newResults(allSent, allSent, "delivered"))
    }

    @Test fun reportsRequireACompleteArmedRosterAndDoNotNegateSendOnFinalFailure() {
        val armed = SmsCallbackPart(sent, waiting)
        val unarmed = SmsCallbackPart(sent, null)
        val success = SmsCallbackPart(sent, delivered)
        val otherSuccess = SmsCallbackPart(sent, deliveredOther)
        val negative = SmsCallbackPart(sent, notDelivered)
        val noResult = emptyList<SmsCallbackEvidence.Result>()
        assertEquals(noResult, SmsCallbackEvidence.newResults(listOf(unarmed, armed), listOf(unarmed, success), "sent"))
        assertEquals(noResult, SmsCallbackEvidence.newResults(listOf(armed, success), listOf(negative, success), "sent"))
        assertEquals(noResult, SmsCallbackEvidence.newResults(listOf(armed, success), listOf(otherSuccess, success), "unknown"))
        assertEquals(listOf(SmsCallbackEvidence.Result("delivered")),
            SmsCallbackEvidence.newResults(listOf(armed, success), listOf(otherSuccess, success), "sent"))
        // Duplicate TP-MRs on different part intents cannot prove two deliveries.
        assertEquals(noResult, SmsCallbackEvidence.newResults(listOf(armed, success), listOf(success, success), "sent"))
        assertNull(SmsDeliveryEvidence.fromStored(0))
        assertNull(SmsDeliveryEvidence.fromStored(1))
        assertEquals(waiting, SmsDeliveryEvidence.fromStored(waiting.stored))
    }

    @Test fun contradictionsAreStickyAcrossDirectionsAndStoredValues() {
        for ((first, contrary) in listOf(delivered to notDelivered, notDelivered to delivered, delivered to deliveredOther)) {
            val original = listOf(SmsCallbackPart(sent, first), SmsCallbackPart(sent, deliveredOther))
            val prior = SmsDeliveryEvidence.fromStored(first.stored)!!
            assertEquals(first, prior.mergeReport(first))
            val crossed = prior.mergeReport(contrary)
            val contradictory = listOf(original.first().copy(delivery = crossed), original.last())
            assertEquals(SmsDeliveryEvidence.Conflict, crossed)
            assertEquals(crossed, SmsDeliveryEvidence.fromStored(crossed.stored)?.mergeReport(first))
            assertEquals(listOf(conflict), SmsCallbackEvidence.newResults(original, contradictory, if (first == delivered) "delivered" else "sent"))
            val anotherConflict = contradictory.map { it.copy(delivery = crossed) }
            assertEquals(emptyList<SmsCallbackEvidence.Result>(), SmsCallbackEvidence.newResults(contradictory, anotherConflict, "unknown"))
        }
        val seenDelivery = listOf(SmsCallbackPart(null, delivered), SmsCallbackPart(null, waiting))
        val thenSendFailure = listOf(seenDelivery.first().copy(sent = failed), seenDelivery.last())
        assertEquals(listOf(conflict), SmsCallbackEvidence.newResults(seenDelivery, thenSendFailure, "unknown"))
        assertEquals(listOf(conflict), SmsCallbackEvidence.newResults(
            listOf(SmsCallbackPart(failed, waiting), SmsCallbackPart(null, waiting)), thenSendFailure, "unknown"))
        val laterSendConflict = listOf(SmsCallbackPart(SmsPartEvidence.CONFLICT, delivered), SmsCallbackPart(sent, deliveredOther))
        val original = laterSendConflict.map { it.copy(sent = sent) }
        assertEquals(listOf(conflict), SmsCallbackEvidence.newResults(original, laterSendConflict, "delivered"))
    }

    @Test fun sendResultRemainsIndependentAfterAnEarlyDeliveryConflict() {
        val provisional = listOf(SmsCallbackPart(null, SmsDeliveryEvidence.Conflict), SmsCallbackPart(null, delivered))
        val allSent = provisional.map { it.copy(sent = sent) }
        assertEquals(listOf(SmsCallbackEvidence.Result("sent")), SmsCallbackEvidence.newResults(provisional, allSent, "unknown"))
        val prior = listOf(SmsCallbackPart(null, delivered), SmsCallbackPart(failed, waiting))
        val bothFailed = prior.map { it.copy(sent = failed) }
        assertEquals(listOf(SmsCallbackEvidence.Result("failed", "SMS_SEND_FAILED"), conflict),
            SmsCallbackEvidence.newResults(prior, bothFailed, "unknown"))
    }

    private fun parse(pdu: ByteArray?, format: String? = "3gpp", result: Int = Activity.RESULT_OK): SmsDeliveryReport? =
        SmsDeliveryReport.fromCallback(result, format, pdu)

    private fun statusPdu(status: Int) = byteArrayOf(
        0x00, // SMSC omitted
        0x02, 0x35, 0x0D, 0x91.toByte(), // SMS-STATUS-REPORT, TP-MR, 13 numeric digits, international ISDN
        0x68, 0x31, 0x08, 0x10, 0x83.toByte(), 0x00, 0xF0.toByte(),
        0x62, 0x11, 0x82.toByte(), 0x90.toByte(), 0x05, 0x00, 0x23, // SCTS
        0x62, 0x11, 0x82.toByte(), 0x90.toByte(), 0x05, 0x10, 0x23, // discharge time
        status.toByte()
    )
}
