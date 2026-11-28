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
import android.util.Log
import io.voipgw.gateway.core.Outbox
import io.voipgw.gateway.core.OutboxWake
import io.voipgw.protocol.SmsParts
import org.json.JSONObject

/** Only processes the system-delivered SMS_RECEIVED broadcast; never sends SMS. */
class SmsReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        // The manifest requires BROADCAST_SMS of the sender; do not accept another action.
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val observedAt = System.currentTimeMillis()
        val extras = intent.extras ?: return
        val pdus = extras.get("pdus") as? Array<*> ?: return
        val format = extras.getString("format")
        val parts = ArrayList<SmsParts.Part>()
        for (raw in pdus) {
            val bytes = raw as? ByteArray ?: return
            val sms = if (Build.VERSION.SDK_INT >= 23) SmsMessage.createFromPdu(bytes, format) else SmsMessage.createFromPdu(bytes)
            if (sms == null) return
            val address = sms.originatingAddress ?: return
            parts.add(SmsParts.Part(address, sms.messageBody ?: return, sms.timestampMillis))
        }
        val message = try { SmsParts.assemble(parts) } catch (_: IllegalArgumentException) { return }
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
        catch (_: RuntimeException) {
            Log.w("SmsIntake", "Inbound SMS persistence was not confirmed; no wake requested")
            return
        }
        // An existing listener wins. If post-commit notification is uncertain, do not also start a service.
        val signalled = try { OutboxWake.notifyCommitted() } catch (_: RuntimeException) { return }
        if (!signalled) InboundSmsWake.request(context, committed)
    }

    @Suppress("DEPRECATION") // Read the actual Bundle value; an absent or mistyped extra has no default.
    private fun Bundle.observedExtra(key: String): Any? = try { get(key) } catch (_: RuntimeException) { null }
}
