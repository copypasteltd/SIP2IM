package io.voipgw.gateway.sms

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.provider.Telephony
import android.telephony.CarrierConfigManager
import android.telephony.SmsMessage
import android.telephony.SubscriptionManager
import io.voipgw.gateway.core.Outbox
import io.voipgw.gateway.core.OutboxWake
import org.json.JSONObject

/** Only processes the system-delivered SMS_RECEIVED broadcast; never sends SMS. */
class SmsReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        // The manifest requires BROADCAST_SMS of the sender; do not accept another action.
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        SmsReceiveDiagnostics.received()
        val observedAt = System.currentTimeMillis()
        val extras = try { intent.extras } catch (_: RuntimeException) { null }
            ?: return SmsReceiveDiagnostics.reject(SmsReceiveDiagnostics.Reason.EXTRAS_UNAVAILABLE)
        val pdus = try { extras.get("pdus") as? Array<*> } catch (_: RuntimeException) { null }
        val format = try { extras.getString("format") } catch (_: RuntimeException) { null }
        val decoded = SmsBroadcastDecoder.decode(pdus) { bytes ->
            val sms = if (Build.VERSION.SDK_INT >= 23) SmsMessage.createFromPdu(bytes, format) else SmsMessage.createFromPdu(bytes)
            sms?.let { SmsBroadcastDecoder.Part(it.originatingAddress, it.messageBody, it.timestampMillis) }
        }
        val message = decoded.message ?: return SmsReceiveDiagnostics.reject(decoded.reason)
        // Public extra names can be present, but SMS_RECEIVED does not guarantee them.
        // Never substitute the current/default subscription or infer slot zero.
        val observation = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            SmsInboundObservation.fromExtras(observedAt, format,
                extras.observedExtra(SubscriptionManager.EXTRA_SUBSCRIPTION_INDEX),
                extras.observedExtra(CarrierConfigManager.EXTRA_SLOT_INDEX))
        } else SmsInboundObservation.fromExtras(observedAt, format, null, null)
        val broadcast = JSONObject().put("source", "android_sms_received")
            .put("observedAt", observation.observedAt ?: JSONObject.NULL)
            .put("pduFormat", observation.pduFormat ?: JSONObject.NULL)
        val payload = JSONObject().put("subId", observation.subId ?: JSONObject.NULL)
            .put("slot", observation.slot ?: JSONObject.NULL)
            .put("from", message.from).put("fromKind", "unknown").put("body", message.body)
            .put("receivedAt", message.receivedAt).put("parts", message.parts).put("broadcast", broadcast)
        val committed = try { Outbox.shared(context).enqueueInboundSms(payload.toString()) }
        catch (_: RuntimeException) { return SmsReceiveDiagnostics.reject(SmsReceiveDiagnostics.Reason.ENQUEUE_FAILED) }
        // An existing listener wins. If post-commit notification is uncertain, do not also start a service.
        val signalled = try { OutboxWake.notifyCommitted() } catch (_: RuntimeException) {
            return SmsReceiveDiagnostics.reject(SmsReceiveDiagnostics.Reason.NOTIFY_UNCONFIRMED)
        }
        if (!signalled) try { InboundSmsWake.request(context, committed) } catch (_: RuntimeException) {
            SmsReceiveDiagnostics.reject(SmsReceiveDiagnostics.Reason.WAKE_UNCONFIRMED)
        }
    }

    @Suppress("DEPRECATION") // Read the actual Bundle value; an absent or mistyped extra has no default.
    private fun Bundle.observedExtra(key: String): Any? = try { get(key) } catch (_: RuntimeException) { null }
}
