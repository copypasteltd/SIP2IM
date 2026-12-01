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
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.ViewGroup
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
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
    private lateinit var palette: Palette
    private var currentTab = 0

    private companion object {
        const val LOCALE_RECREATE = "activity_locale_recreate"
        const val UI_TAB = "ui_tab"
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
        // A language picked in Settings wins; otherwise keep the console-provided locale for this binding.
        UiPreferences.language(context).locale?.let { return it }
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
        outState.putInt(UI_TAB, currentTab)
    }

    private fun dialogTheme() = if (palette.dark) AlertDialog.THEME_DEVICE_DEFAULT_DARK else AlertDialog.THEME_DEVICE_DEFAULT_LIGHT

    /** Theme or language picked in Settings: rebuild now unless a binding action or dialog is in flight (then on next launch). */
    private fun applyUiChange() {
        if (isFinishing || isDestroyed || bindingDispatching.get() || bindingResultPending || bindingDialog != null || retirementDialog != null) return
        if (intent?.action == Intent.ACTION_MAIN) setIntent(Intent())
        localeRefresh.block()
        mainHandler.removeCallbacks(localeRefreshTask)
        recreate()
    }

    private fun RadioButton.nativeLocale(choice: LanguageChoice) {
        if (Build.VERSION.SDK_INT >= 17) textLocale = choice.locale!!.locale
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
        palette = Palette.resolve(this)
        setTheme(if (palette.dark) android.R.style.Theme_DeviceDefault_NoActionBar else android.R.style.Theme_DeviceDefault_Light_NoActionBar)
        super.onCreate(savedInstanceState)
        Ui.applyWindow(this, palette)
        currentTab = (savedInstanceState?.getInt(UI_TAB) ?: 0).coerceIn(0, 2)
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
        val ui = Ui(this, palette)
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(palette.bg) }
        // App bar: product name, subtitle and live summary chips.
        val chips = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        val shizukuChip = ui.chip(getText(R.string.tile_shizuku), Semantic.UNKNOWN)
        val permissionChip = ui.chip("", Semantic.UNKNOWN)
        chips.addView(shizukuChip)
        chips.addView(permissionChip, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = ui.dp(6f) })
        // Title and subtitle, then the summary chips on their own row so long translations never squeeze the title.
        root.addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ui.dp(20f), ui.dp(16f), ui.dp(16f), ui.dp(10f))
            addView(ui.title(getText(R.string.app_name)))
            addView(ui.text(12f, palette.subtle).apply { setText(R.string.app_subtitle) })
            addView(android.widget.HorizontalScrollView(this@MainActivity).apply {
                isHorizontalScrollBarEnabled = false
                addView(chips)
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = ui.dp(10f) })
        })
        val tabs = listOf(LinearLayout(this), LinearLayout(this), LinearLayout(this)).onEach {
            it.orientation = LinearLayout.VERTICAL
            it.setPadding(ui.dp(16f), ui.dp(4f), ui.dp(16f), ui.dp(24f))
        }
        val scroll = ScrollView(this).apply { isFillViewport = true; addView(LinearLayout(this@MainActivity).apply { orientation = LinearLayout.VERTICAL; tabs.forEach { addView(it) } }) }
        lateinit var selectTab: (Int) -> Unit
        val segmented = ui.segmented(listOf(R.string.tab_status, R.string.tab_checks, R.string.tab_settings), currentTab) { selectTab(it) }
        selectTab = { index ->
            currentTab = index
            tabs.forEachIndexed { i, tab -> tab.visibility = if (i == index) View.VISIBLE else View.GONE }
            @Suppress("UNCHECKED_CAST") (segmented.tag as (Int) -> Unit)(index)
            scroll.scrollTo(0, 0)
        }
        root.addView(segmented, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            leftMargin = ui.dp(16f); rightMargin = ui.dp(16f); bottomMargin = ui.dp(12f)
        })
        root.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        val (statusTab, checksTab, settingsTab) = tabs

        // ---- Status tab: ring hero, quick tiles, binding and gateway control ----
        val ring = StatusRing(this, palette)
        val status = ui.live(ui.text(14f, palette.text)).apply { gravity = Gravity.CENTER_HORIZONTAL }
        val startStatus = ui.caption().apply { gravity = Gravity.CENTER_HORIZONTAL }
        val bootStatus = ui.live(ui.caption()).apply { gravity = Gravity.CENTER_HORIZONTAL; visibility = View.GONE }
        val connectionStatus = ui.live(ui.caption()).apply { gravity = Gravity.CENTER_HORIZONTAL; setPadding(0, ui.dp(4f), 0, ui.dp(4f)) }
        val retry = ui.primary()
        statusTab.addView(ui.card(20f).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            addView(ring, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            addView(ui.space(8f))
            addView(connectionStatus)
            addView(status)
            addView(startStatus)
            addView(bootStatus)
            addView(retry)
        })
        fun tile(label: Int): Pair<LinearLayout, TextView> {
            val value = ui.text(16f, palette.text, bold = true).apply { maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END }
            val box = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                background = ui.rounded(palette.surface, 14f, palette.border)
                setPadding(ui.dp(12f), ui.dp(12f), ui.dp(12f), ui.dp(12f))
                isClickable = true; isFocusable = true
                setOnClickListener { selectTab(1) }
                addView(ui.text(12f, palette.muted).apply { setText(label) })
                addView(value)
            }
            return box to value
        }
        val (connectionTile, connectionValue) = tile(R.string.tile_connection)
        val (permissionTile, permissionValue) = tile(R.string.tile_permissions)
        val (shizukuTile, shizukuValue) = tile(R.string.tile_shizuku)
        statusTab.addView(LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            listOf(connectionTile, permissionTile, shizukuTile).forEachIndexed { i, t ->
                addView(t, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { if (i > 0) leftMargin = ui.dp(8f) })
            }
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ui.dp(12f) })

        val smsWake = ui.switchRow(Switch(this), R.string.sms_inbound_wake)
        val smsWakeStatus = ui.live(ui.caption()).apply { visibility = View.GONE }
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
        val linkStatus = ui.live(ui.text(13f, palette.accentText)).apply { visibility = View.GONE }
        val form = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val address = EditText(this).apply {
            id = View.generateViewId()
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            isSaveEnabled = false
            setSingleLine(true)
            setHint(R.string.server_address_hint)
        }
        val code = EditText(this).apply {
            id = View.generateViewId()
            setSingleLine(true)
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            isSaveEnabled = false
            filters = arrayOf(android.text.InputFilter.LengthFilter(6))
            if (Build.VERSION.SDK_INT >= 26) importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
        }
        form.addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            background = GradientDrawable().apply {
                setColor(palette.accentSoft)
                cornerRadius = ui.dp(14f).toFloat()
                setStroke(ui.dp(1.5f), palette.accentText, ui.dp(8f).toFloat(), ui.dp(6f).toFloat())
            }
            setPadding(ui.dp(16f), ui.dp(16f), ui.dp(16f), ui.dp(16f))
            addView(ui.text(14f, palette.text, bold = true).apply { setText(R.string.bind_qr_title); gravity = Gravity.CENTER_HORIZONTAL })
            addView(ui.caption(R.string.bind_qr_hint).apply { gravity = Gravity.CENTER_HORIZONTAL; setPadding(0, ui.dp(6f), 0, 0) })
        })
        form.addView(ui.caption(R.string.bind_or_manual).apply { gravity = Gravity.CENTER_HORIZONTAL; setPadding(0, ui.dp(14f), 0, ui.dp(2f)) })
        form.addView(ui.input(R.string.server_address, address))
        form.addView(ui.input(R.string.binding_code, code, large = true))
        val button = ui.primary()
        val bindCard = ui.card().apply {
            addView(ui.heading(R.string.bind_title))
            addView(form)
            addView(linkStatus)
            addView(button)
        }
        statusTab.addView(bindCard)
        statusTab.addView(ui.card().apply {
            addView(ui.heading(R.string.gateway_control))
            addView(ui.switchRow(Switch(this@MainActivity), R.string.pause_gateway).apply {
                isChecked = prefs.getBoolean("paused", false)
                setOnCheckedChangeListener { _, checked -> prefs.edit().putBoolean("paused", checked).apply() }
            })
        })

        // ---- Checks tab ----
        val summaryText = ui.text(15f, palette.text, bold = true)
        checksTab.addView(ui.card().apply {
            addView(ui.heading(R.string.checks_title))
            addView(summaryText)
            addView(ui.caption(R.string.checks_help).apply { setPadding(0, ui.dp(4f), 0, 0) })
        })
        permissionPanel = GatewayPermissionPanel(this, ui)
        checksTab.addView(permissionPanel.view)
        permissionPanel.onSummary = { okCount, attention, shizuku ->
            summaryText.text = getString(R.string.checks_summary, okCount, attention)
            summaryText.setTextColor(if (attention > 0) palette.warn else palette.ok)
            val permissionLabel = getString(if (attention > 0) R.string.chip_permissions_attention else R.string.chip_permissions_ok)
            permissionChip.text = permissionLabel
            permissionChip.setTextColor(if (attention > 0) palette.warn else palette.ok)
            permissionChip.background = ui.rounded(if (attention > 0) palette.warnSoft else palette.okSoft, 12f)
            permissionValue.text = getString(R.string.tile_permissions_value, okCount, okCount + attention)
            val shizukuLabel = getString(when (shizuku) { Semantic.OK -> R.string.shizuku_short_ok; Semantic.WARN -> R.string.shizuku_short_missing; else -> R.string.shizuku_short_unknown })
            shizukuValue.text = shizukuLabel
            shizukuValue.setTextColor(palette.color(shizuku))
            shizukuChip.text = getString(R.string.chip_shizuku, shizukuLabel)
            shizukuChip.setTextColor(palette.color(shizuku))
            shizukuChip.background = ui.rounded(palette.soft(shizuku), 12f)
        }

        // ---- Settings tab ----
        settingsTab.addView(ui.card().apply {
            addView(ui.heading(R.string.settings_appearance))
            addView(ui.caption(R.string.settings_theme).apply { setPadding(0, 0, 0, ui.dp(8f)) })
            val choices = ThemeChoice.values()
            addView(ui.segmented(listOf(R.string.theme_system, R.string.theme_light, R.string.theme_dark), choices.indexOf(UiPreferences.theme(this@MainActivity))) { index ->
                if (choices[index] != UiPreferences.theme(this@MainActivity) && UiPreferences.setTheme(this@MainActivity, choices[index])) applyUiChange()
            })
        })
        settingsTab.addView(ui.card().apply {
            addView(ui.heading(R.string.settings_language))
            // Generated view IDs differ after recreate(); restoring saved checked state would tick the wrong
            // language and immediately write it. The preference is the only source of truth here.
            val group = RadioGroup(this@MainActivity).apply { orientation = RadioGroup.VERTICAL; isSaveEnabled = false }
            val labels = mapOf(LanguageChoice.AUTO to getString(R.string.language_auto), LanguageChoice.SIMPLIFIED_CHINESE to "简体中文",
                LanguageChoice.ENGLISH to "English", LanguageChoice.RUSSIAN to "Русский")
            val current = UiPreferences.language(this@MainActivity)
            LanguageChoice.values().forEach { choice ->
                group.addView(ui.radio(RadioButton(this@MainActivity), labels.getValue(choice)).apply {
                    id = View.generateViewId()
                    // Generated IDs differ after recreate(); restored check state must never re-fire the listener.
                    isSaveEnabled = false
                    isSaveEnabled = false
                    tag = choice
                    isChecked = choice == current
                    if (choice != LanguageChoice.AUTO) nativeLocale(choice)
                })
            }
            group.setOnCheckedChangeListener { g, checkedId ->
                val picked = g.findViewById<RadioButton>(checkedId) ?: return@setOnCheckedChangeListener
                if (!picked.isChecked) return@setOnCheckedChangeListener
                val choice = picked.tag as? LanguageChoice ?: return@setOnCheckedChangeListener
                if (choice != UiPreferences.language(this@MainActivity) && UiPreferences.setLanguage(this@MainActivity, choice)) applyUiChange()
            }
            addView(group)
            addView(ui.caption(R.string.language_help))
        })
        settingsTab.addView(ui.card().apply {
            addView(ui.heading(R.string.settings_sms))
            addView(ui.switchRow(Switch(this@MainActivity), R.string.sms_delivery_reports).apply {
                isChecked = prefs.getBoolean(SmsSender.DELIVERY_REPORTS_PREFERENCE, false)
                setOnCheckedChangeListener { _, checked ->
                    // Local preference for future submissions only. Existing callbacks keep their own evidence.
                    prefs.edit().putBoolean(SmsSender.DELIVERY_REPORTS_PREFERENCE, checked).apply()
                }
            })
            addView(ui.caption(R.string.sms_delivery_reports_help))
            addView(ui.divider())
            addView(smsWake)
            addView(ui.caption(R.string.sms_inbound_wake_help))
            addView(smsWakeStatus)
        })
        val retireButton = ui.danger(R.string.binding_retire)
        val retireCard = ui.card().apply {
            addView(ui.heading(R.string.settings_binding))
            addView(ui.caption(R.string.binding_retire_hint))
            addView(retireButton)
        }
        settingsTab.addView(retireCard)
        settingsTab.addView(ui.card().apply {
            addView(ui.heading(R.string.settings_about))
            addView(ui.text(14f, palette.text).apply {
                text = getString(R.string.about_version, try { packageManager.getPackageInfo(packageName, 0).versionName } catch (_: Exception) { "?" })
            })
            addView(ui.caption(R.string.foundation_status).apply { setPadding(0, ui.dp(6f), 0, 0) })
        })
        selectTab(currentTab)
        var retirementResult: BindingReplay.Result? = null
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
            retireCard.visibility = if (canRetire) View.VISIBLE else View.GONE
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
            bindCard.visibility = if (canStart || canResume) View.VISIBLE else View.GONE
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
                val (level, heroLabel, tileLabel) = when {
                    binding == BindingFence.State.UNBOUND || binding == BindingFence.State.PENDING_REPLAY ->
                        Triple(StatusRing.Level.IDLE, R.string.hero_unbound, R.string.tile_conn_none)
                    connection == ConnectionObservation.State.CONNECTED -> Triple(StatusRing.Level.ONLINE, R.string.hero_online, R.string.tile_conn_online)
                    connection == ConnectionObservation.State.CONNECTING || connection == ConnectionObservation.State.AWAITING_HELLO ||
                        connection == ConnectionObservation.State.RECONNECTING || connection == ConnectionObservation.State.DISCONNECTING ->
                        Triple(StatusRing.Level.BUSY, R.string.hero_connecting, R.string.tile_conn_busy)
                    connection == ConnectionObservation.State.TERMINAL_CLOSED || connection == ConnectionObservation.State.RECONCILIATION ->
                        Triple(StatusRing.Level.BLOCKED, R.string.hero_blocked, R.string.tile_conn_blocked)
                    else -> Triple(StatusRing.Level.IDLE, R.string.hero_unknown, R.string.tile_conn_unknown)
                }
                ring.show(level, getString(heroLabel))
                connectionValue.setText(tileLabel)
                connectionValue.setTextColor(when (level) {
                    StatusRing.Level.ONLINE -> palette.ok; StatusRing.Level.BUSY -> palette.warn
                    StatusRing.Level.BLOCKED -> palette.err; StatusRing.Level.IDLE -> palette.muted
                })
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
                    val dialog = AlertDialog.Builder(this, dialogTheme())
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
            val dialog = AlertDialog.Builder(this, dialogTheme())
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
        setContentView(root)
        GatewayLocaleChanges.hints.register(localeObserver)
        // Do not reapply a previously delivered code on rotation or task-history restoration.
        if (entry != null && linkEntry && savedInstanceState == null &&
            (entry.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0
        ) {
            bindingLinkIntake?.invoke(entry.dataString)
        }
    }
}
