package io.voipgw.gateway.sms

import android.Manifest
import android.app.PendingIntent
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.telephony.SmsManager

/** Low-level adapter. Call only after validation and durable task reservation. */
internal class SmsSender(private val context: Context) {
    enum class Result(val queuedError: String? = null) {
        PERMISSION_MISSING("SMS_PERMISSION_MISSING"), DEVICE_UNSUPPORTED("CAPABILITY_UNSUPPORTED"),
        SUBSCRIPTION_UNSUPPORTED("SIM_NOT_READY"), PREPARATION_FAILED("INTERNAL"),
        NOT_SUBMITTED, SUBMITTED, UNKNOWN
    }

    fun unavailable(): Result? = preflight(
        context.checkCallingOrSelfPermission(Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED
    ) {
        // MIUI 14 (API 33) omits FEATURE_TELEPHONY_MESSAGING although SMS works; accept either declaration.
        val pm = context.packageManager
        pm.hasSystemFeature(PackageManager.FEATURE_TELEPHONY) ||
            (Build.VERSION.SDK_INT >= 33 && pm.hasSystemFeature(PackageManager.FEATURE_TELEPHONY_MESSAGING))
    }

    fun submit(
        attempt: SmsSendAttempt, to: String, body: String, subscriptionId: Int?,
        claim: (Int) -> Boolean, dispatch: (() -> Unit) -> Boolean
    ): Result {
        require(to.isNotBlank() && body.isNotBlank())
        unavailable()?.let { return it }
        if (!supportsSubscription(Build.VERSION.SDK_INT, subscriptionId)) return Result.SUBSCRIPTION_UNSUPPORTED
        return try {
            val manager = if (Build.VERSION.SDK_INT >= 22) SmsManager.getSmsManagerForSubscriptionId(subscriptionId!!) else SmsManager.getDefault()
            val parts = manager.divideMessage(body)
            if (parts.isEmpty()) return Result.PREPARATION_FAILED
            val sent = ArrayList<PendingIntent>(parts.size)
            for (index in parts.indices) sent.add(SmsCallbackReceiver.pendingSent(context, attempt, index))
            // Claim failure may be an uncertain commit. Never proceed to the modem.
            val claimed = try { claim(parts.size) } catch (_: Exception) { return Result.UNKNOWN }
            if (!claimed) return Result.NOT_SUBMITTED
            // Do not recreate (or cancel) delivery tokens on a rejected duplicate claim.
            val delivery = prepareDelivery(attempt, parts.indices)
            var deliveryHandedOff = false
            try {
                // The optional observation must be durable before Android can call back. If it
                // cannot be armed, keep the original one-shot send path without delivery intents.
                val armed = delivery?.takeIf {
                    try { SmsTaskStore(context).armDelivery(attempt, parts.size) } catch (_: Exception) { false }
                }
                try {
                    if (dispatch {
                        deliveryHandedOff = armed != null
                        // MIUI / HyperOS asks for per-message consent from third-party apps only while
                        // "MIUI / system optimization" is on. Only then send as the Shizuku shell identity;
                        // otherwise (and whenever the shell provably did not send) use the normal path.
                        val shell = if (Build.VERSION.SDK_INT >= 33 && subscriptionId != null && miuiConsentExpected())
                            io.voipgw.gateway.telephony.CallAudioClient.sendSms(subscriptionId, to, ArrayList(parts), ArrayList(sent), armed?.let { ArrayList(it) })
                            else io.voipgw.gateway.telephony.CallAudioClient.SmsOutcome.NOT_SUBMITTED
                        when (shell) {
                            io.voipgw.gateway.telephony.CallAudioClient.SmsOutcome.SUBMITTED -> Unit
                            io.voipgw.gateway.telephony.CallAudioClient.SmsOutcome.NOT_SUBMITTED -> manager.sendMultipartTextMessage(to, null, parts, sent, armed)
                            io.voipgw.gateway.telephony.CallAudioClient.SmsOutcome.UNKNOWN -> throw IllegalStateException("SMS submission outcome unknown")
                        }
                    }) Result.SUBMITTED else Result.NOT_SUBMITTED
                } catch (_: Exception) { Result.UNKNOWN }
            } finally {
                // Do not cancel a handed-off intent even if the submission outcome is unknown.
                if (!deliveryHandedOff && delivery != null) cancelDelivery(delivery)
            }
        } catch (_: SecurityException) {
            Result.PERMISSION_MISSING
        } catch (_: UnsupportedOperationException) {
            Result.DEVICE_UNSUPPORTED
        } catch (_: Exception) {
            Result.PREPARATION_FAILED
        }
    }

    private fun prepareDelivery(attempt: SmsSendAttempt, indices: IntRange): ArrayList<PendingIntent>? {
        val intents = ArrayList<PendingIntent>()
        return try {
            if (!context.getSharedPreferences("gateway", Context.MODE_PRIVATE)
                    .getBoolean(DELIVERY_REPORTS_PREFERENCE, false)) return null
            for (index in indices) intents.add(SmsCallbackReceiver.pendingDelivery(context, attempt, index))
            intents
        } catch (_: Exception) {
            cancelDelivery(intents)
            null
        }
    }

    private fun cancelDelivery(intents: List<PendingIntent>) {
        for (intent in intents) try { intent.cancel() } catch (_: Exception) { /* Never change send outcome. */ }
    }

    companion object {
        // App-local, checked once for a new submission. Never use this to filter old callbacks.
        internal const val DELIVERY_REPORTS_PREFERENCE = "smsDeliveryReportsEnabled"

        /** True on MIUI / HyperOS while MIUI ("system") optimization is enabled; absent means enabled. */
        internal fun miuiConsentExpected(property: (String, String) -> String = ::systemProperty): Boolean {
            val miui = property("ro.miui.ui.version.name", "").isNotEmpty() || property("ro.mi.os.version.name", "").isNotEmpty()
            return miui && property("persist.sys.miui_optimization", "true") != "false"
        }

        private fun systemProperty(key: String, default: String): String = try {
            Class.forName("android.os.SystemProperties").getMethod("get", String::class.java, String::class.java)
                .invoke(null, key, default) as? String ?: default
        } catch (_: Throwable) { default }

        internal fun supportsSubscription(api: Int, subscriptionId: Int?): Boolean =
            if (api < 22) subscriptionId == null else subscriptionId != null && subscriptionId >= 0

        internal fun preflight(hasPermission: Boolean, supportsSms: () -> Boolean): Result? = when {
            !hasPermission -> Result.PERMISSION_MISSING
            !supportsSms() -> Result.DEVICE_UNSUPPORTED
            else -> null
        }
    }
}
