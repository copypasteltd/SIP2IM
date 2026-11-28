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
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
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
internal class GatewayPermissionPanel(private val activity: Activity) {
    private val smsPermissions = listOf(
        Manifest.permission.RECEIVE_SMS to R.string.permission_sms_receive,
        Manifest.permission.SEND_SMS to R.string.permission_sms_send,
        Manifest.permission.READ_PHONE_STATE to R.string.permission_sim_state,
    )
    private val smsStatus = status()
    private val notificationStatus = status()
    private val batteryStatus = status()
    private val backgroundStatus = status()
    private val shizukuStatus = status()
    private val exitStatus = status()
    private val exitRead = action(R.string.gateway_exit_read, ::readExitHistory)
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
    private val simNumberStatus = status()
    private val simNumberRequest = action(R.string.permission_sim_number_request) {
        if (Build.VERSION.SDK_INT >= 26 && !hasPermission(Manifest.permission.READ_PHONE_NUMBERS)) {
            activity.requestPermissions(arrayOf(Manifest.permission.READ_PHONE_NUMBERS), REQUEST_SIM_NUMBER)
        }
    }
    private val settings = action(R.string.permission_settings) {
        try {
            activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null)))
        } catch (_: RuntimeException) {
            Toast.makeText(activity, R.string.gateway_permission_settings_failed, Toast.LENGTH_SHORT).show()
        }
    }

    val view = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(0, (16 * resources.displayMetrics.density).toInt(), 0, 0)
        addView(TextView(activity).apply { setText(R.string.permission_setup_title); textSize = 18f })
        addView(TextView(activity).apply { setText(R.string.permission_setup_info) })
        addView(smsStatus)
        addView(smsRequest)
        addView(notificationStatus)
        addView(notificationRequest)
        addView(simNumberStatus)
        addView(simNumberRequest)
        addView(TextView(activity).apply { setText(R.string.gateway_power_title); textSize = 18f })
        addView(batteryStatus)
        addView(backgroundStatus)
        addView(TextView(activity).apply { setText(R.string.gateway_power_help) })
        addView(settings)
        addView(TextView(activity).apply {
            setPadding(0, (16 * resources.displayMetrics.density).toInt(), 0, 0)
            setText(R.string.permission_shizuku_title)
            textSize = 18f
        })
        addView(TextView(activity).apply { setText(R.string.permission_shizuku_info) })
        addView(shizukuStatus)
        addView(shizukuRequest)
        addView(TextView(activity).apply {
            setPadding(0, (16 * resources.displayMetrics.density).toInt(), 0, 0)
            setText(R.string.gateway_exit_title)
            textSize = 18f
            if (Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true
        })
        if (Build.VERSION.SDK_INT >= ProcessExitHistory.MIN_SDK) {
            addView(TextView(activity).apply {
                text = activity.getString(R.string.gateway_exit_info, ProcessExitHistory.MAX_RECORDS, ProcessExitHistory.LOOKBACK_DAYS)
            })
            exitStatus.setText(R.string.gateway_exit_not_read)
            addView(exitRead)
        } else {
            exitStatus.setText(R.string.gateway_exit_unsupported)
        }
        addView(exitStatus)
    }

    private fun readExitHistory() {
        // Only the explicit button reads history; permission refreshes and connection updates do not.
        if (Build.VERSION.SDK_INT < ProcessExitHistory.MIN_SDK || !exitRead.isEnabled || activity.isFinishing || activity.isDestroyed) return
        exitRead.isEnabled = false
        exitStatus.setText(R.string.gateway_exit_reading)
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
        show(exitStatus, text)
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
        show(shizukuStatus, activity.getString(when (state) {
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
        }))
        shizukuRequest.isEnabled = state == ShizukuState.NOT_GRANTED
        shizukuRequest.visibility = when (state) {
            ShizukuState.NOT_GRANTED, ShizukuState.REQUEST_PENDING, ShizukuState.REQUEST_UNKNOWN -> View.VISIBLE
            else -> View.GONE
        }
    }

    fun refresh() {
        val missing = missingSmsPermissions()
        val names = missing.joinToString(activity.getString(R.string.permission_separator)) { activity.getString(it.second) }
        show(smsStatus, if (missing.isEmpty()) activity.getString(R.string.permission_sms_granted)
            else activity.getString(R.string.permission_sms_missing, names))
        smsRequest.visibility = if (Build.VERSION.SDK_INT >= 23 && missing.isNotEmpty()) View.VISIBLE else View.GONE

        val notifications = notificationsAllowed()
        show(notificationStatus, activity.getString(when (notifications) {
            false -> R.string.permission_notification_off
            true -> R.string.permission_notification_on
            null -> R.string.permission_notification_unknown
        }))
        notificationRequest.visibility = if (Build.VERSION.SDK_INT >= 33 && !hasPermission(Manifest.permission.POST_NOTIFICATIONS)) View.VISIBLE else View.GONE
        val numberSupported = Build.VERSION.SDK_INT >= 26
        val numberGranted = numberSupported && hasPermission(Manifest.permission.READ_PHONE_NUMBERS)
        simNumberStatus.visibility = if (numberSupported) View.VISIBLE else View.GONE
        if (numberSupported) show(simNumberStatus, activity.getString(if (numberGranted)
            R.string.permission_sim_number_granted else R.string.permission_sim_number_not_granted))
        simNumberRequest.visibility = if (numberSupported && !numberGranted) View.VISIBLE else View.GONE
        val exempt = if (Build.VERSION.SDK_INT >= 23) observePolicy { Api23.optimizationExempt(activity) } else null
        val restricted = if (Build.VERSION.SDK_INT >= 28) observePolicy { Api28.backgroundRestricted(activity) } else null
        show(batteryStatus, activity.getString(when (exempt) {
            true -> R.string.gateway_battery_exempt
            false -> R.string.gateway_battery_not_exempt
            null -> R.string.gateway_battery_unknown
        }))
        show(backgroundStatus, activity.getString(when (restricted) {
            true -> R.string.gateway_background_restricted
            false -> R.string.gateway_background_not_restricted
            null -> R.string.gateway_background_unknown
        }))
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

    private fun show(status: TextView, value: String) {
        if (status.text != value) status.text = value
    }

    private fun status() = TextView(activity).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }

    private fun action(label: Int, click: () -> Unit) = Button(activity).apply {
        minHeight = (48 * resources.displayMetrics.density).toInt()
        setText(label)
        setOnClickListener { click() }
    }

    private companion object {
        const val REQUEST_SMS = 100
        const val REQUEST_NOTIFICATIONS = 101
        const val REQUEST_SIM_NUMBER = 102
    }
}
