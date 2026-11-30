package io.voipgw.gateway.platform

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.telephony.SmsManager
import io.voipgw.protocol.DeviceCommandDecoder

/** Observes local prerequisites only; never sends SMS, controls calls or opens audio. */
internal object CapabilityProber {
    val names = DeviceCommandDecoder.probeNames
    data class Observation(val result: String, val probedAt: Long, val detail: String?)
    val untested = Observation("untested", 0, null)

    fun observe(context: Context, name: String, now: Long): Observation {
        val permission = when (name) {
            "smsSend" -> Manifest.permission.SEND_SMS
            "smsReceive" -> Manifest.permission.RECEIVE_SMS
            "dial", "answer", "hangup", "dtmf" -> return CallPrerequisiteProbe.observe(context, now)
            "earlyMedia" -> return untested
            else -> return Observation("unsupported", now, "CALL_PROBE_UNAVAILABLE")
        }
        return try {
            // Some ROMs upgraded to API 33 (MIUI 14) do not declare the newer messaging feature even though
            // SMS works, so either declaration is accepted.
            val pm = context.packageManager
            val declared = pm.hasSystemFeature(PackageManager.FEATURE_TELEPHONY) ||
                (Build.VERSION.SDK_INT >= 33 && pm.hasSystemFeature(PackageManager.FEATURE_TELEPHONY_MESSAGING))
            when {
                !declared -> Observation("unsupported", now, "SMS_FEATURE_UNAVAILABLE")
                context.checkCallingOrSelfPermission(permission) != PackageManager.PERMISSION_GRANTED -> Observation("fail", now, "SMS_PERMISSION_MISSING")
                !hasSmsManager(context) -> Observation("fail", now, "SMS_SERVICE_UNAVAILABLE")
                else -> Observation("ok", now, null)
            }
        } catch (_: RuntimeException) {
            Observation("fail", now, "SMS_OBSERVATION_UNAVAILABLE")
        }
    }

    @Suppress("DEPRECATION")
    private fun hasSmsManager(context: Context): Boolean =
        if (Build.VERSION.SDK_INT >= 31) context.getSystemService(SmsManager::class.java) != null
        else SmsManager.getDefault() != null
}
