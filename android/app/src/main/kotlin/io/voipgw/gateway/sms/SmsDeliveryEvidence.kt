package io.voipgw.gateway.sms

import android.app.Activity

/** Non-null values identify a delivery lane armed for this part; legacy values are not evidence. */
internal sealed class SmsDeliveryEvidence {
    object Waiting : SmsDeliveryEvidence()
    object Conflict : SmsDeliveryEvidence()
    data class Final(val delivered: Boolean, val messageReference: Int) : SmsDeliveryEvidence() {
        init { require(messageReference in 0..255) }
    }

    val stored: Int get() = when (this) {
        Waiting -> 10
        Conflict -> 13
        is Final -> (if (delivered) 0x100 else 0x200) + messageReference
    }

    fun mergeReport(incoming: Final): SmsDeliveryEvidence = if (this == Waiting || this == incoming) incoming else Conflict

    companion object {
        fun fromStored(value: Int): SmsDeliveryEvidence? = when (value) {
            10 -> Waiting
            13 -> Conflict
            in 0x100..0x1FF -> Final(true, value - 0x100)
            in 0x200..0x2FF -> Final(false, value - 0x200)
            else -> null
        }
    }
}

/** Strict subset of 3GPP TS 23.040 SMS-STATUS-REPORT (SMSC-prefixed PDU for an SMS-SUBMIT). */
internal data class SmsDeliveryReport(val recipient: String, val evidence: SmsDeliveryEvidence.Final) {
    companion object {
        fun fromCallback(resultCode: Int, format: String?, pdu: ByteArray?): SmsDeliveryReport? {
            // RESULT_OK only says telephony supplied a report. Never guess a radio format.
            if (resultCode != Activity.RESULT_OK || format != "3gpp" || pdu == null || pdu.size !in 21..64) return null
            val smscLength = pdu.octet(0)
            if (smscLength !in 0..11 || 1 + smscLength + 4 > pdu.size) return null
            if (smscLength != 0) {
                if (smscLength < 2 || !numericAddressType(pdu.octet(1))) return null
                val digits = 2 * (smscLength - 1) - if (pdu.octet(smscLength) ushr 4 == 0xF) 1 else 0
                if (bcdAddress(pdu, 2, digits) == null) return null
            }
            val tpdu = 1 + smscLength
            // MTI=STATUS-REPORT, SRQ=SMS-SUBMIT, no UDHI/other flags; either MMS value is fine.
            if ((pdu.octet(tpdu) and 0xFB) != 0x02) return null
            val digitCount = pdu.octet(tpdu + 2)
            val addressType = pdu.octet(tpdu + 3)
            if (digitCount !in 1..20 || !numericAddressType(addressType)) return null
            val timestamps = tpdu + 4 + (digitCount + 1) / 2
            val status = timestamps + 14
            // Accept absent TP-PI or a single TP-PI declaring no optional fields.
            if (pdu.size != status + 1 && (pdu.size != status + 2 || pdu.octet(status + 1) != 0)) return null
            val address = bcdAddress(pdu, tpdu + 4, digitCount) ?: return null
            if (!validTimestamp(pdu, timestamps) || !validTimestamp(pdu, timestamps + 7)) return null
            val delivered = when (pdu.octet(status)) {
                0x00 -> true // Short message received by the SME.
                in 0x40..0x49, in 0x60..0x65 -> false // Standard final errors.
                else -> return null // Includes retries, reserved values, and forwarding without confirmation.
            }
            return SmsDeliveryReport(if (addressType == 0x91) "+$address" else address,
                SmsDeliveryEvidence.Final(delivered, pdu.octet(tpdu + 1)))
        }

        // Known numeric ISDN address forms only; no alphanumeric or speculative normalization.
        private fun numericAddressType(value: Int): Boolean = value == 0x81 || value == 0x91 || value == 0xA1

        private fun bcdAddress(pdu: ByteArray, start: Int, digits: Int): String? {
            val address = StringBuilder(digits)
            for (index in 0 until digits) {
                val octet = pdu.octet(start + index / 2)
                val digit = if (index % 2 == 0) octet and 0xF else octet ushr 4
                if (digit > 9) return null
                address.append(('0'.code + digit).toChar())
            }
            if (digits % 2 != 0 && pdu.octet(start + digits / 2) ushr 4 != 0xF) return null
            return address.toString()
        }

        private fun validTimestamp(pdu: ByteArray, start: Int): Boolean {
            fun decimal(index: Int): Int? {
                val raw = pdu.octet(start + index)
                val tens = raw and 0xF
                val units = raw ushr 4
                return if (tens <= 9 && units <= 9) tens * 10 + units else null
            }
            val year = decimal(0) ?: return false
            val lastDay = when (decimal(1)) {
                1, 3, 5, 7, 8, 10, 12 -> 31
                4, 6, 9, 11 -> 30
                2 -> if (year % 4 == 0) 29 else 28
                else -> return false
            }
            // The low semi-octet of the zone contains a sign bit; only validate its shape.
            return (decimal(2) ?: return false) in 1..lastDay && (decimal(3) ?: return false) in 0..23 &&
                (decimal(4) ?: return false) in 0..59 && (decimal(5) ?: return false) in 0..59 &&
                pdu.octet(start + 6) ushr 4 <= 9
        }

        private fun ByteArray.octet(index: Int): Int = this[index].toInt() and 0xFF
    }
}

internal data class SmsCallbackPart(val sent: SmsPartEvidence?, val delivery: SmsDeliveryEvidence?)

/** Project only evidence for the one original claim. A negative report is not a failed send. */
internal object SmsCallbackEvidence {
    data class Result(val state: String, val errorCode: String? = null)
    private enum class DeliveryVerdict { DELIVERED, CONFLICT }
    private data class Verdict(val send: SmsSendEvidence?, val delivery: DeliveryVerdict? = null) {
        val conflicted get() = send == SmsSendEvidence.CONFLICT || delivery == DeliveryVerdict.CONFLICT
    }

    fun newResults(
        before: Collection<SmsCallbackPart>, after: Collection<SmsCallbackPart>, previouslyEmitted: String?
    ): List<Result> {
        val previous = verdict(before)
        val current = verdict(after)
        if (current == previous) return emptyList()
        val results = mutableListOf<Result>()
        // Preserve the independent send verdict even if delivery already conflicted. Core
        // keeps any previously emitted conflict sticky while retaining the source events.
        val send = current.send
        if (send != null && send != SmsSendEvidence.CONFLICT && send != previous.send) {
            results.add(Result(send.state, send.errorCode))
        }
        if (current.conflicted && !previous.conflicted) {
            results.add(Result(SmsSendEvidence.CONFLICT.state, SmsSendEvidence.CONFLICT.errorCode))
        } else if (!current.conflicted && current.delivery == DeliveryVerdict.DELIVERED &&
            previous.delivery != DeliveryVerdict.DELIVERED &&
            (previouslyEmitted == "sent" || results.lastOrNull()?.state == "sent")) {
            results.add(Result("delivered"))
        }
        return results
    }

    private fun verdict(parts: Collection<SmsCallbackPart>): Verdict {
        val send = SmsSendEvidence.aggregate(parts.map { it.sent })
        // No delivery evidence is admissible unless the whole original roster was armed.
        if (parts.any { it.delivery == null }) return Verdict(send)
        val deliveredReferences = mutableSetOf<Int>()
        for ((sent, delivery) in parts) {
            if (delivery == SmsDeliveryEvidence.Conflict) return Verdict(send, DeliveryVerdict.CONFLICT)
            if (delivery is SmsDeliveryEvidence.Final && delivery.delivered) {
                if (sent == SmsPartEvidence.FAILED) return Verdict(send, DeliveryVerdict.CONFLICT)
                deliveredReferences.add(delivery.messageReference)
            }
        }
        // A single network report must not count for multiple parts, even if a platform
        // delivers it to more than one intent. Reused references are inconclusive here.
        val delivered = send == SmsSendEvidence.SENT && deliveredReferences.size == parts.size
        return Verdict(send, if (delivered) DeliveryVerdict.DELIVERED else null)
    }
}
