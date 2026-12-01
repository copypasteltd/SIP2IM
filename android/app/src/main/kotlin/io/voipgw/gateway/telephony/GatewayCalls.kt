package io.voipgw.gateway.telephony

import android.annotation.SuppressLint
import android.annotation.TargetApi
import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.telecom.Call
import android.telecom.DisconnectCause
import android.telecom.InCallService
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.telecom.VideoProfile
import android.telephony.SubscriptionManager
import android.telephony.TelephonyManager
import org.json.JSONObject

/**
 * The gateway's single cellular call. Telecom reports calls through the companion
 * InCallService; Core commands act on the same Call object. Only incoming calls and
 * calls the gateway itself dialed are handled; a second concurrent call is ignored.
 */
@TargetApi(33)
object GatewayCalls {
    class Media(val sessionId: String, val legId: String, val path: String)
    private class Active(val callId: String, val generation: String?, val incoming: Boolean) {
        var call: Call? = null
        var media: Media? = null
        var number: String? = null
        var audio = false
        var lastState: String? = null
    }
    /** Supplied by GatewayService: persist an outbox event, and the current origin/token for media. */
    interface Host {
        fun emit(type: String, payload: JSONObject)
        fun mediaUrl(path: String): Pair<String, String>?
        fun context(): Context
    }

    @Volatile var host: Host? = null
    private var current: Active? = null
    private var service: InCallService? = null
    private val main = Handler(Looper.getMainLooper())
    private val callback = object : Call.Callback() {
        override fun onStateChanged(call: Call, state: Int) = main.post { stateChanged(call) }.let { }
    }

    @Synchronized fun bound(inCall: InCallService?) { service = inCall }

    @Synchronized fun callAdded(call: Call) {
        val active = current
        @Suppress("DEPRECATION") val state = call.state
        if (active != null && active.call == null && !active.incoming && (state == Call.STATE_DIALING || state == Call.STATE_CONNECTING || state == Call.STATE_SELECT_PHONE_ACCOUNT)) {
            active.call = call
            call.registerCallback(callback)
            stateChanged(call)
            return
        }
        if (active != null || state != Call.STATE_RINGING) return
        val next = Active(newId("cal"), newId("gen"), true)
        next.call = call
        next.number = call.details.handle?.schemeSpecificPart
        current = next
        call.registerCallback(callback)
        val from = next.number
        val (subId, slot) = subscriptionOf(call.details.accountHandle)
        next.lastState = "ringing"
        host?.emit("call.incoming", JSONObject().put("callId", next.callId).put("generation", next.generation)
            .put("subId", subId ?: JSONObject.NULL).put("slot", slot ?: JSONObject.NULL)
            .put("from", from ?: JSONObject.NULL).put("fromKind", numberKind(from)))
    }

    @Synchronized fun callRemoved(call: Call) {
        val active = current ?: return
        if (active.call === call) finish(active, call)
    }

    @Synchronized private fun stateChanged(call: Call) {
        val active = current ?: return
        if (active.call !== call) return
        @Suppress("DEPRECATION")
        when (call.state) {
            Call.STATE_DIALING, Call.STATE_CONNECTING -> report(active, "dialing", null)
            Call.STATE_ACTIVE -> {
                report(active, "active", null)
                startAudio(active)
            }
            Call.STATE_DISCONNECTED -> finish(active, call)
        }
    }

    private fun finish(active: Active, call: Call) {
        stopAudio(active)
        val cause = when (call.details.disconnectCause?.code) {
            DisconnectCause.REMOTE -> "remote_hangup"
            DisconnectCause.LOCAL -> "local_hangup"
            DisconnectCause.REJECTED -> "rejected"
            DisconnectCause.BUSY -> "busy"
            DisconnectCause.MISSED -> "no_answer"
            DisconnectCause.ERROR -> "network_error"
            DisconnectCause.CANCELED -> "cancelled"
            else -> "unknown"
        }
        report(active, "disconnected", cause)
        try { call.unregisterCallback(callback) } catch (_: Exception) { }
        if (current === active) current = null
    }

    private fun report(active: Active, state: String, cause: String?) {
        if (active.lastState == state) return
        active.lastState = state
        host?.emit("call.state", JSONObject().put("callId", active.callId)
            .also { if (active.generation != null) it.put("generation", active.generation) }
            .put("state", state).put("cause", cause ?: JSONObject.NULL))
    }

    private fun startAudio(active: Active) {
        val media = active.media ?: return
        if (active.audio) return
        val target = host?.mediaUrl(media.path) ?: return
        // Do not mute the call: telecom mute reaches the modem and silences the uplink, including the
        // audio injected through call redirection (the far end heard nothing). In MODE_CALL_REDIRECT the
        // phone microphone is already replaced by the redirected track.
        active.audio = CallAudioClient.start(target.first, target.second)
    }

    private fun stopAudio(active: Active) {
        if (!active.audio) return
        active.audio = false
        CallAudioClient.stop()
    }

    private fun matching(callId: String): Active? = current?.takeIf { it.callId == callId }

    /** Returns an ACK error code, or "" when the command was submitted. */
    @Synchronized fun answer(callId: String, media: Media): String {
        val active = matching(callId) ?: return "CALL_NOT_FOUND"
        val call = active.call ?: return "CALL_NOT_FOUND"
        @Suppress("DEPRECATION") if (call.state != Call.STATE_RINGING) return "CALL_NOT_RINGING"
        if (!CallAudioClient.isSetUp()) return "CAPABILITY_UNSUPPORTED"
        active.media = media
        call.answer(VideoProfile.STATE_AUDIO_ONLY)
        return ""
    }

    @Synchronized fun reject(callId: String): String {
        val active = matching(callId) ?: return "CALL_NOT_FOUND"
        val call = active.call ?: return "CALL_NOT_FOUND"
        @Suppress("DEPRECATION") if (call.state != Call.STATE_RINGING) return "CALL_NOT_RINGING"
        call.reject(false, null)
        return ""
    }

    @Synchronized fun hangup(callId: String): String {
        val active = matching(callId) ?: return "CALL_NOT_FOUND"
        val call = active.call ?: run { current = null; return "" }
        call.disconnect()
        return ""
    }

    @Synchronized fun dtmf(callId: String, digits: String): String {
        val active = matching(callId) ?: return "CALL_NOT_FOUND"
        val call = active.call ?: return "CALL_NOT_ACTIVE"
        @Suppress("DEPRECATION") if (call.state != Call.STATE_ACTIVE) return "CALL_NOT_ACTIVE"
        var delay = 0L
        for (digit in digits) {
            main.postDelayed({ call.playDtmfTone(digit) }, delay)
            main.postDelayed({ call.stopDtmfTone() }, delay + 150)
            delay += 250
        }
        return ""
    }

    @SuppressLint("MissingPermission")
    @Synchronized fun dial(callId: String, generation: String?, slot: Int, subId: Int?, to: String, media: Media): String {
        if (current != null) return "DEVICE_BUSY"
        if (EmergencyGuard.isEmergency(to)) return "NUMBER_EMERGENCY"
        if (!CallAudioClient.isSetUp()) return "CAPABILITY_UNSUPPORTED"
        val context = host?.context() ?: return "INTERNAL"
        val telecom = context.getSystemService(TelecomManager::class.java) ?: return "INTERNAL"
        val account = accountFor(context, slot, subId) ?: return "SIM_NOT_READY"
        val next = Active(callId, generation, false).also { it.media = media; it.number = to }
        current = next
        return try {
            telecom.placeCall(Uri.fromParts("tel", to, null), Bundle().apply { putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, account) })
            ""
        } catch (_: SecurityException) { current = null; "CALL_PERMISSION_MISSING" }
        catch (_: Exception) { current = null; "INTERNAL" }
    }

    @SuppressLint("MissingPermission")
    private fun accountFor(context: Context, slot: Int, subId: Int?): PhoneAccountHandle? = try {
        val telecom = context.getSystemService(TelecomManager::class.java)
        val telephony = context.getSystemService(TelephonyManager::class.java)
        val wanted = subId ?: context.getSystemService(SubscriptionManager::class.java)
            ?.getActiveSubscriptionInfoForSimSlotIndex(slot)?.subscriptionId
        telecom.callCapablePhoneAccounts.firstOrNull { telephony.getSubscriptionId(it) == wanted }
    } catch (_: Exception) { null }

    @SuppressLint("MissingPermission")
    private fun subscriptionOf(handle: PhoneAccountHandle?): Pair<Int?, Int?> {
        if (handle == null) return null to null
        return try {
            val context = host?.context() ?: return null to null
            val subId = context.getSystemService(TelephonyManager::class.java)?.getSubscriptionId(handle)?.takeIf { it >= 0 }
            val slot = subId?.let { context.getSystemService(SubscriptionManager::class.java)?.getActiveSubscriptionInfo(it)?.simSlotIndex }
            subId to slot?.takeIf { it >= 0 }
        } catch (_: Exception) { null to null }
    }

    private fun numberKind(number: String?): String = when {
        number == null -> "unknown"
        number.startsWith("+") -> "e164"
        number.filter(Char::isDigit).length in 3..6 -> "short"
        else -> "unknown"
    }

    private fun newId(prefix: String): String = prefix + "_" + io.voipgw.protocol.Identifiers.event().removePrefix("evt_")
}
