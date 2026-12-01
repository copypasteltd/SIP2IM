package io.voipgw.gateway.ui

import android.Manifest
import android.annotation.TargetApi
import android.app.Activity
import android.app.ActivityManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.text.format.DateFormat
import android.view.View
import android.widget.LinearLayout
import android.widget.Toast
import io.voipgw.gateway.R
import io.voipgw.gateway.core.GatewayForegroundNotification
import io.voipgw.gateway.platform.ProcessExitHistory
import io.voipgw.gateway.platform.ProcessExitHistory.Result
import io.voipgw.gateway.platform.ShizukuPermission
import io.voipgw.gateway.platform.ShizukuPermission.State as ShizukuState
import java.lang.ref.WeakReference
import java.util.Date

/** Local readback and explicit user actions only; never change gateway/binding state. */
internal class GatewayPermissionPanel(private val activity: Activity, private val ui: Ui) {
    /** Counted checks (SMS, notifications, battery, background, Shizuku): healthy, needing attention, and the Shizuku state. */
    var onSummary: ((ok: Int, attention: Int, shizuku: Semantic) -> Unit)? = null
    private val smsPermissions = listOf(
        Manifest.permission.RECEIVE_SMS to R.string.permission_sms_receive,
        Manifest.permission.SEND_SMS to R.string.permission_sms_send,
        Manifest.permission.READ_PHONE_STATE to R.string.permission_sim_state,
    )
    private val smsStatus = ui.statusRow()
    private val notificationStatus = ui.statusRow()
    private val batteryStatus = ui.statusRow()
    private val backgroundStatus = ui.statusRow()
    private val shizukuStatus = ui.statusRow()
    private val exitStatus = ui.statusRow()
    private val exitRead = action(R.string.gateway_exit_read, secondary = true, click = ::readExitHistory)
    private var stopShizuku: (() -> Unit)? = null
    private val shizukuRequest = action(R.string.permission_shizuku_request) {
        if (stopShizuku != null && !activity.isFinishing && !activity.isDestroyed) {
            ShizukuPermission.requestFromUser(activity)
        }
    }.apply { visibility = View.GONE }
    private val smsRequest = action(R.string.permission_sms_request) {
        if (Build.VERSION.SDK_INT >= 23) {
            val missing = missingSmsPermissions().map { it.first }
            if (missing.isNotEmpty()) activity.requestPermissions(missing.toTypedArray(), REQUEST_SMS)
        }
    }
    private val notificationRequest = action(R.string.permission_notification_request) {
        if (Build.VERSION.SDK_INT >= 33 && !hasPermission(Manifest.permission.POST_NOTIFICATIONS)) {
            activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS)
        }
    }
    private val simNumberStatus = ui.statusRow()
    private val simNumberRequest = action(R.string.permission_sim_number_request) {
        if (Build.VERSION.SDK_INT >= 26 && !hasPermission(Manifest.permission.READ_PHONE_NUMBERS)) {
            activity.requestPermissions(arrayOf(Manifest.permission.READ_PHONE_NUMBERS), REQUEST_SIM_NUMBER)
        }
    }
    private val settings = action(R.string.permission_settings, secondary = true) {
        try {
            activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null)))
        } catch (_: RuntimeException) {
            Toast.makeText(activity, R.string.gateway_permission_settings_failed, Toast.LENGTH_SHORT).show()
        }
    }

    /** Four cards for the Checks tab: permissions, background limits, Shizuku and exit history. */
    val view = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        addView(ui.card().apply {
            addView(ui.heading(R.string.permission_setup_title))
            addView(ui.caption(R.string.permission_setup_info))
            addView(smsStatus.view); addView(smsRequest)
            addView(ui.divider())
            addView(notificationStatus.view); addView(notificationRequest)
            addView(simNumberStatus.view); addView(simNumberRequest)
        })
        addView(ui.card().apply {
            addView(ui.heading(R.string.gateway_power_title))
            addView(batteryStatus.view)
            addView(backgroundStatus.view)
            addView(ui.caption(R.string.gateway_power_help))
            addView(settings)
        })
        addView(ui.card().apply {
            addView(ui.heading(R.string.permission_shizuku_title))
            addView(ui.caption(R.string.permission_shizuku_info))
            addView(shizukuStatus.view)
            addView(shizukuRequest)
        })
        addView(ui.card().apply {
            addView(ui.heading(R.string.gateway_exit_title))
            if (Build.VERSION.SDK_INT >= ProcessExitHistory.MIN_SDK) {
                addView(ui.caption().apply {
                    text = activity.getString(R.string.gateway_exit_info, ProcessExitHistory.MAX_RECORDS, ProcessExitHistory.LOOKBACK_DAYS)
                })
                exitStatus.show(activity.getString(R.string.gateway_exit_not_read), Semantic.UNKNOWN)
                addView(exitStatus.view)
                addView(exitRead)
            } else {
                exitStatus.show(activity.getString(R.string.gateway_exit_unsupported), Semantic.UNKNOWN)
                addView(exitStatus.view)
            }
        })
    }

    private fun readExitHistory() {
        // Only the explicit button reads history; permission refreshes and connection updates do not.
        if (Build.VERSION.SDK_INT < ProcessExitHistory.MIN_SDK || !exitRead.isEnabled || activity.isFinishing || activity.isDestroyed) return
        exitRead.isEnabled = false
        exitStatus.show(activity.getString(R.string.gateway_exit_reading), Semantic.UNKNOWN)
        val app = activity.applicationContext
        val panel = WeakReference(this)
        val handler = Handler(Looper.getMainLooper())
        try {
            Thread {
                val result = ProcessExitHistory.read(app)
                handler.post { panel.get()?.showExitHistory(result) }
            }.start()
        } catch (_: RuntimeException) {
            showExitHistory(Result.Unavailable)
        }
    }

    private fun showExitHistory(result: Result) {
        if (activity.isFinishing || activity.isDestroyed) return
        val text = when (result) {
            Result.Unsupported -> activity.getString(R.string.gateway_exit_unsupported)
            Result.AccessDenied -> activity.getString(R.string.gateway_exit_denied)
            Result.Unavailable -> activity.getString(R.string.gateway_exit_unavailable)
            Result.NotObserved -> activity.getString(R.string.gateway_exit_not_observed)
            is Result.Observed -> {
                val reason = when (result.reason) {
                    ProcessExitHistory.Reason.JAVA_CRASH -> R.string.gateway_exit_reason_java
                    ProcessExitHistory.Reason.NATIVE_CRASH -> R.string.gateway_exit_reason_native
                    ProcessExitHistory.Reason.ANR -> R.string.gateway_exit_reason_anr
                }
                val date = DateFormat.getMediumDateFormat(activity).format(Date(result.exitedAtMillis))
                activity.getString(R.string.gateway_exit_observed, date, activity.getString(reason))
            }
        }
        exitStatus.show(text, when (result) { is Result.Observed -> Semantic.WARN; Result.NotObserved -> Semantic.OK; else -> Semantic.UNKNOWN })
        exitRead.isEnabled = true
    }

    fun startShizukuObservation() {
        if (stopShizuku == null) stopShizuku = ShizukuPermission.observe(activity, ::showShizukuState)
    }

    fun stopShizukuObservation() {
        stopShizuku?.invoke()
        stopShizuku = null
        shizukuRequest.isEnabled = false
    }

    private fun showShizukuState(state: ShizukuState) {
        shizukuStatus.show(activity.getString(when (state) {
            ShizukuState.UNSUPPORTED -> R.string.permission_shizuku_unsupported
            ShizukuState.NOT_INSTALLED -> R.string.permission_shizuku_not_installed
            ShizukuState.BINDER_UNOBSERVED -> R.string.permission_shizuku_unobserved
            ShizukuState.LEGACY_SERVER -> R.string.permission_shizuku_legacy
            ShizukuState.UNKNOWN -> R.string.permission_shizuku_unknown
            ShizukuState.NOT_GRANTED -> R.string.permission_shizuku_not_granted
            ShizukuState.MANAGE_IN_SHIZUKU -> R.string.permission_shizuku_manage
            ShizukuState.REQUEST_PENDING -> R.string.permission_shizuku_pending
            ShizukuState.REQUEST_UNKNOWN -> R.string.permission_shizuku_request_unknown
            ShizukuState.GRANTED -> R.string.permission_shizuku_granted
        }), when (state) {
            ShizukuState.GRANTED -> Semantic.OK
            ShizukuState.NOT_GRANTED, ShizukuState.MANAGE_IN_SHIZUKU, ShizukuState.NOT_INSTALLED -> Semantic.WARN
            else -> Semantic.UNKNOWN
        })
        publishSummary()
        shizukuRequest.isEnabled = state == ShizukuState.NOT_GRANTED
        shizukuRequest.visibility = when (state) {
            ShizukuState.NOT_GRANTED, ShizukuState.REQUEST_PENDING, ShizukuState.REQUEST_UNKNOWN -> View.VISIBLE
            else -> View.GONE
        }
    }

    fun refresh() {
        val missing = missingSmsPermissions()
        val names = missing.joinToString(activity.getString(R.string.permission_separator)) { activity.getString(it.second) }
        smsStatus.show(if (missing.isEmpty()) activity.getString(R.string.permission_sms_granted)
            else activity.getString(R.string.permission_sms_missing, names), if (missing.isEmpty()) Semantic.OK else Semantic.WARN)
        smsRequest.visibility = if (Build.VERSION.SDK_INT >= 23 && missing.isNotEmpty()) View.VISIBLE else View.GONE

        val notifications = notificationsAllowed()
        notificationStatus.show(activity.getString(when (notifications) {
            false -> R.string.permission_notification_off
            true -> R.string.permission_notification_on
            null -> R.string.permission_notification_unknown
        }), when (notifications) { true -> Semantic.OK; false -> Semantic.WARN; null -> Semantic.UNKNOWN })
        notificationRequest.visibility = if (Build.VERSION.SDK_INT >= 33 && !hasPermission(Manifest.permission.POST_NOTIFICATIONS)) View.VISIBLE else View.GONE
        val numberSupported = Build.VERSION.SDK_INT >= 26
        val numberGranted = numberSupported && hasPermission(Manifest.permission.READ_PHONE_NUMBERS)
        simNumberStatus.view.visibility = if (numberSupported) View.VISIBLE else View.GONE
        if (numberSupported) simNumberStatus.show(activity.getString(if (numberGranted)
            R.string.permission_sim_number_granted else R.string.permission_sim_number_not_granted), if (numberGranted) Semantic.OK else Semantic.UNKNOWN)
        simNumberRequest.visibility = if (numberSupported && !numberGranted) View.VISIBLE else View.GONE
        val exempt = if (Build.VERSION.SDK_INT >= 23) observePolicy { Api23.optimizationExempt(activity) } else null
        val restricted = if (Build.VERSION.SDK_INT >= 28) observePolicy { Api28.backgroundRestricted(activity) } else null
        batteryStatus.show(activity.getString(when (exempt) {
            true -> R.string.gateway_battery_exempt
            false -> R.string.gateway_battery_not_exempt
            null -> R.string.gateway_battery_unknown
        }), when (exempt) { true -> Semantic.OK; false -> Semantic.WARN; null -> Semantic.UNKNOWN })
        backgroundStatus.show(activity.getString(when (restricted) {
            true -> R.string.gateway_background_restricted
            false -> R.string.gateway_background_not_restricted
            null -> R.string.gateway_background_unknown
        }), when (restricted) { true -> Semantic.WARN; false -> Semantic.OK; null -> Semantic.UNKNOWN })
        publishSummary()
    }

    private fun publishSummary() {
        val counted = listOf(smsStatus, notificationStatus, batteryStatus, backgroundStatus, shizukuStatus).map { it.semantic }
        onSummary?.invoke(counted.count { it == Semantic.OK }, counted.count { it == Semantic.WARN || it == Semantic.ERR }, shizukuStatus.semantic)
    }

    fun onResult(requestCode: Int) {
        if (requestCode == REQUEST_SMS || requestCode == REQUEST_NOTIFICATIONS || requestCode == REQUEST_SIM_NUMBER) refresh()
    }

    private inline fun observePolicy(read: () -> Boolean?): Boolean? =
        try { read() } catch (_: RuntimeException) { null }

    @TargetApi(23)
    private object Api23 {
        fun optimizationExempt(activity: Activity): Boolean? =
            (activity.getSystemService(Context.POWER_SERVICE) as? PowerManager)?.isIgnoringBatteryOptimizations(activity.packageName)
    }

    @TargetApi(28)
    private object Api28 {
        fun backgroundRestricted(activity: Activity): Boolean? =
            (activity.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager)?.isBackgroundRestricted
    }

    private fun missingSmsPermissions() = smsPermissions.filterNot { hasPermission(it.first) }

    private fun hasPermission(name: String) = activity.checkCallingOrSelfPermission(name) == PackageManager.PERMISSION_GRANTED

    private fun notificationsAllowed(): Boolean? {
        if (Build.VERSION.SDK_INT >= 33 && !hasPermission(Manifest.permission.POST_NOTIFICATIONS)) return false
        if (Build.VERSION.SDK_INT < 24) return null
        val manager = activity.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return null
        if (!manager.areNotificationsEnabled()) return false
        if (Build.VERSION.SDK_INT < 26) return true
        val channel = manager.getNotificationChannel(GatewayForegroundNotification.CHANNEL_ID) ?: return null
        return channel.importance != NotificationManager.IMPORTANCE_NONE
    }

    private fun action(label: Int, secondary: Boolean = false, click: () -> Unit) = (if (secondary) ui.secondary(label) else ui.primary(label)).apply {
        setOnClickListener { click() }
    }

    private companion object {
        const val REQUEST_SMS = 100
        const val REQUEST_NOTIFICATIONS = 101
        const val REQUEST_SIM_NUMBER = 102
    }
}
