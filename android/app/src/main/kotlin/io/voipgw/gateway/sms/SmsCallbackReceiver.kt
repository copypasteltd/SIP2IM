package io.voipgw.gateway.sms

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build

/** Explicit, non-exported receiver; the URI selects the original claim, part and evidence lane. */
class SmsCallbackReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val receipt = SmsSendAttempt.parseReceipt(intent.dataString ?: return) ?: return
        val record: (SmsTaskStore) -> Unit = when (receipt.kind) {
            SmsSendAttempt.ReceiptKind.SENT -> {
                val evidence = SmsPartEvidence.fromSentResult(resultCode) ?: return
                val storeCallback: (SmsTaskStore) -> Unit = { it.recordPart(receipt, evidence) }
                storeCallback
            }
            SmsSendAttempt.ReceiptKind.DELIVERY -> {
                if (intent.action != DELIVERY_ACTION) return
                val report = try {
                    SmsDeliveryReport.fromCallback(resultCode, intent.getStringExtra("format"), intent.getByteArrayExtra("pdu"))
                } catch (_: RuntimeException) { null } ?: return
                val storeCallback: (SmsTaskStore) -> Unit = { it.recordDelivery(receipt, report) }
                storeCallback
            }
        }
        val pending = goAsync()
        val app = context.applicationContext
        Thread {
            try {
                for (attempt in 0 until 3) {
                    try {
                        record(SmsTaskStore(app))
                        return@Thread
                    } catch (e: Exception) {
                        android.util.Log.e("SmsCallback", "Unable to persist SMS callback, attempt "+ (attempt + 1), e)
                        if (attempt < 2) Thread.sleep(250L * (attempt + 1))
                    }
                }
            } finally { pending.finish() }
        }.start()
    }
    companion object {
        private const val DELIVERY_ACTION = "io.voipgw.gateway.sms.DELIVERY_REPORT"

        internal fun pendingSent(context: Context, attempt: SmsSendAttempt, index: Int): PendingIntent =
            pending(context, attempt.sentReceiptUri(index), if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0)

        internal fun pendingDelivery(context: Context, attempt: SmsSendAttempt, index: Int): PendingIntent =
            // Telephony adds the report PDU and format at delivery time. Before API 31 the
            // default is mutable; the fixed explicit component, action and data are not fill-ins.
            pending(context, attempt.deliveryReceiptUri(index), if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0, DELIVERY_ACTION)

        private fun pending(context: Context, uri: String, flags: Int, action: String? = null): PendingIntent {
            // Intent extras are not part of PendingIntent identity; keep the claim in data.
            val intent = Intent(context, SmsCallbackReceiver::class.java).setAction(action).setData(Uri.parse(uri))
            return PendingIntent.getBroadcast(context, 0, intent, flags)
        }
    }
}
