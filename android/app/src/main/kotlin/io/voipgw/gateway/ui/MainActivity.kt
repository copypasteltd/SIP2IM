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
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.PopupMenu
import android.widget.Toast
import android.net.Uri
import android.text.format.DateFormat
import io.voipgw.gateway.core.GatewayActivity
import io.voipgw.gateway.platform.SimSnapshot
import java.util.Date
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
    private var currentSub = 0
    private var tick: Runnable? = null
    private var overviewReload: (() -> Unit)? = null
    private var overviewStop: (() -> Unit)? = null

    private companion object {
        const val LOCALE_RECREATE = "activity_locale_recreate"
        const val UI_TAB = "ui_tab"
        const val UI_SUB = "ui_sub"
        const val REQUEST_SCAN = 300
        // Cover the gap between confirmation on the main thread and BindingReplay taking its worker guard.
        val bindingDispatching = AtomicBoolean()
    }

    override fun attachBaseContext(newBase: Context) {
        val locale = readActivityLocale(newBase)
        displayedLocale = locale
        super.attachBaseContext(localizedContext(newBase, locale))
    }

    /** Settings choice first, then the console-provided locale of the current binding. */
    private fun readActivityLocale(context: Context): ActiveActivityLocale? = resolveActivityLocale(context)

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
        overviewReload?.invoke()
        tick?.let { mainHandler.removeCallbacks(it); mainHandler.post(it) }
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
        outState.putInt(UI_SUB, currentSub)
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
        tick?.let { mainHandler.removeCallbacks(it) }
        overviewStop?.invoke()
        super.onPause()
    }

    @android.annotation.TargetApi(23)
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        permissionPanel.onResult(requestCode)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        // A scanned code is handled like an opened binding link: prefilled, never sent without confirmation.
        if (requestCode == REQUEST_SCAN && resultCode == RESULT_OK) bindingLinkIntake?.invoke(data?.getStringExtra(ScanActivity.EXTRA_TEXT))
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
        tick?.let { mainHandler.removeCallbacks(it) }
        tick = null
        overviewReload = null
        overviewStop?.invoke()
        overviewStop = null
        super.onDestroy()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        palette = Palette.resolve(this)
        setTheme(if (palette.dark) android.R.style.Theme_DeviceDefault_NoActionBar else android.R.style.Theme_DeviceDefault_Light_NoActionBar)
        super.onCreate(savedInstanceState)
        Ui.applyWindow(this, palette)
        currentTab = (savedInstanceState?.getInt(UI_TAB) ?: 0).coerceIn(0, 2)
        currentSub = (savedInstanceState?.getInt(UI_SUB) ?: 0).coerceIn(0, 2)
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
        val landscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        val client = BindingClient(applicationContext)
        fun bindingBusy() = bindingDispatching.get() || bindingResultPending || client.isRunning()
        fun toast(resId: Int) = Toast.makeText(this, resId, Toast.LENGTH_SHORT).show()
        fun openConsole(path: String) {
            val origin = credentials.fence.displayIdentity()?.origin ?: return toast(R.string.records_unavailable)
            try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(origin.trimEnd('/') + path))) }
            catch (_: RuntimeException) { toast(R.string.open_console_failed) }
        }
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(palette.bg) }

        // ---------- App bar: logo, name, chips and the ⋮ menu (design scheme 2) ----------
        val titleBlock = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(ImageView(this@MainActivity).apply {
                setImageResource(R.drawable.sip2im_logo)
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }, LinearLayout.LayoutParams(ui.dp(36f), ui.dp(36f)).apply { rightMargin = ui.dp(10f) })
            addView(LinearLayout(this@MainActivity).apply {
                orientation = LinearLayout.VERTICAL
                addView(ui.title(getText(R.string.app_name)))
                if (!landscape) addView(ui.text(12f, palette.subtle).apply { setText(R.string.app_subtitle) })
            })
        }
        val gatewayChip = ui.chipWithGlyph("", Semantic.UNKNOWN, Glyph.CLOCK)
        val shizukuChip = ui.chipWithGlyph(getText(R.string.tile_shizuku), Semantic.UNKNOWN, Glyph.LAYERS)
        val permissionChip = ui.chipWithGlyph(getText(R.string.chip_unknown), Semantic.UNKNOWN, Glyph.SHIELD)
        val chips = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            listOf(gatewayChip, shizukuChip, permissionChip).forEach {
                addView(it, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { rightMargin = ui.dp(6f) })
            }
        }
        val more = ui.glyph(Glyph.MORE, palette.text, 22f).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
            contentDescription = getString(R.string.menu_more)
            isClickable = true; isFocusable = true
            setPadding(ui.dp(8f), ui.dp(8f), ui.dp(8f), ui.dp(8f))
            layoutParams = LinearLayout.LayoutParams(ui.dp(40f), ui.dp(40f))
        }
        val chipScroller = android.widget.HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            addView(chips)
            if (landscape) visibility = View.GONE
        }
        root.addView(HeaderRow(this, titleBlock, chipScroller, more).apply { setPadding(ui.dp(20f), ui.dp(14f), ui.dp(8f), ui.dp(10f)) },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        // ---------- Tabs ----------
        val tabs = listOf(LinearLayout(this), LinearLayout(this), LinearLayout(this)).onEach {
            it.orientation = LinearLayout.VERTICAL
            it.setPadding(ui.dp(16f), ui.dp(4f), ui.dp(16f), ui.dp(16f))
        }
        val (statusTab, checksTab, settingsTab) = tabs
        val scroll = ScrollView(this).apply {
            isFillViewport = true
            addView(LinearLayout(this@MainActivity).apply { orientation = LinearLayout.VERTICAL; tabs.forEach { addView(it) } })
        }
        val bottomBar = LinearLayout(this).apply {
            orientation = if (landscape) LinearLayout.HORIZONTAL else LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(palette.bg)
            setPadding(ui.dp(16f), ui.dp(4f), ui.dp(16f), ui.dp(12f))
        }
        lateinit var selectTab: (Int) -> Unit
        lateinit var updateChrome: () -> Unit
        val segmented = ui.segmented(listOf(R.string.tab_status, R.string.tab_checks, R.string.tab_settings), currentTab) { selectTab(it) }
        root.addView(segmented, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            leftMargin = ui.dp(16f); rightMargin = ui.dp(16f); bottomMargin = ui.dp(8f)
        })
        root.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        root.addView(bottomBar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        // ---------- Status tab: hero ring ----------
        val ring = StatusRing(this, palette)
        val statusLine = ui.text(13f, palette.muted).apply { gravity = Gravity.CENTER_HORIZONTAL; visibility = View.GONE }
        val deviceLine = ui.text(14f, palette.text).apply { gravity = Gravity.CENTER_HORIZONTAL; visibility = View.GONE; setPadding(0, ui.dp(4f), 0, 0) }
        val status = ui.live(ui.text(14f, palette.text)).apply { gravity = Gravity.CENTER_HORIZONTAL; setPadding(0, ui.dp(6f), 0, 0) }
        val startStatus = ui.caption().apply { gravity = Gravity.CENTER_HORIZONTAL }
        val connectionStatus = ui.live(ui.caption()).apply { gravity = Gravity.CENTER_HORIZONTAL; setPadding(0, ui.dp(4f), 0, ui.dp(4f)) }
        val bootStatus = ui.live(ui.caption()).apply { gravity = Gravity.CENTER_HORIZONTAL; visibility = View.GONE }
        val details = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE; addView(connectionStatus); addView(bootStatus) }
        val detailsToggle = ui.text(13f, palette.accentText, bold = true).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            setText(R.string.details_show)
            minHeight = ui.dp(40f)
            isClickable = true; isFocusable = true
            setPadding(0, ui.dp(10f), 0, ui.dp(10f))
            setOnClickListener {
                val open = details.visibility != View.VISIBLE
                details.visibility = if (open) View.VISIBLE else View.GONE
                setText(if (open) R.string.details_hide else R.string.details_show)
            }
        }
        val retry = ui.secondary()
        statusTab.addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(0, ui.dp(8f), 0, ui.dp(8f))
            addView(ring, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            addView(statusLine)
            addView(deviceLine)
            addView(status)
            addView(startStatus)
            addView(retry)
            // Connection readback is available from the More menu, keeping the hero compact.
            addView(details)
        })

        // ---------- Status tab: three summary tiles (bound: today's counts; unbound: readiness) ----------
        fun tileRow(vararg tiles: StatTile) = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            tiles.forEachIndexed { i, t -> addView(t.view, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { if (i > 0) leftMargin = ui.dp(8f) }) }
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ui.dp(12f) }
        }
        val smsInTile = ui.statTile(Glyph.CHAT_IN, getText(R.string.tile_sms_in))
        val smsOutTile = ui.statTile(Glyph.SEND, getText(R.string.tile_sms_out))
        val callsTile = ui.statTile(Glyph.PHONE, getText(R.string.tile_calls))
        val countTiles = tileRow(smsInTile, smsOutTile, callsTile)
        val linkTile = ui.statTile(Glyph.LINK, getText(R.string.tile_connection))
        val smsPermTile = ui.statTile(Glyph.CHAT, getText(R.string.tile_sms_permission))
        val callPermTile = ui.statTile(Glyph.PHONE, getText(R.string.tile_call_permission))
        val readinessTiles = tileRow(linkTile, smsPermTile, callPermTile)
        listOf(smsInTile, smsOutTile, callsTile).forEach { it.value.text = "—" }
        statusTab.addView(countTiles)
        statusTab.addView(readinessTiles)

        // ---------- Status tab: sub segments ----------
        val boundPanes = listOf(LinearLayout(this), LinearLayout(this), LinearLayout(this)).onEach { it.orientation = LinearLayout.VERTICAL }
        val unboundPanes = listOf(LinearLayout(this), LinearLayout(this)).onEach { it.orientation = LinearLayout.VERTICAL }
        lateinit var selectSub: (Int) -> Unit
        val boundSegments = ui.segmented(listOf(R.string.tab_gateway, R.string.tab_call_records, R.string.tab_sms_records), currentSub.coerceAtMost(2)) { selectSub(it) }
        val unboundSegments = ui.segmented(listOf(R.string.tab_bind, R.string.tab_device), currentSub.coerceAtMost(1)) { selectSub(it) }
        val segmentParams = { LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ui.dp(12f) } }
        statusTab.addView(boundSegments, segmentParams())
        statusTab.addView(unboundSegments, segmentParams())
        boundPanes.forEach { statusTab.addView(it) }
        unboundPanes.forEach { statusTab.addView(it) }
        var boundLayout = true

        // SIM list (gateway pane and device-detail pane).
        val simLists = listOf(ui.list(), ui.list())
        fun renderSims() {
            val inventory = SimSnapshot.observe(this)
            for (list in simLists) {
                list.removeAllViews()
                val sims = inventory?.sims
                if (sims == null || sims.length() == 0) {
                    ui.addRow(list, ui.row(Glyph.SIM, getString(R.string.sims_unreadable)).apply { title.setTextColor(palette.muted) })
                    continue
                }
                for (i in 0 until sims.length()) {
                    val sim = sims.optJSONObject(i) ?: continue
                    val state = sim.optString("state")
                    val number = sim.optString("reportedNumber").takeIf { !sim.isNull("reportedNumber") && it.isNotEmpty() }
                    val title = getString(R.string.sim_slot, sim.optInt("slot") + 1) + " · " +
                        (if (state == "absent") getString(R.string.sim_absent) else number?.let(UiFormat::phone) ?: getString(R.string.sim_number_unknown))
                    val row = ui.row(if (state == "absent") Glyph.SIM_OFF else Glyph.SIM, title, chevron = true)
                    if (!sim.isNull("carrier")) row.subtitle(sim.optString("carrier"))
                    when (state) {
                        "ready" -> row.chip(getString(R.string.sim_ready), Semantic.OK)
                        "absent" -> row.chip(getString(R.string.sim_absent), Semantic.ERR)
                        "locked" -> row.chip(getString(R.string.sim_locked), Semantic.WARN)
                        else -> row.chip(getString(R.string.sim_unknown), Semantic.UNKNOWN)
                    }
                    row.onClick { openConsole("/devices") }
                    ui.addRow(list, row)
                }
            }
        }

        // Gateway pane: SIM cards and the gateway settings shortcuts.
        val (gatewayPane, callsPane, smsPane) = boundPanes
        gatewayPane.addView(ui.sectionTitle(R.string.section_sims))
        gatewayPane.addView(simLists[0])
        gatewayPane.addView(ui.sectionTitle(R.string.section_gateway_settings))
        val smsSettingsAnchor = View(this)
        gatewayPane.addView(ui.list().apply {
            fun shortcut(glyph: Glyph, title: Int, sub: Int, action: () -> Unit) = ui.addRow(this, ui.row(glyph, getString(title), chevron = true).apply {
                subtitle(getString(sub)); onClick(action)
            })
            shortcut(Glyph.GEAR, R.string.gs_sip, R.string.gs_sip_sub) { openConsole("/access") }
            shortcut(Glyph.PHONE, R.string.gs_call, R.string.gs_call_sub) { openConsole("/channels") }
            shortcut(Glyph.CHAT, R.string.gs_sms, R.string.gs_sms_sub) { selectTab(2); scroll.post { scroll.smoothScrollTo(0, smsSettingsAnchor.top) } }
            shortcut(Glyph.LAYERS, R.string.gs_advanced, R.string.gs_advanced_sub) { selectTab(1) }
        })

        // Records panes, filled from /api/device/overview.
        val callsList = ui.list()
        val smsList = ui.list()
        val callsNote = ui.caption(R.string.records_loading).apply { gravity = Gravity.CENTER_HORIZONTAL; setPadding(0, ui.dp(4f), 0, ui.dp(12f)) }
        val smsNote = ui.caption(R.string.records_loading).apply { gravity = Gravity.CENTER_HORIZONTAL; setPadding(0, ui.dp(4f), 0, ui.dp(12f)) }
        callsPane.addView(callsList); callsPane.addView(callsNote)
        smsPane.addView(smsList); smsPane.addView(smsNote)

        // ---------- Unbound: bind pane ----------
        val linkStatus = ui.live(ui.text(13f, palette.accentText)).apply { visibility = View.GONE; setPadding(0, ui.dp(6f), 0, 0) }
        val form = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val address = EditText(this).apply {
            id = View.generateViewId()
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            isSaveEnabled = false
            setSingleLine(true)
            setHint(R.string.server_address_hint)
        }
        val code = CodeField(this, palette).apply {
            id = View.generateViewId()
            setSingleLine(true)
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            isSaveEnabled = false
            contentDescription = getString(R.string.binding_code)
            if (Build.VERSION.SDK_INT >= 26) importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
        }
        val scanBox = FrameLayout(this).apply {
            background = ui.rounded(palette.raised, 14f, palette.border)
            isClickable = true; isFocusable = true
            contentDescription = getString(R.string.bind_scan_button)
            addView(Viewfinder(this@MainActivity, palette.accent, palette.text).apply { frameFraction = 0.78f },
                FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            setOnClickListener {
                if (bindingBusy() || bindingDialog != null || retirementDialog != null) return@setOnClickListener
                try { startActivityForResult(Intent(this@MainActivity, ScanActivity::class.java), REQUEST_SCAN) } catch (_: RuntimeException) { }
            }
        }
        form.addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            addView(scanBox, LinearLayout.LayoutParams(ui.dp(150f), ui.dp(150f)))
            addView(ui.caption(R.string.bind_scan_button).apply { gravity = Gravity.CENTER_HORIZONTAL; setPadding(0, ui.dp(10f), 0, 0) })
        })
        form.addView(LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, ui.dp(14f), 0, ui.dp(2f))
            addView(View(this@MainActivity).apply { setBackgroundColor(palette.border) }, LinearLayout.LayoutParams(0, 1, 1f))
            addView(ui.caption(R.string.bind_or_manual).apply { setPadding(ui.dp(10f), 0, ui.dp(10f), 0) })
            addView(View(this@MainActivity).apply { setBackgroundColor(palette.border) }, LinearLayout.LayoutParams(0, 1, 1f))
        })
        form.addView(ui.input(R.string.server_address, address))
        form.addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, ui.dp(8f), 0, ui.dp(4f))
            addView(ui.text(13f, palette.muted).apply { setText(R.string.binding_code); labelFor = code.id; setPadding(0, 0, 0, ui.dp(6f)) })
            addView(code, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ui.dp(52f)))
        })
        val bindCard = ui.card().apply {
            addView(ui.heading(R.string.bind_title))
            addView(form)
            addView(linkStatus)
        }
        unboundPanes[0].addView(bindCard)
        unboundPanes[1].addView(ui.list().apply {
            fun info(glyph: Glyph, label: Int, value: String) = ui.addRow(this, ui.row(glyph, getString(label)).apply { trailing(value) })
            info(Glyph.DEVICE, R.string.device_model, (Build.MANUFACTURER + " " + Build.MODEL).trim())
            info(Glyph.INFO, R.string.android_version, Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")")
            info(Glyph.LAYERS, R.string.app_version, try { packageManager.getPackageInfo(packageName, 0).versionName ?: "?" } catch (_: Exception) { "?" })
        })
        unboundPanes[1].addView(ui.sectionTitle(R.string.section_sims))
        unboundPanes[1].addView(simLists[1])

        // ---------- Bottom action bar ----------
        val bindNote = ui.caption(R.string.bind_note).apply { gravity = Gravity.CENTER_HORIZONTAL; setPadding(0, ui.dp(6f), 0, 0) }
        val button = ui.primary()
        val (pauseButton, pauseLabel) = ui.iconButton(Glyph.PAUSE)
        val (checkButton, checkLabel) = ui.iconButton(Glyph.REFRESH)
        checkLabel.setText(R.string.check_now)
        val barParams = { LinearLayout.LayoutParams(if (landscape) 0 else ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, if (landscape) 1f else 0f).apply {
            if (landscape) { leftMargin = ui.dp(4f); rightMargin = ui.dp(4f) } else topMargin = ui.dp(8f)
        } }
        bottomBar.addView(button, barParams())
        bottomBar.addView(bindNote)
        bottomBar.addView(pauseButton, barParams())
        var bindAvailable = false

        // ---------- Checks tab ----------
        val checksRing = StatusRing(this, palette)
        checksTab.addView(checksRing, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = ui.dp(8f); bottomMargin = ui.dp(12f) })
        val okTile = ui.statTile(Glyph.CHECK_CIRCLE, getText(R.string.stat_ok)).apply { tint(palette.ok, palette.okSoft, palette.okSoft, ui) }
        val attentionTile = ui.statTile(Glyph.WARN, getText(R.string.stat_attention)).apply { tint(palette.warn, palette.warnSoft, palette.warnSoft, ui) }
        val totalTile = ui.statTile(Glyph.INFO, getText(R.string.stat_total))
        checksTab.addView(tileRow(okTile, attentionTile, totalTile))
        permissionPanel = GatewayPermissionPanel(this, ui)
        checksTab.addView(permissionPanel.view)
        checksTab.addView(permissionPanel.exitView)
        permissionPanel.exitButton?.let { bottomBar.addView(it, barParams()) }
        bottomBar.addView(checkButton, barParams())
        permissionPanel.onSummary = { okCount, attention, total, shizuku ->
            val summary = getString(R.string.checks_summary, okCount, attention)
            checksRing.show(getString(R.string.checks_title), summary, if (total == 0) 0f else okCount / total.toFloat(), if (attention > 0) palette.warn else palette.accent)
            okTile.value.text = okCount.toString()
            attentionTile.value.text = attention.toString()
            totalTile.value.text = total.toString()
            val permissionState = when { attention > 0 -> Semantic.WARN; okCount == total -> Semantic.OK; else -> Semantic.UNKNOWN }
            ui.restyleChip(permissionChip, getString(when (permissionState) {
                Semantic.WARN -> R.string.chip_permissions_attention; Semantic.OK -> R.string.chip_permissions_ok; else -> R.string.chip_unknown
            }), permissionState, Glyph.SHIELD)
            val shizukuLabel = getString(when (shizuku) { Semantic.OK -> R.string.shizuku_short_ok; Semantic.WARN -> R.string.shizuku_short_missing; else -> R.string.shizuku_short_unknown })
            ui.restyleChip(shizukuChip, getString(R.string.chip_shizuku, shizukuLabel), shizuku, Glyph.LAYERS)
            fun granted(vararg names: String) = names.all { checkCallingOrSelfPermission(it) == android.content.pm.PackageManager.PERMISSION_GRANTED }
            val smsOk = granted(android.Manifest.permission.RECEIVE_SMS, android.Manifest.permission.SEND_SMS)
            val callOk = granted(android.Manifest.permission.CALL_PHONE) && (Build.VERSION.SDK_INT < 26 || granted(android.Manifest.permission.ANSWER_PHONE_CALLS))
            smsPermTile.value.setText(if (smsOk) R.string.chip_granted else R.string.chip_not_granted)
            smsPermTile.value.setTextColor(if (smsOk) palette.ok else palette.warn)
            callPermTile.value.setText(if (callOk) R.string.chip_granted else R.string.chip_not_granted)
            callPermTile.value.setTextColor(if (callOk) palette.ok else palette.warn)
        }

        // ---------- Settings tab ----------
        fun headingWith(glyph: Glyph, resId: Int) = ui.heading(resId).apply {
            setCompoundDrawablesWithIntrinsicBounds(GlyphDrawable(glyph, palette.accentText, ui.dp(18f)), null, null, null)
            compoundDrawablePadding = ui.dp(8f)
        }
        settingsTab.addView(ui.card().apply {
            addView(headingWith(Glyph.PALETTE, R.string.settings_appearance))
            addView(ui.caption(R.string.settings_theme).apply { setPadding(0, 0, 0, ui.dp(8f)) })
            val choices = ThemeChoice.values()
            addView(ui.segmented(listOf(R.string.theme_system, R.string.theme_light, R.string.theme_dark), choices.indexOf(UiPreferences.theme(this@MainActivity))) { index ->
                if (choices[index] != UiPreferences.theme(this@MainActivity) && UiPreferences.setTheme(this@MainActivity, choices[index])) applyUiChange()
            })
        })
        settingsTab.addView(ui.card().apply {
            addView(headingWith(Glyph.GLOBE, R.string.settings_language))
            val group = RadioGroup(this@MainActivity).apply { orientation = RadioGroup.VERTICAL; isSaveEnabled = false }
            val labels = mapOf(LanguageChoice.AUTO to getString(R.string.language_auto), LanguageChoice.SIMPLIFIED_CHINESE to "简体中文",
                LanguageChoice.HONG_KONG_CHINESE to "繁體中文（香港）", LanguageChoice.ENGLISH to "English", LanguageChoice.RUSSIAN to "Русский")
            val current = UiPreferences.language(this@MainActivity)
            LanguageChoice.values().forEach { choice ->
                group.addView(ui.radio(RadioButton(this@MainActivity), labels.getValue(choice)).apply {
                    id = View.generateViewId()
                    // Generated IDs differ after recreate(); restored check state must never re-fire the listener.
                    isSaveEnabled = false
                    tag = choice
                    isChecked = choice == current
                    if (choice != LanguageChoice.AUTO) nativeLocale(choice)
                })
            }
            group.setOnCheckedChangeListener { g, checkedId ->
                val choice = g.findViewById<RadioButton>(checkedId)?.tag as? LanguageChoice ?: return@setOnCheckedChangeListener
                if (choice != UiPreferences.language(this@MainActivity) && UiPreferences.setLanguage(this@MainActivity, choice)) applyUiChange()
            }
            addView(group)
            addView(ui.caption(R.string.language_help))
        })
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
        settingsTab.addView(smsSettingsAnchor, LinearLayout.LayoutParams(1, 0))
        settingsTab.addView(ui.card().apply {
            addView(headingWith(Glyph.CHAT, R.string.settings_sms))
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
            addView(headingWith(Glyph.LINK, R.string.settings_binding))
            addView(ui.caption(R.string.binding_retire_hint))
            addView(retireButton)
        }
        settingsTab.addView(retireCard)
        val aboutAnchor = View(this)
        settingsTab.addView(aboutAnchor, LinearLayout.LayoutParams(1, 0))
        val consoleRow = ui.row(Glyph.GLOBE, getString(R.string.menu_console), chevron = true).apply { onClick { openConsole("/dashboard") } }
        settingsTab.addView(ui.card().apply {
            addView(headingWith(Glyph.INFO, R.string.settings_about))
            addView(ui.text(14f, palette.text).apply {
                text = getString(R.string.about_version, try { packageManager.getPackageInfo(packageName, 0).versionName } catch (_: Exception) { "?" })
            })
            addView(ui.caption(R.string.foundation_status).apply { setPadding(0, ui.dp(6f), 0, ui.dp(6f)) })
            addView(consoleRow.view)
        })

        // ---------- Overview (device name, today's counts, recent records) ----------
        var overview: DeviceOverview? = null
        var overviewFailed = false
        val overviewGate = OverviewReadGate<DeviceOverview>()
        var overviewCall: okhttp3.Call? = null
        var overviewBinding: String? = null
        fun timeLabel(at: Long): String {
            val date = Date(at)
            val today = DateFormat.format("yyyyMMdd", date) == DateFormat.format("yyyyMMdd", Date())
            val time = DateFormat.getTimeFormat(this).format(date)
            return if (today) time else DateFormat.getDateFormat(this).format(date) + " " + time
        }
        fun renderOverview() {
            val data = overviewGate.current(credentials.fence.displayIdentity()?.id, android.os.SystemClock.elapsedRealtime())
            val counts = listOf(smsInTile to data?.smsIn, smsOutTile to data?.smsOut, callsTile to data?.calls)
            for ((tile, n) in counts) tile.value.text = n?.toString() ?: "—"
            if (data != null && data.deviceName.isNotEmpty()) {
                deviceLine.text = getString(R.string.device_name_label) + "  " + data.deviceName
                deviceLine.visibility = if (boundLayout) View.VISIBLE else View.GONE
            } else deviceLine.visibility = View.GONE
            callsList.removeAllViews(); smsList.removeAllViews()
            val note = getString(when { data == null && overviewFailed -> R.string.records_unavailable; data == null -> R.string.records_loading; else -> R.string.records_note })
            callsNote.text = if (data != null && data.recentCalls.isEmpty()) getString(R.string.records_empty) else note
            smsNote.text = if (data != null && data.sms.isEmpty()) getString(R.string.records_empty) else note
            callsList.visibility = if (data?.recentCalls?.isNotEmpty() == true) View.VISIBLE else View.GONE
            smsList.visibility = if (data?.sms?.isNotEmpty() == true) View.VISIBLE else View.GONE
            data?.recentCalls?.forEach { c ->
                val incoming = UiFormat.incoming(c.kind)
                val row = ui.row(if (incoming) Glyph.ARROW_IN else Glyph.ARROW_OUT, c.peer?.let(UiFormat::phone) ?: getString(R.string.sim_number_unknown),
                    tileFg = if (incoming) palette.accentText else palette.text, tileBg = if (incoming) palette.accentSoft else palette.raised)
                row.subtitle(timeLabel(c.startedAt) + " · " + getString(if (incoming) R.string.call_in else R.string.call_out) + (c.platform?.let { " · " + it.uppercase() } ?: ""))
                val duration = UiFormat.duration(c.answeredAt, c.endedAt)
                when {
                    duration != null -> row.trailing(duration, mono = true)
                    c.answeredAt != null && c.endedAt == null -> row.chip(getString(R.string.call_ongoing), Semantic.ACCENT)
                    c.endedAt != null -> row.chip(getString(R.string.call_not_connected), Semantic.WARN)
                    else -> row.chip(getString(R.string.call_pending), Semantic.UNKNOWN)
                }
                ui.addRow(callsList, row)
            }
            data?.sms?.forEach { s ->
                val row = ui.row(if (s.incoming) Glyph.CHAT_IN else Glyph.SEND, UiFormat.phone(s.peer),
                    tileFg = if (s.incoming) palette.accentText else palette.text, tileBg = if (s.incoming) palette.accentSoft else palette.raised)
                row.subtitle(s.preview)
                row.subtitle.maxLines = 2
                row.trailing(timeLabel(s.at))
                ui.addRow(smsList, row)
            }
        }
        val weak = java.lang.ref.WeakReference(this)
        fun syncOverviewIdentity() {
            val id = credentials.fence.displayIdentity()?.id
            if (id != overviewBinding) {
                overviewCall?.cancel()
                overviewCall = null
                overviewGate.clear(id)
                overviewBinding = id
                overview = null
                overviewFailed = id == null
                renderOverview()
            }
        }
        fun loadOverview() {
            syncOverviewIdentity()
            if (!foreground) return
            val identity = credentials.fence.displayIdentity() ?: return
            val ticket = overviewGate.begin(identity.id) ?: return
            val call = try { DeviceOverviewClient.request(identity.origin, identity.token) } catch (_: Exception) { null }
            if (call == null) {
                overviewGate.finish(identity.id, ticket, null, android.os.SystemClock.elapsedRealtime())
                overviewFailed = true
                renderOverview()
                return
            }
            overviewCall = call
            val handler = mainHandler
            try {
                Thread {
                    val result = DeviceOverviewClient.fetch(call)
                    handler.post {
                        val activity = weak.get() ?: return@post
                        if (activity.isFinishing || activity.isDestroyed || !foreground) return@post
                        if (!identity.matches(credentials.fence.displayIdentity())) { syncOverviewIdentity(); return@post }
                        if (!overviewGate.finish(identity.id, ticket, result, android.os.SystemClock.elapsedRealtime())) return@post
                        overviewCall = null
                        overview = result
                        overviewFailed = result == null
                        renderOverview()
                    }
                }.start()
            } catch (_: RuntimeException) {
                call.cancel()
                overviewCall = null
                overviewGate.finish(identity.id, ticket, null, android.os.SystemClock.elapsedRealtime())
                overviewFailed = true
                renderOverview()
            }
        }
        overviewStop = {
            overviewCall?.cancel()
            overviewCall = null
            overviewGate.clear()
            overviewBinding = null
            overview = null
            overviewFailed = true
            renderOverview()
        }
        overviewReload = { loadOverview(); renderSims() }

        // ---------- Hero, chips and chrome ----------
        fun updateStatusLine() {
            if (!boundLayout) { statusLine.visibility = View.GONE; return }
            val identity = credentials.fence.displayIdentity()
            val host = UiFormat.host(identity?.origin) ?: ""
            val connection = GatewayConnectionObservation.state.currentFor(credentials.fence.startBindingId())
            val paused = prefs.getBoolean("paused", false)
            val ago = UiFormat.secondsAgo(GatewayActivity.heartbeatFor(identity?.id), System.currentTimeMillis())
            val (text, color) = when {
                paused -> getString(R.string.status_line_paused) to palette.warn
                connection == ConnectionObservation.State.CONNECTED && ago != null -> getString(R.string.status_line_connected, host, ago) to palette.ok
                connection == ConnectionObservation.State.CONNECTED -> getString(R.string.status_line_connected_nohb, host) to palette.ok
                connection == ConnectionObservation.State.CONNECTING || connection == ConnectionObservation.State.AWAITING_HELLO ||
                    connection == ConnectionObservation.State.RECONNECTING -> getString(R.string.status_line_connecting, host) to palette.warn
                else -> getString(R.string.status_line_offline, host) to palette.muted
            }
            statusLine.text = "● $text"
            statusLine.setTextColor(color)
            statusLine.visibility = View.VISIBLE
        }
        fun updateHero(binding: BindingFence.State, connection: ConnectionObservation.State) {
            val paused = prefs.getBoolean("paused", false)
            val unbound = binding == BindingFence.State.UNBOUND || binding == BindingFence.State.PENDING_REPLAY
            val (semantic, chipLabel) = when {
                unbound -> { ring.show(StatusRing.Level.IDLE, getString(R.string.hero_unbound), getString(R.string.hero_unbound_sub)); Semantic.UNKNOWN to R.string.chip_unbound }
                binding == BindingFence.State.BOUND && paused -> { ring.show(StatusRing.Level.PAUSED, getString(R.string.hero_paused)); Semantic.WARN to R.string.chip_paused }
                connection == ConnectionObservation.State.CONNECTED -> { ring.show(StatusRing.Level.ONLINE, getString(R.string.hero_online)); Semantic.OK to R.string.chip_running }
                connection == ConnectionObservation.State.CONNECTING || connection == ConnectionObservation.State.AWAITING_HELLO ||
                    connection == ConnectionObservation.State.RECONNECTING || connection == ConnectionObservation.State.DISCONNECTING ->
                    { ring.show(StatusRing.Level.BUSY, getString(R.string.hero_connecting)); Semantic.WARN to R.string.chip_offline }
                connection == ConnectionObservation.State.TERMINAL_CLOSED || connection == ConnectionObservation.State.RECONCILIATION ->
                    { ring.show(StatusRing.Level.BLOCKED, getString(R.string.hero_blocked)); Semantic.ERR to R.string.chip_offline }
                else -> { ring.show(StatusRing.Level.BUSY, getString(R.string.hero_unknown)); Semantic.UNKNOWN to R.string.chip_offline }
            }
            ui.restyleChip(gatewayChip, getString(chipLabel), semantic, if (semantic == Semantic.OK) Glyph.CHECK_CIRCLE else Glyph.CLOCK)
            linkTile.value.setText(when (semantic) { Semantic.OK -> R.string.tile_conn_online; Semantic.UNKNOWN -> R.string.tile_conn_none; else -> R.string.tile_conn_busy })
            linkTile.value.setTextColor(palette.color(semantic))
            pauseLabel.setText(if (paused) R.string.resume_button else R.string.pause_button)
            ui.setGlyph(pauseButton, if (paused) Glyph.PLAY else Glyph.PAUSE)
            updateStatusLine()
        }
        fun layoutFor(state: BindingFence.State) {
            boundLayout = state == BindingFence.State.BOUND || state == BindingFence.State.TERMINAL || state == BindingFence.State.RECONCILIATION
            countTiles.visibility = if (boundLayout) View.VISIBLE else View.GONE
            readinessTiles.visibility = if (boundLayout) View.GONE else View.VISIBLE
            boundSegments.visibility = if (boundLayout) View.VISIBLE else View.GONE
            unboundSegments.visibility = if (boundLayout) View.GONE else View.VISIBLE
            consoleRow.view.visibility = if (credentials.fence.displayIdentity() != null) View.VISIBLE else View.GONE
            if (!boundLayout) deviceLine.visibility = View.GONE
            selectSub(currentSub)
            updateChrome()
        }
        selectSub = { index ->
            currentSub = index.coerceIn(0, if (boundLayout) 2 else 1)
            boundPanes.forEachIndexed { i, pane -> pane.visibility = if (boundLayout && i == currentSub) View.VISIBLE else View.GONE }
            unboundPanes.forEachIndexed { i, pane -> pane.visibility = if (!boundLayout && i == currentSub) View.VISIBLE else View.GONE }
            @Suppress("UNCHECKED_CAST") ((if (boundLayout) boundSegments else unboundSegments).tag as (Int) -> Unit)(currentSub)
        }
        updateChrome = {
            val onStatus = currentTab == 0
            button.visibility = if (onStatus && bindAvailable) View.VISIBLE else View.GONE
            bindNote.visibility = if (!landscape && onStatus && bindAvailable && form.visibility == View.VISIBLE) View.VISIBLE else View.GONE
            pauseButton.visibility = if (onStatus && credentials.state() == BindingFence.State.BOUND) View.VISIBLE else View.GONE
            permissionPanel.exitButton?.visibility = if (currentTab == 1) View.VISIBLE else View.GONE
            checkButton.visibility = if (currentTab == 1) View.VISIBLE else View.GONE
            bottomBar.visibility = if (currentTab == 2) View.GONE else View.VISIBLE
            gatewayChip.visibility = if (onStatus) View.GONE else View.VISIBLE
            shizukuChip.visibility = if (onStatus) View.VISIBLE else View.GONE
            permissionChip.visibility = if (onStatus) View.VISIBLE else View.GONE
        }
        selectTab = { index ->
            currentTab = index
            tabs.forEachIndexed { i, tab -> tab.visibility = if (i == index) View.VISIBLE else View.GONE }
            @Suppress("UNCHECKED_CAST") (segmented.tag as (Int) -> Unit)(index)
            updateChrome()
            scroll.scrollTo(0, 0)
        }
        pauseButton.setOnClickListener {
            if (!foreground || credentials.state() != BindingFence.State.BOUND) return@setOnClickListener
            val paused = !prefs.getBoolean("paused", false)
            prefs.edit().putBoolean("paused", paused).apply()
            gatewayStatusRefresh?.invoke()
        }
        checkButton.setOnClickListener {
            permissionPanel.refresh()
            renderSims()
            loadOverview()
            toast(R.string.check_done)
        }
        more.setOnClickListener {
            PopupMenu(this, more).apply {
                menu.add(0, 1, 0, R.string.menu_refresh)
                menu.add(0, 2, 1, R.string.menu_console).isEnabled = credentials.fence.displayIdentity() != null
                menu.add(0, 3, 2, R.string.menu_about)
                menu.add(0, 4, 3, R.string.details_show)
                setOnMenuItemClickListener { item ->
                    when (item.itemId) {
                        1 -> { permissionPanel.refresh(); renderSims(); loadOverview(); gatewayStatusRefresh?.invoke(); toast(R.string.check_done) }
                        2 -> openConsole("/dashboard")
                        3 -> { selectTab(2); scroll.post { scroll.smoothScrollTo(0, aboutAnchor.top) } }
                        4 -> { selectTab(0); details.visibility = if (details.visibility == View.VISIBLE) View.GONE else View.VISIBLE }
                    }
                    true
                }
            }.show()
        }
        tick = object : Runnable {
            var n = 0
            override fun run() {
                if (isFinishing || isDestroyed || !foreground) return
                updateStatusLine()
                syncOverviewIdentity()
                if (overview != null && overviewGate.current(overviewBinding, android.os.SystemClock.elapsedRealtime()) == null) {
                    overview = null; overviewFailed = true; renderOverview()
                }
                // Refresh the server overview every 30 s while visible.
                if (++n % 30 == 0) loadOverview()
                mainHandler.postDelayed(this, 1000L)
            }
        }
        selectTab(currentTab)
        renderSims()
        renderOverview()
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
            bindAvailable = canStart || canResume
            layoutFor(state)
            button.isEnabled = !running && (canStart || canResume)
            button.setText(if (canResume) R.string.binding_resume else R.string.bind)
            when {
                running -> status.setText(R.string.binding_progress)
                retirementResult == BindingReplay.Result.RETIREMENT_UNCERTAIN -> status.setText(R.string.binding_retire_unknown)
                retirementResult == BindingReplay.Result.RETIREMENT_UNAVAILABLE -> status.setText(R.string.binding_retire_unavailable)
                retirementResult == BindingReplay.Result.RETIRED && canStart -> status.setText(R.string.binding_retired)
                canResume -> status.setText(if (result == BindingReplay.Result.BACKOFF) R.string.binding_retry_later else R.string.binding_outcome_unknown)
                state == BindingFence.State.RECONCILIATION -> status.setText(R.string.binding_pending)
                state == BindingFence.State.BOUND -> status.text = ""
                state == BindingFence.State.TERMINAL -> status.text = ""
                result == BindingReplay.Result.INVALID -> status.setText(R.string.binding_failed)
                else -> status.text = ""
            }
            status.visibility = if (status.text.isNullOrEmpty()) View.GONE else View.VISIBLE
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
                updateHero(binding, connection)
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
        bindingObserver = { mainHandler.post { syncOverviewIdentity(); refreshBinding(); refreshGateway(); if (foreground) loadOverview(); scheduleLocaleRefresh() }; Unit }
            .also { Credentials.registerBindingObserver(it) }
        connectionObserver = {
            mainHandler.post {
                refreshGateway()
                if (!isFinishing && !isDestroyed) {
                    permissionPanel.refresh()
                    if (GatewayConnectionObservation.state.currentFor(credentials.fence.startBindingId()) == ConnectionObservation.State.CONNECTED) loadOverview()
                }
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
