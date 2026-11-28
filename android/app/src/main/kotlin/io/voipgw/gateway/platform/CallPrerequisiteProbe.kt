package io.voipgw.gateway.platform

import android.annotation.TargetApi
import android.app.role.RoleManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.telephony.TelephonyManager
import io.voipgw.gateway.platform.CapabilityProber.Observation

/** Read-only, app-local diagnostics for the cellular call controls, not authorization to use them. */
internal object CallPrerequisiteProbe {
    enum class DialerRole { HELD, NOT_HELD, UNAVAILABLE }

    fun observe(context: Context, now: Long): Observation = observe(
        sdk = Build.VERSION.SDK_INT,
        now = now,
        hasTelephony = { context.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY) },
        hasCallingFeature = { Api33.hasCallingFeature(context) },
        voiceCapable = { Api22.voiceCapable(context) },
        telecomVisible = { Api21.telecomVisible(context) },
        dialerRole = { Api29.dialerRole(context) },
    )

    internal fun observe(
        sdk: Int,
        now: Long,
        hasTelephony: () -> Boolean,
        hasCallingFeature: () -> Boolean,
        voiceCapable: () -> Boolean?,
        telecomVisible: () -> Boolean,
        dialerRole: () -> DialerRole?,
    ): Observation {
        val voice = read {
            when {
                sdk >= 33 -> hasCallingFeature()
                !hasTelephony() -> false
                sdk >= 22 -> voiceCapable()
                else -> null // The general telephony feature alone does not establish voice support.
            }
        }
        if (voice == false) return Observation("unsupported", now, "CALL_VOICE_PREREQUISITE_MISSING")
        when (if (sdk >= 21) read(telecomVisible) else null) {
            false -> return Observation("unsupported", now, "CALL_TELECOM_NOT_VISIBLE")
            null -> return Observation("untested", now, "CALL_TELECOM_OBSERVATION_UNAVAILABLE")
            true -> Unit
        }
        if (voice == null) return Observation("untested", now, "CALL_VOICE_OBSERVATION_UNAVAILABLE")

        // Observe only this app's dialer role. Holding it is not a grant to execute any command.
        return when (if (sdk >= 29) read(dialerRole) else null) {
            null -> Observation("untested", now, "CALL_DIALER_ROLE_UNKNOWN")
            DialerRole.UNAVAILABLE -> Observation("unsupported", now, "CALL_DIALER_ROLE_UNAVAILABLE")
            DialerRole.NOT_HELD -> Observation("unsupported", now, "CALL_DIALER_ROLE_NOT_HELD")
            DialerRole.HELD -> Observation("unsupported", now, "CALL_PROBE_UNAVAILABLE")
        }
    }

    // Read failures are inconclusive. Do not transmit platform exception messages.
    private inline fun <T> read(block: () -> T): T? = try {
        block()
    } catch (_: RuntimeException) {
        null
    } catch (_: LinkageError) {
        null
    }

    @TargetApi(21)
    private object Api21 {
        fun telecomVisible(context: Context): Boolean = context.getSystemService(Context.TELECOM_SERVICE) != null
    }

    @TargetApi(22)
    private object Api22 {
        fun voiceCapable(context: Context): Boolean? =
            (context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager)?.isVoiceCapable()
    }

    @TargetApi(29)
    private object Api29 {
        fun dialerRole(context: Context): DialerRole? {
            val roles = context.getSystemService(RoleManager::class.java) ?: return null
            if (!roles.isRoleAvailable(RoleManager.ROLE_DIALER)) return DialerRole.UNAVAILABLE
            return if (roles.isRoleHeld(RoleManager.ROLE_DIALER)) DialerRole.HELD else DialerRole.NOT_HELD
        }
    }

    @TargetApi(33)
    private object Api33 {
        fun hasCallingFeature(context: Context): Boolean =
            context.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY_CALLING)
    }
}
