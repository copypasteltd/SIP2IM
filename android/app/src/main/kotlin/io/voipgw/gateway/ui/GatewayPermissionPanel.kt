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
import io.voipgw.gateway.platform.CapabilityProber
import io.voipgw.gateway.platform.ServiceSmsAccess
import io.voipgw.gateway.platform.ServiceSmsPermission
import io.voipgw.gateway.platform.ProcessExitHistory.Result
import io.voipgw.gateway.platform.ShizukuPermission
import io.voipgw.gateway.platform.ShizukuPermission.State as ShizukuState
import io.voipgw.gateway.sms.SmsSender
import java.lang.ref.WeakReference
import java.util.Date

/**
 * Checks page (design scheme 2): one list row per local permission or background condition. Rows show a short
 * state; tapping a row reveals the full Android readback and any action. Local readback and explicit user
 * actions only; never changes gateway or binding state.
 */
internal class GatewayPermissionPanel(private val activity: Activity, private val ui: Ui) {
    /** Counted rows: OK, needing attention, total; and the Shizuku state for the header chips. */
    var onSummary: ((ok: Int, attention: Int, total: Int, shizuku: Semantic) -> Unit)? = null

    private class Check(val row: ListRow, val detail: TextView, val counted: Boolean) { var state = Semantic.UNKNOWN }

    private fun check(glyph: Glyph, title: Int, counted: Boolean = true): Check {
        val row = ui.row(glyph, activity.getString(title), chevron = true, tileFg = ui.p.accentText, tileBg = ui.p.accentSoft)
        val detail = ui.live(ui.text(13f, ui.p.muted))
        row.detail.addView(detail)
        row.expandable()
        return Check(row, detail, counted)
    }

    private val receive = check(Glyph.CHAT_IN, R.string.check_sms_receive)
    private val serviceSms = check(Glyph.CHAT_IN, R.string.check_sms_service)
    private var serviceSmsGeneration = 0
    private val send = check(Glyph.SEND, R.string.check_sms_send)
    private val simState = check(Glyph.SIM, R.string.check_sim_state)
    private val simNumber = check(Glyph.SIGNAL, R.string.check_sim_number, counted = false)
    private val notifications = check(Glyph.BELL, R.string.check_notifications)
    private val shizuku = check(Glyph.LAYERS, R.string.check_shizuku)
    private val battery = check(Glyph.BATTERY, R.string.check_battery)
    private val background = check(Glyph.GAUGE, R.string.check_background)
    private val miui = check(Glyph.GEAR, R.string.check_miui)
    private val miuiApplies = SmsSender.miuiConsentExpected() || listOf("ro.miui.ui.version.name", "ro.mi.os.version.name").any { key ->
        (try { Class.forName("android.os.SystemProperties").getMethod("get", String::class.java).invoke(null, key) as? String } catch (_: Throwable) { null }).orEmpty().isNotEmpty()
    }
    private val checks = listOfNotNull(receive, serviceSms, send, simState, simNumber, notifications, shizuku, battery, background, if (miuiApplies) miui else null)

    private val exitStatus = ui.statusRow()
    private val exitRead = action(R.string.gateway_exit_read, secondary = true, click = ::readExitHistory)
    private var stopShizuku: (() -> Unit)? = null
    private val shizukuRequest = action(R.string.permission_shizuku_request) {
        if (stopShizuku != null && !activity.isFinishing && !activity.isDestroyed) ShizukuPermission.requestFromUser(activity)
    }.apply { visibility = View.GONE }
    private val smsPermissions = listOf(
        Manifest.permission.RECEIVE_SMS to R.string.permission_sms_receive,
        Manifest.permission.SEND_SMS to R.string.permission_sms_send,
        Manifest.permission.READ_PHONE_STATE to R.string.permission_sim_state,
    )
    private fun smsRequest() = action(R.string.permission_sms_request) {
        if (Build.VERSION.SDK_INT >= 23) {
            val missing = missingSmsPermissions().map { it.first }
            if (missing.isNotEmpty()) activity.requestPermissions(missing.toTypedArray(), REQUEST_SMS)
        }
    }
    private val smsRequests = listOf(smsRequest(), smsRequest(), smsRequest())
    private val notificationRequest = action(R.string.permission_notification_request) {
        if (Build.VERSION.SDK_INT >= 33 && !hasPermission(Manifest.permission.POST_NOTIFICATIONS)) {
            activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS)
        }
    }
    private val simNumberRequest = action(R.string.permission_sim_number_request) {
        if (Build.VERSION.SDK_INT >= 26 && !hasPermission(Manifest.permission.READ_PHONE_NUMBERS)) {
            activity.requestPermissions(arrayOf(Manifest.permission.READ_PHONE_NUMBERS), REQUEST_SIM_NUMBER)
        }
    }
    private fun settingsAction() = action(R.string.permission_settings, secondary = true) {
        try {
            activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null)))
        } catch (_: RuntimeException) {
            Toast.makeText(activity, R.string.gateway_permission_settings_failed, Toast.LENGTH_SHORT).show()
        }
    }
    private val miuiOpen = action(R.string.miui_open) {
        try { activity.startActivity(Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS)) }
        catch (_: RuntimeException) { Toast.makeText(activity, R.string.miui_open_failed, Toast.LENGTH_SHORT).show() }
    }

    /** The checks list card. */
    val view: LinearLayout = ui.list().apply {
        for (c in checks) ui.addRow(this, c.row)
        receive.row.detail.addView(smsRequests[0]); send.row.detail.addView(smsRequests[1]); simState.row.detail.addView(smsRequests[2])
        serviceSms.row.detail.addView(settingsAction())
        simNumber.row.detail.addView(simNumberRequest)
        notifications.row.detail.addView(notificationRequest)
        shizuku.row.detail.addView(ui.caption(R.string.permission_shizuku_info))
        shizuku.row.detail.addView(shizukuRequest)
        battery.row.detail.addView(ui.caption(R.string.gateway_power_help))
        battery.row.detail.addView(settingsAction())
        this@GatewayPermissionPanel.background.row.detail.addView(settingsAction())
        miui.row.detail.addView(miuiOpen)
    }

    /** "Read exit history" lives in the page's bottom action bar (null below Android 11). */
    val exitButton: Button? = if (Build.VERSION.SDK_INT >= ProcessExitHistory.MIN_SDK) exitRead.apply {
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
    } else null

    /** Exit history card (read only on request). */
    val exitView: LinearLayout = ui.card().apply {
        addView(ui.heading(R.string.gateway_exit_title))
        if (Build.VERSION.SDK_INT >= ProcessExitHistory.MIN_SDK) {
            addView(ui.caption().apply { text = activity.getString(R.string.gateway_exit_info, ProcessExitHistory.MAX_RECORDS, ProcessExitHistory.LOOKBACK_DAYS) })
            exitStatus.show(activity.getString(R.string.gateway_exit_not_read), Semantic.UNKNOWN)
            addView(exitStatus.view)
        } else {
            exitStatus.show(activity.getString(R.string.gateway_exit_unsupported), Semantic.UNKNOWN)
            addView(exitStatus.view)
        }
    }

    private fun set(check: Check, semantic: Semantic, chip: Int, detail: String) {
        check.state = semantic
        check.row.chip(activity.getString(chip), semantic, when (semantic) { Semantic.OK -> Glyph.CHECK; Semantic.WARN, Semantic.ERR -> Glyph.WARN; else -> Glyph.INFO })
        if (check.detail.text.toString() != detail) check.detail.text = detail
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
        serviceSmsGeneration++
        stopShizuku?.invoke()
        stopShizuku = null
        shizukuRequest.isEnabled = false
    }

    private fun showShizukuState(state: ShizukuState) {
        val detail = activity.getString(when (state) {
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
        })
        when (state) {
            ShizukuState.GRANTED -> set(shizuku, Semantic.OK, R.string.chip_granted, detail)
            ShizukuState.NOT_GRANTED, ShizukuState.MANAGE_IN_SHIZUKU, ShizukuState.NOT_INSTALLED -> set(shizuku, Semantic.WARN, R.string.chip_not_granted, detail)
            else -> set(shizuku, Semantic.UNKNOWN, R.string.chip_unknown, detail)
        }
        shizukuRequest.isEnabled = state == ShizukuState.NOT_GRANTED
        shizukuRequest.visibility = when (state) {
            ShizukuState.NOT_GRANTED, ShizukuState.REQUEST_PENDING, ShizukuState.REQUEST_UNKNOWN -> View.VISIBLE
            else -> View.GONE
        }
        publishSummary()
    }

    fun refresh() {
        val missing = missingSmsPermissions()
        val smsDetail = activity.getString(R.string.permission_setup_info)
        for ((check, permission) in listOf(receive to Manifest.permission.RECEIVE_SMS, send to Manifest.permission.SEND_SMS, simState to Manifest.permission.READ_PHONE_STATE)) {
            val granted = hasPermission(permission)
            set(check, if (granted) Semantic.OK else Semantic.WARN, if (granted) R.string.chip_granted else R.string.chip_not_granted, smsDetail)
        }
        val ordinary = CapabilityProber.ordinaryReceive(activity, System.currentTimeMillis())
        set(receive, when (ordinary.result) { "ok" -> Semantic.OK; "fail" -> Semantic.WARN; else -> Semantic.UNKNOWN },
            when (ordinary.result) { "ok" -> R.string.chip_allowed; "fail" -> R.string.chip_blocked; else -> R.string.chip_unknown },
            activity.getString(when (ordinary.result) { "ok" -> R.string.permission_sms_receive_allowed; "fail" -> R.string.permission_sms_receive_blocked; else -> R.string.permission_sms_receive_unobserved }))
        refreshServiceSms()
        smsRequests.forEach { it.visibility = if (Build.VERSION.SDK_INT >= 23 && missing.isNotEmpty()) View.VISIBLE else View.GONE }

        val allowed = notificationsAllowed()
        set(notifications, when (allowed) { true -> Semantic.OK; false -> Semantic.WARN; null -> Semantic.UNKNOWN },
            when (allowed) { true -> R.string.chip_allowed; false -> R.string.chip_blocked; null -> R.string.chip_unknown },
            activity.getString(when (allowed) {
                false -> R.string.permission_notification_off
                true -> R.string.permission_notification_on
                null -> R.string.permission_notification_unknown
            }))
        notificationRequest.visibility = if (Build.VERSION.SDK_INT >= 33 && !hasPermission(Manifest.permission.POST_NOTIFICATIONS)) View.VISIBLE else View.GONE

        val numberSupported = Build.VERSION.SDK_INT >= 26
        val numberGranted = numberSupported && hasPermission(Manifest.permission.READ_PHONE_NUMBERS)
        simNumber.row.view.visibility = if (numberSupported) View.VISIBLE else View.GONE
        set(simNumber, if (numberGranted) Semantic.OK else Semantic.UNKNOWN, if (numberGranted) R.string.chip_granted else R.string.chip_optional,
            activity.getString(if (numberGranted) R.string.permission_sim_number_granted else R.string.permission_sim_number_not_granted))
        simNumberRequest.visibility = if (numberSupported && !numberGranted) View.VISIBLE else View.GONE

        val exempt = if (Build.VERSION.SDK_INT >= 23) observePolicy { Api23.optimizationExempt(activity) } else null
        val restricted = if (Build.VERSION.SDK_INT >= 28) observePolicy { Api28.backgroundRestricted(activity) } else null
        set(battery, when (exempt) { true -> Semantic.OK; false -> Semantic.WARN; null -> Semantic.UNKNOWN },
            when (exempt) { true -> R.string.chip_exempt; false -> R.string.chip_not_exempt; null -> R.string.chip_unknown },
            activity.getString(when (exempt) { true -> R.string.gateway_battery_exempt; false -> R.string.gateway_battery_not_exempt; null -> R.string.gateway_battery_unknown }))
        set(background, when (restricted) { true -> Semantic.WARN; false -> Semantic.OK; null -> Semantic.UNKNOWN },
            when (restricted) { true -> R.string.chip_restricted; false -> R.string.chip_unrestricted; null -> R.string.chip_unknown },
            activity.getString(when (restricted) { true -> R.string.gateway_background_restricted; false -> R.string.gateway_background_not_restricted; null -> R.string.gateway_background_unknown }))
        if (miuiApplies) {
            val on = SmsSender.miuiConsentExpected()
            set(miui, if (on) Semantic.WARN else Semantic.OK, if (on) R.string.chip_miui_on else R.string.chip_miui_off, activity.getString(R.string.miui_detail))
            miuiOpen.visibility = if (on) View.VISIBLE else View.GONE
        }
        publishSummary()
    }

    private fun refreshServiceSms() {
        val generation = ++serviceSmsGeneration
        showServiceSms(ServiceSmsPermission.Readback())
        val panel = WeakReference(this)
        val app = activity.applicationContext
        val handler = Handler(Looper.getMainLooper())
        try { Thread {
            val readback = ServiceSmsAccess.read(app)
            handler.post {
                panel.get()?.takeIf { it.serviceSmsGeneration == generation && !it.activity.isFinishing && !it.activity.isDestroyed }
                    ?.showServiceSms(readback)
            }
        }.start() } catch (_: RuntimeException) { /* Unknown stays unknown. */ }
    }

    private fun showServiceSms(readback: ServiceSmsPermission.Readback) {
        val detail = activity.getString(when (readback.state) {
            ServiceSmsPermission.State.ALLOWED -> R.string.permission_sms_service_allowed
            ServiceSmsPermission.State.BLOCKED -> R.string.permission_sms_service_blocked
            ServiceSmsPermission.State.UNOBSERVED -> R.string.permission_sms_service_unobserved
        }) + "\n" + activity.getString(when (readback.repair) {
            ServiceSmsPermission.Repair.NOT_NEEDED -> R.string.permission_sms_service_repair_not_needed
            ServiceSmsPermission.Repair.REPAIRED -> R.string.permission_sms_service_repaired
            ServiceSmsPermission.Repair.BLOCKED -> R.string.permission_sms_service_repair_blocked
            ServiceSmsPermission.Repair.UNOBSERVED -> R.string.permission_sms_service_repair_unobserved
        })
        set(serviceSms, when (readback.state) {
            ServiceSmsPermission.State.ALLOWED -> Semantic.OK
            ServiceSmsPermission.State.BLOCKED -> Semantic.WARN
            ServiceSmsPermission.State.UNOBSERVED -> Semantic.UNKNOWN
        }, when (readback.state) {
            ServiceSmsPermission.State.ALLOWED -> R.string.chip_allowed
            ServiceSmsPermission.State.BLOCKED -> R.string.chip_blocked
            ServiceSmsPermission.State.UNOBSERVED -> R.string.chip_unknown
        }, detail)
        publishSummary()
    }

    private fun publishSummary() {
        val (ok, attention, total) = UiFormat.summary(checks.filter { it.counted }.map { it.state })
        onSummary?.invoke(ok, attention, total, shizuku.state)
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

    private fun action(label: Int, secondary: Boolean = false, click: () -> Unit): Button =
        (if (secondary) ui.secondary(label) else ui.primary(label)).apply { setOnClickListener { click() } }

    private companion object {
        const val REQUEST_SMS = 100
        const val REQUEST_NOTIFICATIONS = 101
        const val REQUEST_SIM_NUMBER = 102
    }
}
