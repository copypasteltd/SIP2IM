package io.voipgw.gateway.ui

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import io.voipgw.gateway.R
import io.voipgw.gateway.sms.InboundSmsWake
import io.voipgw.gateway.sms.SmsSender
import io.voipgw.gateway.core.BindingClient
import io.voipgw.gateway.core.BindingFence
import io.voipgw.gateway.core.BindingReplay
import io.voipgw.gateway.core.BootStartJournal
import io.voipgw.gateway.core.CommandLedger
import io.voipgw.gateway.core.ConnectionObservation
import io.voipgw.gateway.core.Credentials
import io.voipgw.gateway.core.GatewayBootReadback
import io.voipgw.gateway.core.GatewayConnectionObservation
import io.voipgw.gateway.core.GatewayLocaleChanges
import io.voipgw.gateway.core.GatewayStart
import io.voipgw.protocol.BindingAddress
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : Activity() {
    private val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private var bindingObserver: (() -> Unit)? = null
    private var bindingResult: ((BindingReplay.Result) -> Unit)? = null
    private var startObserver: (() -> Unit)? = null
    private var gatewayStatusRefresh: (() -> Unit)? = null
    private var connectionObserver: (() -> Unit)? = null
    private var bindingLinkIntake: ((String?) -> Unit)? = null
    private var bindingDialog: AlertDialog? = null
    private var retirementDialog: AlertDialog? = null
    private var foreground = false
    private var bindingResultPending = false
    private var displayedLocale: ActiveActivityLocale? = null
    private var previousLocaleRequest: ActiveActivityLocale? = null
    private val localeRefresh = ActivityLocaleRefresh()
    private val localeRefreshTask = Runnable { refreshActivityLocale() }
    private val localeObserver: () -> Unit = ::scheduleLocaleRefresh
    private lateinit var permissionPanel: GatewayPermissionPanel

    private companion object {
        const val LOCALE_RECREATE = "activity_locale_recreate"
        // Cover the gap between confirmation on the main thread and BindingReplay taking its worker guard.
        val bindingDispatching = AtomicBoolean()
    }

    override fun attachBaseContext(newBase: Context) {
        val locale = readActivityLocale(newBase)
        val activityBase = if (locale == null) newBase else {
            // API 17+; only override locale/layout direction, not density or the system font scale.
            newBase.createConfigurationContext(Configuration().apply {
                fontScale = 0f
                setLocale(locale.locale)
            })
        }
        displayedLocale = locale
        super.attachBaseContext(activityBase)
    }

    private fun readActivityLocale(context: Context): ActiveActivityLocale? {
        val credentials = lazy { Credentials(context) }
        return ActiveActivityLocale.readCurrent({ credentials.value.fence.startBindingId() }) { bindingId ->
            val ledger = CommandLedger(context)
            try { ledger.config(bindingId, "locale") } finally { ledger.close() }
        }
    }

    private fun scheduleLocaleRefresh() {
        if (isFinishing || isDestroyed) return
        mainHandler.removeCallbacks(localeRefreshTask)
        mainHandler.post(localeRefreshTask)
    }

    private fun refreshActivityLocale() {
        val uiIdle = foreground && hasWindowFocus() && !isFinishing && !isDestroyed && !isChangingConfigurations &&
            !bindingDispatching.get() && !bindingResultPending && bindingDialog == null && retirementDialog == null
        // Never target an unbound (including QR-prefilled), pending, or retired binding.
        if (!localeRefresh.request(uiIdle, displayedLocale, previousLocaleRequest) { readActivityLocale(this) }) return
        // A consumed launcher entry is not an instruction to start again on this relaunch.
        if (intent?.action == Intent.ACTION_MAIN) setIntent(Intent())
        recreate()
    }

    override fun onResume() {
        super.onResume()
        foreground = true
        gatewayStatusRefresh?.invoke()
        permissionPanel.refresh()
        permissionPanel.startShizukuObservation()
    }

    override fun onPostResume() {
        super.onPostResume()
        localeRefresh.postResume()
        scheduleLocaleRefresh()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) scheduleLocaleRefresh()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        localeRefresh.block()
        mainHandler.removeCallbacks(localeRefreshTask)
        super.onSaveInstanceState(outState)
        (localeRefresh.requested ?: previousLocaleRequest)?.let { outState.putString(LOCALE_RECREATE, it.tag) }
    }

    override fun onPause() {
        foreground = false
        localeRefresh.block()
        mainHandler.removeCallbacks(localeRefreshTask)
        retirementDialog?.dismiss()
        retirementDialog = null
        permissionPanel.stopShizukuObservation()
        super.onPause()
    }

    @android.annotation.TargetApi(23)
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        permissionPanel.onResult(requestCode)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action != Intent.ACTION_VIEW) return
        // Do not retain the external URI, extras, flags or ClipData in the Activity intent.
        setIntent(Intent())
        if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) {
            bindingLinkIntake?.invoke(intent.dataString)
        }
    }

    override fun onDestroy() {
        localeRefresh.block()
        GatewayLocaleChanges.hints.unregister(localeObserver)
        mainHandler.removeCallbacks(localeRefreshTask)
        if (::permissionPanel.isInitialized) permissionPanel.stopShizukuObservation()
        bindingLinkIntake = null
        bindingDialog?.dismiss()
        bindingDialog = null
        retirementDialog?.dismiss()
        retirementDialog = null
        bindingObserver?.let { Credentials.unregisterBindingObserver(it) }
        bindingObserver = null
        bindingResult = null
        startObserver?.let { GatewayStart.unregister(it) }
        startObserver = null
        gatewayStatusRefresh = null
        connectionObserver?.let { GatewayConnectionObservation.state.unregister(it) }
        connectionObserver = null
        super.onDestroy()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = getText(R.string.app_name)
        // Keep a failed-attach loop guard, but not after reading a valid committed locale.
        if (displayedLocale == null) {
            previousLocaleRequest = ActiveActivityLocale.fromTag(savedInstanceState?.getString(LOCALE_RECREATE))
        }
        val credentials = Credentials(this)
        val entry = intent
        val linkEntry = entry?.action == Intent.ACTION_VIEW
        if (linkEntry) setIntent(Intent())

        val prefs = getSharedPreferences("gateway", MODE_PRIVATE)
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = (24 * resources.displayMetrics.density).toInt(); setPadding(pad, pad, pad, pad)
        }
        content.addView(TextView(this).apply { setText(R.string.app_name); textSize = 24f })
        content.addView(TextView(this).apply { setText(R.string.foundation_status); textSize = 16f })
        val status = TextView(this).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        content.addView(status)
        val startStatus = TextView(this); content.addView(startStatus)
        val bootStatus = TextView(this).apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            visibility = View.GONE
        }
        content.addView(bootStatus)
        val connectionStatus = TextView(this).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        content.addView(connectionStatus)
        val retry = Button(this).apply { minHeight = (48 * resources.displayMetrics.density).toInt() }
        content.addView(retry)
        content.addView(Switch(this).apply {
            setText(R.string.pause_gateway); minHeight = (48 * resources.displayMetrics.density).toInt()
            isChecked = prefs.getBoolean("paused", false)
            setOnCheckedChangeListener { _, checked -> prefs.edit().putBoolean("paused", checked).apply() }
        })
        content.addView(Switch(this).apply {
            setText(R.string.sms_delivery_reports); minHeight = (48 * resources.displayMetrics.density).toInt()
            isChecked = prefs.getBoolean(SmsSender.DELIVERY_REPORTS_PREFERENCE, false)
            setOnCheckedChangeListener { _, checked ->
                // Local preference for future submissions only. Existing callbacks keep their own evidence.
                prefs.edit().putBoolean(SmsSender.DELIVERY_REPORTS_PREFERENCE, checked).apply()
            }
        })
        content.addView(TextView(this).apply { setText(R.string.sms_delivery_reports_help) })
        val smsWake = Switch(this).apply {
            setText(R.string.sms_inbound_wake)
            minHeight = (48 * resources.displayMetrics.density).toInt()
        }
        content.addView(smsWake)
        content.addView(TextView(this).apply { setText(R.string.sms_inbound_wake_help) })
        val smsWakeStatus = TextView(this).apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            visibility = View.GONE
        }
        content.addView(smsWakeStatus)
        var shownWakeBinding: String? = null
        var applyingWakeReadback = false
        fun refreshSmsWake() {
            val bindingId = credentials.fence.startBindingId()
            val changed = shownWakeBinding != bindingId
            shownWakeBinding = bindingId
            val enabled = bindingId?.let { InboundSmsWake.enabledFor(this, it) }
            smsWake.isEnabled = bindingId != null
            applyingWakeReadback = true
            try {
                if (enabled != null || changed || bindingId == null) smsWake.isChecked = enabled == true
            } finally { applyingWakeReadback = false }
            val unknown = bindingId != null && enabled == null
            smsWakeStatus.visibility = if (unknown) View.VISIBLE else View.GONE
            if (unknown) smsWakeStatus.setText(R.string.sms_inbound_wake_unreadable)
        }
        smsWake.setOnCheckedChangeListener { _, checked ->
            if (applyingWakeReadback) return@setOnCheckedChangeListener
            val bindingId = shownWakeBinding
            val saved = bindingId != null && foreground && InboundSmsWake.setEnabled(this, bindingId, checked)
            if (!saved) {
                // Restore the last displayed choice, never show an uncertain write as confirmed.
                applyingWakeReadback = true
                try { smsWake.isChecked = !checked } finally { applyingWakeReadback = false }
            }
            refreshSmsWake()
            if (!saved && shownWakeBinding != null) {
                smsWakeStatus.setText(R.string.sms_inbound_wake_unknown)
                smsWakeStatus.visibility = View.VISIBLE
            }
        }
        val client = BindingClient(applicationContext)
        fun bindingBusy() = bindingDispatching.get() || bindingResultPending || client.isRunning()
        val linkStatus = TextView(this).apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            visibility = View.GONE
        }
        content.addView(linkStatus)
        val form = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val address = EditText(this).apply {
            id = View.generateViewId()
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            isSaveEnabled = false
            setSingleLine(true)
        }
        val code = EditText(this).apply {
            id = View.generateViewId()
            setSingleLine(true)
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            isSaveEnabled = false
            if (Build.VERSION.SDK_INT >= 26) importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
        }
        form.addView(TextView(this).apply { setText(R.string.server_address); labelFor = address.id })
        form.addView(address)
        form.addView(TextView(this).apply { setText(R.string.binding_code); labelFor = code.id })
        form.addView(code)
        content.addView(form)
        val button = Button(this).apply { minHeight = (48 * resources.displayMetrics.density).toInt() }
        content.addView(button)
        val retireButton = Button(this).apply {
            setText(R.string.binding_retire)
            minHeight = (48 * resources.displayMetrics.density).toInt()
        }
        content.addView(retireButton)
        var retirementResult: BindingReplay.Result? = null
        permissionPanel = GatewayPermissionPanel(this)
        content.addView(permissionPanel.view)
        fun refreshBinding(result: BindingReplay.Result? = null) {
            if (isFinishing || isDestroyed) return
            refreshSmsWake()
            val state = credentials.state()
            val running = bindingBusy()
            val canStart = state == BindingFence.State.UNBOUND
            val canResume = state == BindingFence.State.PENDING_REPLAY
            val canRetire = !running && (canResume || state == BindingFence.State.TERMINAL || state == BindingFence.State.RECONCILIATION) &&
                credentials.fence.retirementTarget() != null
            retireButton.visibility = if (canRetire) View.VISIBLE else View.GONE
            retireButton.isEnabled = canRetire
            if (!canRetire) retirementDialog?.dismiss()
            if (result == BindingReplay.Result.RETIRED || result == BindingReplay.Result.RETIREMENT_UNCERTAIN ||
                result == BindingReplay.Result.RETIREMENT_UNAVAILABLE) retirementResult = result
            form.visibility = if (canStart) View.VISIBLE else View.GONE
            address.isEnabled = canStart && !running
            code.isEnabled = canStart && !running
            if (!canStart) {
                linkStatus.visibility = View.GONE
                bindingDialog?.dismiss()
                address.text.clear()
                code.text.clear()
            }
            button.visibility = if (canStart || canResume) View.VISIBLE else View.GONE
            button.isEnabled = !running && (canStart || canResume)
            button.setText(if (canResume) R.string.binding_resume else R.string.bind)
            when {
                running -> status.setText(R.string.binding_progress)
                retirementResult == BindingReplay.Result.RETIREMENT_UNCERTAIN -> status.setText(R.string.binding_retire_unknown)
                retirementResult == BindingReplay.Result.RETIREMENT_UNAVAILABLE -> status.setText(R.string.binding_retire_unavailable)
                retirementResult == BindingReplay.Result.RETIRED && canStart -> status.setText(R.string.binding_retired)
                canResume -> status.setText(if (result == BindingReplay.Result.BACKOFF) R.string.binding_retry_later else R.string.binding_outcome_unknown)
                state == BindingFence.State.RECONCILIATION -> status.setText(R.string.binding_pending)
                state == BindingFence.State.BOUND -> status.setText(R.string.binding_existing)
                state == BindingFence.State.TERMINAL -> status.text = ""
                result == BindingReplay.Result.INVALID -> status.setText(R.string.binding_failed)
                else -> status.text = ""
            }
        }
        val refreshGateway: () -> Unit = {
            if (!isFinishing && !isDestroyed) {
                val binding = credentials.state()
                val activeBindingId = if (binding == BindingFence.State.BOUND) credentials.fence.startBindingId() else null
                val bound = activeBindingId != null
                val connection = when (binding) {
                    BindingFence.State.BOUND -> GatewayConnectionObservation.state.currentFor(activeBindingId)
                    BindingFence.State.TERMINAL -> ConnectionObservation.State.TERMINAL_CLOSED
                    BindingFence.State.RECONCILIATION -> ConnectionObservation.State.RECONCILIATION
                    else -> ConnectionObservation.State.UNKNOWN
                }
                val connectionLabel = getText(when (connection) {
                    ConnectionObservation.State.UNKNOWN -> R.string.gateway_connection_unknown
                    ConnectionObservation.State.CONNECTING -> R.string.gateway_connection_connecting
                    ConnectionObservation.State.AWAITING_HELLO -> R.string.gateway_connection_awaiting_hello
                    ConnectionObservation.State.CONNECTED -> R.string.gateway_connection_connected
                    ConnectionObservation.State.DISCONNECTING -> R.string.gateway_connection_disconnecting
                    ConnectionObservation.State.RECONNECTING -> R.string.gateway_connection_reconnecting
                    ConnectionObservation.State.RECONCILIATION -> R.string.gateway_connection_reconciliation
                    ConnectionObservation.State.TERMINAL_CLOSED -> R.string.gateway_connection_terminal_closed
                })
                if (connectionStatus.text != connectionLabel) connectionStatus.text = connectionLabel
                val request = GatewayStart.current(activeBindingId)
                val start = request.state
                val boot = activeBindingId?.let { GatewayBootReadback.current(this, it) }
                bootStatus.visibility = if (bound) View.VISIBLE else View.GONE
                if (boot != null) {
                    val epoch = getString(when (boot.sameBoot) {
                        true -> R.string.gateway_boot_current
                        false -> R.string.gateway_boot_previous
                        null -> R.string.gateway_boot_epoch_unknown
                    })
                    val outcome = getString(when (boot.outcome) {
                        BootStartJournal.Outcome.REQUESTED -> R.string.gateway_boot_requested
                        BootStartJournal.Outcome.NOT_ACCEPTED -> R.string.gateway_boot_refused
                        BootStartJournal.Outcome.PENDING, BootStartJournal.Outcome.UNCONFIRMED -> R.string.gateway_boot_unconfirmed
                    })
                    val label = getString(R.string.gateway_boot_summary, epoch, outcome)
                    if (bootStatus.text != label) bootStatus.text = label
                } else {
                    val label = if (bound) getText(R.string.gateway_boot_not_observed) else ""
                    if (bootStatus.text != label) bootStatus.text = label
                }
                val canRequest = bound && connection == ConnectionObservation.State.UNKNOWN
                startStatus.visibility = if (canRequest && (start == GatewayStart.State.REQUESTING ||
                    !request.fromBoot && (start != GatewayStart.State.UNKNOWN || boot == null || boot.sameBoot == false)))
                    View.VISIBLE else View.GONE
                startStatus.setText(when (start) {
                    GatewayStart.State.UNKNOWN -> R.string.gateway_start_unknown
                    GatewayStart.State.REQUESTING -> R.string.gateway_start_requesting
                    GatewayStart.State.ACCEPTED -> R.string.gateway_start_requested
                    GatewayStart.State.FAILED -> R.string.gateway_start_failed
                    GatewayStart.State.UNCONFIRMED -> R.string.gateway_start_unconfirmed
                })
                retry.visibility = if (canRequest && start != GatewayStart.State.REQUESTING) View.VISIBLE else View.GONE
                retry.setText(if (start == GatewayStart.State.UNKNOWN && (boot == null || boot.sameBoot == false))
                    R.string.gateway_start else R.string.gateway_retry)
            }
        }
        gatewayStatusRefresh = refreshGateway
        startObserver = { mainHandler.post { refreshGateway() }; Unit }.also { GatewayStart.register(it) }
        bindingObserver = { mainHandler.post { refreshBinding(); refreshGateway(); scheduleLocaleRefresh() }; Unit }
            .also { Credentials.registerBindingObserver(it) }
        connectionObserver = {
            mainHandler.post {
                refreshGateway()
                if (!isFinishing && !isDestroyed) permissionPanel.refresh()
            }
            Unit
        }.also { GatewayConnectionObservation.state.register(it) }
        refreshBinding()
        refreshGateway()
        retry.setOnClickListener {
            if (!foreground) return@setOnClickListener
            val bindingId = credentials.fence.startBindingId() ?: return@setOnClickListener
            if (GatewayConnectionObservation.state.currentFor(bindingId) == ConnectionObservation.State.UNKNOWN) {
                GatewayStart.request(applicationContext, retry = true, expectedBindingId = bindingId)
            }
        }
        // Link entry never starts the gateway; locale or system recreation must not replay launcher start.
        if (savedInstanceState == null && entry?.action == Intent.ACTION_MAIN && entry.hasCategory(Intent.CATEGORY_LAUNCHER) &&
            entry.data == null && credentials.state() == BindingFence.State.BOUND
        ) {
            GatewayStart.request(applicationContext)
        }
        bindingResult = { result ->
            bindingResultPending = false
            refreshBinding(result)
            scheduleLocaleRefresh()
        }
        val app = applicationContext
        val activity = java.lang.ref.WeakReference(this)
        val handler = mainHandler
        fun runBinding(retiring: Boolean = false, action: () -> BindingReplay.Result) {
            if (isFinishing || isDestroyed || (retiring && !foreground) || bindingBusy() || !bindingDispatching.compareAndSet(false, true)) return
            bindingResultPending = true
            retirementResult = null
            linkStatus.visibility = View.GONE
            refreshBinding()
            Credentials.notifyBindingObservers()
            val worker = Thread {
                val result = try {
                    val result = try { action() } catch (_: Exception) {
                        if (retiring) BindingReplay.Result.RETIREMENT_UNCERTAIN else BindingReplay.Result.UNCERTAIN
                    }
                    if (result == BindingReplay.Result.SUCCESS) GatewayStart.request(app)
                    result
                } finally {
                    bindingDispatching.set(false)
                    Credentials.notifyBindingObservers()
                }
                handler.post { activity.get()?.bindingResult?.invoke(result) }
            }
            try {
                worker.start()
            } catch (_: RuntimeException) {
                bindingResultPending = false
                bindingDispatching.set(false)
                Credentials.notifyBindingObservers()
                refreshBinding()
            }
        }
        bindingLinkIntake = intake@{ raw ->
            if (isFinishing || isDestroyed) return@intake
            val canPrefill = BindingLink.mayPrefill(credentials.state(), bindingBusy() || bindingDialog != null || retirementDialog != null)
            val draft = if (canPrefill) BindingLink.parse(raw) else null
            linkStatus.setText(when {
                !canPrefill -> R.string.binding_link_ignored
                draft == null -> R.string.binding_link_invalid
                else -> {
                    address.setText(draft.origin)
                    code.setText(draft.code)
                    R.string.binding_link_prefilled
                }
            })
            linkStatus.visibility = View.VISIBLE
        }
        button.setOnClickListener {
            if (bindingBusy() || bindingDialog != null || retirementDialog != null) return@setOnClickListener
            when (credentials.state()) {
                BindingFence.State.PENDING_REPLAY -> runBinding(action = client::resume)
                BindingFence.State.UNBOUND -> {
                    val origin = try { BindingAddress.origin(address.text.toString()) } catch (_: Exception) { null }
                    val value = code.text.toString()
                    if (origin == null || !BindingAddress.code(value)) {
                        refreshBinding(BindingReplay.Result.INVALID)
                        return@setOnClickListener
                    }
                    val dialog = AlertDialog.Builder(this)
                        .setTitle(R.string.binding_confirm_title)
                        .setMessage(getString(R.string.binding_confirm_message, origin))
                        .setNegativeButton(android.R.string.cancel, null)
                        .setPositiveButton(R.string.binding_confirm_submit) { _, _ ->
                            if (BindingLink.mayPrefill(credentials.state(), bindingBusy())) {
                                runBinding { client.bind(origin, value) }
                            } else refreshBinding()
                        }
                        .create()
                    bindingDialog = dialog
                    dialog.setOnDismissListener {
                        if (bindingDialog === dialog) bindingDialog = null
                        scheduleLocaleRefresh()
                    }
                    dialog.show()
                }
                else -> refreshBinding()
            }
        }
        retireButton.setOnClickListener {
            if (!foreground || bindingBusy() || bindingDialog != null || retirementDialog != null) return@setOnClickListener
            val target = credentials.fence.retirementTarget() ?: run {
                refreshBinding(BindingReplay.Result.RETIREMENT_UNAVAILABLE)
                return@setOnClickListener
            }
            val instructions = getString(R.string.binding_retire_message)
            val message = listOfNotNull(
                target.origin?.let { getString(R.string.binding_retire_origin, it) },
                target.deviceId?.let { getString(R.string.binding_retire_device, it) },
                instructions
            ).joinToString("\n\n")
            val dialog = AlertDialog.Builder(this)
                .setTitle(R.string.binding_retire_title)
                .setMessage(message)
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton(R.string.binding_retire_confirm) { confirmed, _ ->
                    if (retirementDialog === confirmed && foreground && !bindingBusy()) runBinding(retiring = true) { client.retire(target) }
                }
                .create()
            retirementDialog = dialog
            dialog.setOnDismissListener {
                if (retirementDialog === dialog) retirementDialog = null
                scheduleLocaleRefresh()
            }
            dialog.show()
        }
        setContentView(ScrollView(this).apply { addView(content) })
        GatewayLocaleChanges.hints.register(localeObserver)
        // Do not reapply a previously delivered code on rotation or task-history restoration.
        if (entry != null && linkEntry && savedInstanceState == null &&
            (entry.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0
        ) {
            bindingLinkIntake?.invoke(entry.dataString)
        }
    }
}
