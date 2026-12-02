package io.voipgw.gateway.ui

import android.annotation.TargetApi
import android.app.Activity
import android.content.Context
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.os.Build
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.Switch
import android.widget.TextView

/** Theme choice kept on this device only (Graphite design, scheme 2). */
internal enum class ThemeChoice(val key: String) { SYSTEM("system"), LIGHT("light"), DARK("dark") }

/** Interface language chosen in Settings; AUTO keeps the console-provided locale, then the system locale. */
internal enum class LanguageChoice(val key: String, val locale: ActiveActivityLocale?) {
    AUTO("auto", null),
    SIMPLIFIED_CHINESE("zh-CN", ActiveActivityLocale.SIMPLIFIED_CHINESE),
    HONG_KONG_CHINESE("zh-HK", ActiveActivityLocale.HONG_KONG_CHINESE),
    ENGLISH("en", ActiveActivityLocale.ENGLISH),
    RUSSIAN("ru", ActiveActivityLocale.RUSSIAN),
}

internal object UiPreferences {
    private const val FILE = "gateway"
    private const val THEME = "ui_theme"
    private const val LANGUAGE = "ui_language"

    fun theme(context: Context): ThemeChoice {
        val saved = try { context.getSharedPreferences(FILE, Context.MODE_PRIVATE).getString(THEME, null) } catch (_: RuntimeException) { null }
        return ThemeChoice.values().firstOrNull { it.key == saved } ?: ThemeChoice.SYSTEM
    }

    fun language(context: Context): LanguageChoice {
        val saved = try { context.getSharedPreferences(FILE, Context.MODE_PRIVATE).getString(LANGUAGE, null) } catch (_: RuntimeException) { null }
        return LanguageChoice.values().firstOrNull { it.key == saved } ?: LanguageChoice.AUTO
    }

    fun setTheme(context: Context, value: ThemeChoice): Boolean =
        context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit().putString(THEME, value.key).commit()

    fun setLanguage(context: Context, value: LanguageChoice): Boolean =
        context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit().putString(LANGUAGE, value.key).commit()
}

/** Graphite colour tokens; the same values as docs/design/graphite-tokens.css. */
internal class Palette private constructor(val dark: Boolean) {
    val bg = if (dark) 0xFF0F1013.toInt() else 0xFFF6F7F8.toInt()
    val surface = if (dark) 0xFF15171B.toInt() else 0xFFFFFFFF.toInt()
    val raised = if (dark) 0xFF1B1E23.toInt() else 0xFFF1F2F4.toInt()
    val pressed = if (dark) 0xFF23262C.toInt() else 0xFFE8EAED.toInt()
    val border = if (dark) 0xFF26282E.toInt() else 0xFFE3E5E9.toInt()
    val control = if (dark) 0xFF666A74.toInt() else 0xFF7E838D.toInt()
    val text = if (dark) 0xFFEDEEF0.toInt() else 0xFF111318.toInt()
    val muted = if (dark) 0xFFA3A7AF.toInt() else 0xFF555A64.toInt()
    val subtle = if (dark) 0xFF8A8E97.toInt() else 0xFF636873.toInt()
    val accent = 0xFFC6F432.toInt()
    val accentPressed = 0xFFAEDB1C.toInt()
    val accentFg = if (dark) 0xFF0F1013.toInt() else 0xFF111318.toInt()
    val accentText = if (dark) 0xFFC6F432.toInt() else 0xFF4A6B00.toInt()
    val accentSoft = if (dark) 0xFF232A12.toInt() else 0xFFF1FBD6.toInt()
    val ok = if (dark) 0xFF3DD68C.toInt() else 0xFF0B7A4B.toInt()
    val okSoft = if (dark) 0xFF12261C.toInt() else 0xFFE3F5EC.toInt()
    val warn = if (dark) 0xFFF5A524.toInt() else 0xFF9A5800.toInt()
    val warnSoft = if (dark) 0xFF2A2112.toInt() else 0xFFFDF1DE.toInt()
    val err = if (dark) 0xFFFF6B6B.toInt() else 0xFFC8293A.toInt()
    val errSoft = if (dark) 0xFF2C1618.toInt() else 0xFFFDE7EA.toInt()
    val unk = if (dark) 0xFF9A9EA6.toInt() else 0xFF5F646E.toInt()

    fun color(semantic: Semantic) = when (semantic) { Semantic.OK -> ok; Semantic.WARN -> warn; Semantic.ERR -> err; Semantic.UNKNOWN -> unk; Semantic.ACCENT -> accentText }
    fun soft(semantic: Semantic) = when (semantic) { Semantic.OK -> okSoft; Semantic.WARN -> warnSoft; Semantic.ERR -> errSoft; Semantic.UNKNOWN -> raised; Semantic.ACCENT -> accentSoft }

    companion object {
        fun resolve(context: Context): Palette = Palette(when (UiPreferences.theme(context)) {
            ThemeChoice.LIGHT -> false
            ThemeChoice.DARK -> true
            ThemeChoice.SYSTEM -> (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        })
    }
}

internal enum class Semantic { OK, WARN, ERR, UNKNOWN, ACCENT }

/** Small view factory for the Graphite look on plain framework widgets (API 19+, no AppCompat). */
internal class Ui(private val context: Context, val p: Palette) {
    fun dp(value: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, context.resources.displayMetrics).toInt()
    private val mono: Typeface = Typeface.MONOSPACE
    private val medium: Typeface = if (Build.VERSION.SDK_INT >= 21) Typeface.create("sans-serif-medium", Typeface.NORMAL) else Typeface.DEFAULT_BOLD

    fun rounded(fill: Int, radius: Float, stroke: Int? = null, strokeWidth: Float = 1f) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(radius).toFloat()
        if (stroke != null) setStroke(dp(strokeWidth).coerceAtLeast(1), stroke)
    }

    fun text(size: Float, color: Int = p.text, bold: Boolean = false) = TextView(context).apply {
        textSize = size
        setTextColor(color)
        if (bold) typeface = medium
        setLineSpacing(0f, 1.2f)
    }

    fun title(value: CharSequence) = text(20f, bold = true).apply { text = value }
    fun heading(resId: Int) = text(15f, bold = true).apply {
        setText(resId)
        setPadding(0, 0, 0, dp(8f))
        if (Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true
    }
    fun caption(resId: Int? = null) = text(13f, p.muted).apply { if (resId != null) setText(resId) }
    fun monoText(size: Float, color: Int = p.text) = text(size, color).apply { typeface = mono }
    fun live(view: TextView) = view.apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }

    fun card(padding: Float = 16f) = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        background = rounded(p.surface, 16f, p.border)
        setPadding(dp(padding), dp(padding), dp(padding), dp(padding))
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(12f) }
    }

    fun divider() = View(context).apply {
        setBackgroundColor(p.border)
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1).apply { topMargin = dp(8f); bottomMargin = dp(8f) }
    }

    fun space(height: Float) = View(context).apply { layoutParams = LinearLayout.LayoutParams(1, dp(height)) }

    fun states(normal: GradientDrawable, pressed: GradientDrawable, disabled: GradientDrawable) = StateListDrawable().apply {
        addState(intArrayOf(-android.R.attr.state_enabled), disabled)
        addState(intArrayOf(android.R.attr.state_pressed), pressed)
        addState(intArrayOf(android.R.attr.state_focused), pressed)
        addState(intArrayOf(), normal)
    }

    private fun Button.base(textColor: ColorStateList) = apply {
        isAllCaps = false
        textSize = 15f
        typeface = medium
        setTextColor(textColor)
        minHeight = dp(48f); minimumHeight = dp(48f)
        setPadding(dp(16f), 0, dp(16f), 0)
        if (Build.VERSION.SDK_INT >= 21) stateListAnimator = null
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8f) }
    }

    private fun textStates(enabled: Int, disabled: Int) = ColorStateList(arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf()), intArrayOf(disabled, enabled))

    /** Filled lime button: the one main action of a screen. */
    fun primary(resId: Int? = null) = Button(context).apply {
        if (resId != null) setText(resId)
        background = states(rounded(p.accent, 24f), rounded(p.accentPressed, 24f), rounded(p.raised, 24f))
        base(textStates(p.accentFg, p.subtle))
    }

    fun secondary(resId: Int? = null) = Button(context).apply {
        if (resId != null) setText(resId)
        background = states(rounded(p.raised, 24f, p.border), rounded(p.pressed, 24f, p.control), rounded(p.raised, 24f, p.border))
        base(textStates(p.text, p.subtle))
    }

    fun danger(resId: Int? = null) = Button(context).apply {
        if (resId != null) setText(resId)
        background = states(rounded(Color.TRANSPARENT, 24f, p.err), rounded(p.errSoft, 24f, p.err), rounded(Color.TRANSPARENT, 24f, p.border))
        base(textStates(p.err, p.subtle))
    }

    fun input(label: Int, field: EditText, large: Boolean = false): LinearLayout {
        field.apply {
            id = if (id == View.NO_ID) View.generateViewId() else id
            background = states(rounded(p.raised, 12f, p.control), rounded(p.raised, 12f, p.accentText, 2f), rounded(p.raised, 12f, p.border))
            setTextColor(p.text)
            setHintTextColor(p.subtle)
            setPadding(dp(14f), dp(12f), dp(14f), dp(12f))
            textSize = if (large) 24f else 16f
            if (large) {
                typeface = mono
                gravity = Gravity.CENTER
                if (Build.VERSION.SDK_INT >= 21) letterSpacing = 0.5f
            }
            minHeight = dp(48f)
        }
        return LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(8f), 0, dp(4f))
            addView(text(13f, p.muted).apply { setText(label); labelFor = field.id; setPadding(0, 0, 0, dp(6f)) })
            addView(field, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
    }

    fun switchRow(view: Switch, label: Int) = view.apply {
        setText(label)
        textSize = 15f
        setTextColor(p.text)
        minHeight = dp(52f)
        setPadding(0, dp(4f), 0, dp(4f))
        if (Build.VERSION.SDK_INT >= 23) Api23.tint(this, p)
    }

    fun radio(view: RadioButton, label: CharSequence) = view.apply {
        text = label
        textSize = 15f
        setTextColor(p.text)
        minHeight = dp(48f)
        if (Build.VERSION.SDK_INT >= 21) Api21.tint(this, p)
    }

    /** Colour dot + status sentence, used for every readback row. */
    fun statusRow(): StatusRow = StatusRow(this, context)

    fun chip(value: CharSequence, semantic: Semantic) = text(11f, p.color(semantic), bold = true).apply {
        text = value
        background = rounded(p.soft(semantic), 12f)
        setPadding(dp(8f), dp(3f), dp(8f), dp(3f))
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
    }

    /** Pill-shaped segmented control (scheme 2). */
    fun segmented(labels: List<Int>, selected: Int, onSelect: (Int) -> Unit): LinearLayout {
        val row = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            background = rounded(p.raised, 22f, p.border)
            setPadding(dp(4f), dp(4f), dp(4f), dp(4f))
        }
        val items = labels.mapIndexed { index, label ->
            text(14f, p.muted, bold = true).apply {
                setText(label)
                gravity = Gravity.CENTER
                minHeight = dp(48f)
                setPadding(dp(4f), dp(4f), dp(4f), dp(4f))
                isSaveEnabled = false
                isClickable = true
                isFocusable = true
                setOnClickListener { onSelect(index) }
                row.addView(this, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            }
        }
        fun mark(index: Int) = items.forEachIndexed { i, item ->
            val on = i == index
            item.setTextColor(if (on) p.accentFg else p.muted)
            item.background = if (on) rounded(p.accent, 18f) else null
            item.isSelected = on
            if (Build.VERSION.SDK_INT >= 21) item.contentDescription = null
        }
        mark(selected)
        row.tag = { index: Int -> mark(index) }
        return row
    }

    fun glyph(glyph: Glyph, color: Int, size: Float = 20f) = ImageView(context).apply {
        setImageDrawable(GlyphDrawable(glyph, color, dp(size)))
        layoutParams = LinearLayout.LayoutParams(dp(size), dp(size))
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    /** Icon on a tinted rounded square, used at the start of list rows and tiles. */
    fun iconTile(glyph: Glyph, fg: Int, bg: Int, size: Float = 36f) = android.widget.FrameLayout(context).apply {
        background = rounded(bg, 10f)
        addView(glyph(glyph, fg, size * 0.56f), android.widget.FrameLayout.LayoutParams(dp(size * 0.56f), dp(size * 0.56f), Gravity.CENTER))
        layoutParams = LinearLayout.LayoutParams(dp(size), dp(size))
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    fun chipWithGlyph(value: CharSequence, semantic: Semantic, glyph: Glyph) = chip(value, semantic).apply {
        setCompoundDrawablesWithIntrinsicBounds(GlyphDrawable(glyph, p.color(semantic), dp(14f)), null, null, null)
        compoundDrawablePadding = dp(5f)
    }

    fun restyleChip(chip: TextView, value: CharSequence, semantic: Semantic, glyph: Glyph? = null) {
        chip.text = value
        chip.setTextColor(p.color(semantic))
        chip.background = rounded(p.soft(semantic), 12f)
        if (glyph != null) chip.setCompoundDrawablesWithIntrinsicBounds(GlyphDrawable(glyph, p.color(semantic), dp(14f)), null, null, null)
    }

    fun sectionTitle(resId: Int) = text(13f, p.muted, bold = true).apply {
        setText(resId)
        setPadding(dp(4f), dp(12f), 0, dp(8f))
        if (Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true
    }

    /** Rounded list container; rows are separated by hairlines. */
    fun list() = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        background = rounded(p.surface, 16f, p.border)
        setPadding(0, dp(4f), 0, dp(4f))
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(12f) }
    }

    fun addRow(list: LinearLayout, row: ListRow) {
        if (list.childCount > 0) list.addView(View(context).apply { setBackgroundColor(p.border) },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1).apply { leftMargin = dp(64f) })
        list.addView(row.view)
    }

    fun row(glyph: Glyph, title: CharSequence, chevron: Boolean = false, tileFg: Int = p.text, tileBg: Int = p.raised) = ListRow(this, context, glyph, title, chevron, tileFg, tileBg)

    fun statTile(glyph: Glyph, label: CharSequence) = StatTile(this, context, glyph, label)

    /** Full-width button with a leading icon; used in the bottom action bar. */
    fun iconButton(glyph: Glyph, primary: Boolean = true): Pair<LinearLayout, TextView> {
        val fg = if (primary) p.accentFg else p.text
        val label = text(16f, fg, bold = true)
        val icon = ImageView(context).apply { setImageDrawable(GlyphDrawable(glyph, fg, dp(18f))) }
        val box = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            minimumHeight = dp(52f)
            isClickable = true; isFocusable = true
            accessibilityDelegate = object : View.AccessibilityDelegate() {
                override fun onInitializeAccessibilityNodeInfo(host: View, info: android.view.accessibility.AccessibilityNodeInfo) {
                    super.onInitializeAccessibilityNodeInfo(host, info)
                    info.className = "android.widget.Button"
                    info.text = label.text
                }
            }
            background = if (primary) states(rounded(p.accent, 26f), rounded(p.accentPressed, 26f), rounded(p.raised, 26f))
                else states(rounded(p.raised, 26f, p.border), rounded(p.pressed, 26f, p.control), rounded(p.raised, 26f, p.border))
            addView(icon, LinearLayout.LayoutParams(dp(18f), dp(18f)).apply { rightMargin = dp(8f) })
            addView(label)
        }
        return box to label
    }

    fun setGlyph(button: LinearLayout, glyph: Glyph, primary: Boolean = true) {
        (button.getChildAt(0) as? ImageView)?.setImageDrawable(GlyphDrawable(glyph, if (primary) p.accentFg else p.text, dp(18f)))
    }

    @TargetApi(23)
    private object Api23 {
        fun tint(view: Switch, p: Palette) {
            val checked = intArrayOf(android.R.attr.state_checked)
            // Off: a visible control-grey track with a contrasting thumb in both themes (design spec §8.2, ≥ 3:1).
            view.thumbTintList = ColorStateList(arrayOf(checked, intArrayOf()), intArrayOf(p.accentFg, if (p.dark) p.text else 0xFFFFFFFF.toInt()))
            view.trackTintList = ColorStateList(arrayOf(checked, intArrayOf()), intArrayOf(p.accent, p.control))
            view.trackTintMode = android.graphics.PorterDuff.Mode.SRC
        }
    }

    @TargetApi(21)
    private object Api21 {
        fun tint(view: RadioButton, p: Palette) {
            view.buttonTintList = ColorStateList(arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf()), intArrayOf(p.accentText, p.control))
        }
    }

    companion object {
        /** Status and navigation bars follow the theme. */
        fun applyWindow(activity: Activity, p: Palette) {
            if (Build.VERSION.SDK_INT >= 21) WindowApi.apply(activity, p)
        }
    }

    @TargetApi(21)
    private object WindowApi {
        fun apply(activity: Activity, p: Palette) {
            val window = activity.window
            // Light system icons cannot be made dark before these API levels. Keep those bars dark for contrast.
            window.statusBarColor = if (!p.dark && Build.VERSION.SDK_INT < 23) 0xFF15171B.toInt() else p.bg
            window.navigationBarColor = if (!p.dark && Build.VERSION.SDK_INT < 27) 0xFF15171B.toInt() else p.bg
            if (Build.VERSION.SDK_INT >= 23 && !p.dark) {
                var flags = window.decorView.systemUiVisibility or View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                if (Build.VERSION.SDK_INT >= 27) flags = flags or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
                window.decorView.systemUiVisibility = flags
            }
        }
    }
}

internal class StatusRow(private val ui: Ui, context: Context) {
    private val dot = View(context)
    val text: TextView = ui.live(ui.text(14f, ui.p.text))
    val view = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.TOP
        setPadding(0, ui.dp(10f), 0, ui.dp(10f))
        addView(dot, LinearLayout.LayoutParams(ui.dp(10f), ui.dp(10f)).apply { topMargin = ui.dp(6f); rightMargin = ui.dp(12f) })
        addView(text, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    }
    var semantic: Semantic = Semantic.UNKNOWN
        private set

    fun show(value: CharSequence, semantic: Semantic) {
        if (text.text.toString() != value.toString()) text.text = value
        this.semantic = semantic
        dot.background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            if (semantic == Semantic.UNKNOWN) { setColor(Color.TRANSPARENT); setStroke(ui.dp(1.5f), ui.p.unk) } else setColor(ui.p.color(semantic))
        }
    }
}

/** Icon tile, title, optional subtitle, trailing value or chip and an optional chevron; tapping can reveal a detail area. */
internal class ListRow(private val ui: Ui, context: Context, glyph: Glyph, title: CharSequence, chevron: Boolean, tileFg: Int, tileBg: Int) {
    private val tile = ui.iconTile(glyph, tileFg, tileBg)
    val title: TextView = ui.text(15f, ui.p.text, bold = true).apply { text = title }
    val subtitle: TextView = ui.text(13f, ui.p.muted).apply { visibility = View.GONE }
    val chip: TextView = ui.chip("", Semantic.UNKNOWN).apply { visibility = View.GONE }
    val trailing: TextView = ui.text(13f, ui.p.muted).apply { visibility = View.GONE; gravity = Gravity.END }
    private val arrow = ui.glyph(Glyph.CHEVRON, ui.p.subtle, 18f).apply { visibility = if (chevron) View.VISIBLE else View.GONE }
    /** Extra content shown under the row when expanded (detail text, action buttons). */
    val detail = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE; setPadding(ui.dp(64f), 0, ui.dp(16f), ui.dp(12f)) }
    private val head = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = ui.dp(60f)
        setPadding(ui.dp(14f), ui.dp(10f), ui.dp(12f), ui.dp(10f))
        addView(tile)
        addView(LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(ui.dp(14f), 0, ui.dp(8f), 0)
            addView(this@ListRow.title)
            addView(subtitle)
            addView(chip, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = ui.dp(4f) })
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        addView(trailing)
        addView(arrow)
    }
    val view = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL; addView(head); addView(detail) }

    fun onClick(action: () -> Unit) {
        head.isClickable = true; head.isFocusable = true
        head.background = StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_pressed), ColorDrawable(ui.p.pressed))
            addState(intArrayOf(android.R.attr.state_focused), ColorDrawable(ui.p.pressed))
        }
        head.setOnClickListener { action() }
    }

    /** Tapping the row shows or hides [detail]. */
    fun expandable() {
        head.accessibilityDelegate = object : View.AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: android.view.accessibility.AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.addAction(if (detail.visibility == View.VISIBLE) android.view.accessibility.AccessibilityNodeInfo.ACTION_COLLAPSE else android.view.accessibility.AccessibilityNodeInfo.ACTION_EXPAND)
            }
        }
        onClick { detail.visibility = if (detail.visibility == View.VISIBLE) View.GONE else View.VISIBLE }
    }

    fun subtitle(value: CharSequence?) {
        subtitle.text = value ?: ""
        subtitle.visibility = if (value.isNullOrEmpty()) View.GONE else View.VISIBLE
    }

    fun chip(value: CharSequence?, semantic: Semantic, glyph: Glyph? = null) {
        if (value.isNullOrEmpty()) { chip.visibility = View.GONE; return }
        ui.restyleChip(chip, value, semantic, glyph)
        chip.visibility = View.VISIBLE
    }

    fun trailing(value: CharSequence?, mono: Boolean = false) {
        trailing.text = value ?: ""
        if (mono) trailing.typeface = Typeface.MONOSPACE
        trailing.visibility = if (value.isNullOrEmpty()) View.GONE else View.VISIBLE
    }
}

/** Small summary card: icon and label on one line, a large value underneath. */
internal class StatTile(ui: Ui, context: Context, private val glyph: Glyph, label: CharSequence) {
    private val icon = ui.glyph(glyph, ui.p.muted, 16f)
    val label: TextView = ui.text(12f, ui.p.muted).apply { text = label; maxLines = 1; ellipsize = TextUtils.TruncateAt.END }
    val value: TextView = ui.text(22f, ui.p.text, bold = true).apply { maxLines = 1; ellipsize = TextUtils.TruncateAt.END; setPadding(0, ui.dp(6f), 0, 0) }
    val view = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        background = ui.rounded(ui.p.surface, 14f, ui.p.border)
        setPadding(ui.dp(12f), ui.dp(12f), ui.dp(12f), ui.dp(12f))
        addView(LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(icon)
            addView(this@StatTile.label, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { leftMargin = ui.dp(6f) })
        })
        addView(value)
    }

    /** Colour the tile for a semantic summary (checks page). */
    fun tint(fg: Int, bg: Int, border: Int, ui: Ui) {
        view.background = ui.rounded(bg, 14f, border)
        value.setTextColor(fg)
        label.setTextColor(fg)
        icon.setImageDrawable(GlyphDrawable(glyph, fg, ui.dp(16f)))
    }
}

/** The large status ring of scheme 2: an arc around a phone glyph with a title and an optional second line. */
internal class StatusRing(context: Context, private val p: Palette) : View(context) {
    enum class Level { ONLINE, BUSY, IDLE, BLOCKED, PAUSED }
    private var title = ""
    private var subtitle = ""
    private var fraction = 0f
    private var arcColor = p.accent
    private var dashed = false
    private val density = resources.displayMetrics.density
    private val track = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 12 * density; color = p.border }
    private val arc = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 12 * density; strokeCap = Paint.Cap.ROUND }
    private val inner = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL; color = p.surface }
    private val fontScale = resources.displayMetrics.scaledDensity
    private val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = p.text; textSize = 19 * fontScale; textAlign = Paint.Align.CENTER
        typeface = if (Build.VERSION.SDK_INT >= 21) Typeface.create("sans-serif-medium", Typeface.NORMAL) else Typeface.DEFAULT_BOLD
    }
    private val subPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = p.muted; textSize = 12 * fontScale; textAlign = Paint.Align.CENTER }
    private val box = RectF()
    private val phone = GlyphDrawable(Glyph.DEVICE, p.text, (44 * density).toInt())

    /** Convenience states for the gateway; [show] with an explicit fraction is used by the checks summary. */
    fun show(level: Level, title: String, subtitle: String = "") = show(title, subtitle, when (level) {
        Level.ONLINE -> 1f; Level.BUSY -> 0.62f; Level.IDLE -> 0.24f; Level.BLOCKED -> 1f; Level.PAUSED -> 1f
    }, when (level) {
        Level.ONLINE, Level.IDLE -> p.accent; Level.BUSY, Level.PAUSED -> p.warn; Level.BLOCKED -> p.err
    }, dashed = level == Level.PAUSED)

    fun show(title: String, subtitle: String, fraction: Float, color: Int, dashed: Boolean = false) {
        if (this.title == title && this.subtitle == subtitle && this.fraction == fraction && arcColor == color && this.dashed == dashed) return
        this.title = title; this.subtitle = subtitle; this.fraction = fraction.coerceIn(0f, 1f); arcColor = color; this.dashed = dashed
        contentDescription = if (subtitle.isEmpty()) title else "$title. $subtitle"
        invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val base = if (resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE) 128 else 152
        val size = (base * density + maxOf(0f, fontScale - density) * 48).toInt()
        setMeasuredDimension(resolveSize(size, widthMeasureSpec), size)
    }

    private fun fit(paint: Paint, text: String, max: Float, base: Float): String {
        paint.textSize = base
        while (paint.measureText(text) > max && paint.textSize > base * 0.7f) paint.textSize -= density
        if (paint.measureText(text) <= max) return text
        var cut = text
        while (cut.isNotEmpty() && paint.measureText("$cut…") > max) cut = cut.dropLast(1)
        return "$cut…"
    }

    override fun onDraw(canvas: Canvas) {
        val cx = width / 2f
        val cy = height / 2f
        val r = minOf(width, height) / 2f - track.strokeWidth / 2 - density
        canvas.drawCircle(cx, cy, r - track.strokeWidth / 2, inner)
        canvas.drawCircle(cx, cy, r, track)
        box.set(cx - r, cy - r, cx + r, cy + r)
        arc.color = arcColor
        arc.pathEffect = if (dashed) DashPathEffect(floatArrayOf(10 * density, 8 * density), 0f) else null
        if (fraction > 0f) canvas.drawArc(box, -90f, 360f * fraction, false, arc)
        val g = (44 * density).toInt()
        val top = (cy - g - 6 * density).toInt()
        phone.setBounds((cx - g / 2).toInt(), top, (cx + g / 2).toInt(), top + g)
        phone.draw(canvas)
        val textWidth = r * 1.6f
        canvas.drawText(fit(titlePaint, title, textWidth, 19 * fontScale), cx, cy + 26 * density, titlePaint)
        if (subtitle.isNotEmpty()) canvas.drawText(fit(subPaint, subtitle, textWidth, 12 * fontScale), cx, cy + 46 * density, subPaint)
    }
}

/** Title block on the left, chips on the right; the chips drop below the title when both do not fit on one line. */
internal class HeaderRow(context: Context, private val title: View, private val chips: View, private val trailing: View) : ViewGroup(context) {
    private var stacked = false
    init { addView(title); addView(chips); addView(trailing) }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val width = MeasureSpec.getSize(widthMeasureSpec)
        val free = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
        measureChild(trailing, free, free)
        val avail = (width - paddingLeft - paddingRight - trailing.measuredWidth).coerceAtLeast(0)
        measureChild(title, MeasureSpec.makeMeasureSpec(avail, MeasureSpec.AT_MOST), free)
        measureChild(chips, free, free)
        val gap = (8 * resources.displayMetrics.density).toInt()
        stacked = title.measuredWidth + gap + chips.measuredWidth > avail
        if (stacked) measureChild(chips, MeasureSpec.makeMeasureSpec(width - paddingLeft - paddingRight, MeasureSpec.AT_MOST), free)
        val rowTop = maxOf(title.measuredHeight, trailing.measuredHeight, if (stacked) 0 else chips.measuredHeight)
        val height = paddingTop + rowTop + (if (stacked) gap + chips.measuredHeight else 0) + paddingBottom
        setMeasuredDimension(width, height)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val w = r - l
        val rowTop = maxOf(title.measuredHeight, trailing.measuredHeight, if (stacked) 0 else chips.measuredHeight)
        val tx = w - paddingRight - trailing.measuredWidth
        trailing.layout(tx, paddingTop + (rowTop - trailing.measuredHeight) / 2, tx + trailing.measuredWidth, paddingTop + (rowTop + trailing.measuredHeight) / 2)
        title.layout(paddingLeft, paddingTop + (rowTop - title.measuredHeight) / 2, paddingLeft + title.measuredWidth, paddingTop + (rowTop + title.measuredHeight) / 2)
        if (stacked) {
            val y = paddingTop + rowTop + (8 * resources.displayMetrics.density).toInt()
            chips.layout(paddingLeft, y, paddingLeft + chips.measuredWidth, y + chips.measuredHeight)
        } else {
            val x = tx - chips.measuredWidth
            chips.layout(x, paddingTop + (rowTop - chips.measuredHeight) / 2, tx, paddingTop + (rowTop + chips.measuredHeight) / 2)
        }
    }
}

/** Six-digit code entry drawn as six boxes; still a single EditText for IME, paste and accessibility. */
internal class CodeField(context: Context, private val p: Palette) : EditText(context) {
    private val density = resources.displayMetrics.density
    private val boxPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 1.2f * density }
    private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val digitPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { textAlign = Paint.Align.CENTER; typeface = Typeface.MONOSPACE; textSize = 22 * resources.displayMetrics.scaledDensity }
    private val box = RectF()
    init {
        isCursorVisible = false
        setTextColor(Color.TRANSPARENT)
        setBackgroundColor(Color.TRANSPARENT)
        minHeight = (52 * density).toInt()
        setPadding(0, 0, 0, 0)
        filters = arrayOf(android.text.InputFilter.LengthFilter(6))
        isLongClickable = true
    }

    override fun onDraw(canvas: Canvas) {
        val gap = 8 * density
        val w = (width - gap * 5) / 6f
        val h = height.toFloat()
        val value = text?.toString().orEmpty()
        digitPaint.color = p.text
        for (i in 0 until 6) {
            val left = i * (w + gap)
            box.set(left + density, density, left + w - density, h - density)
            val current = isFocused && i == minOf(value.length, 5)
            fillPaint.color = if (isEnabled) p.raised else p.bg
            canvas.drawRoundRect(box, 10 * density, 10 * density, fillPaint)
            boxPaint.color = if (current) p.accentText else p.control
            boxPaint.strokeWidth = (if (current) 2f else 1.2f) * density
            canvas.drawRoundRect(box, 10 * density, 10 * density, boxPaint)
            if (i < value.length) canvas.drawText(value[i].toString(), left + w / 2, h / 2 - (digitPaint.descent() + digitPaint.ascent()) / 2, digitPaint)
        }
    }

    override fun onSelectionChanged(selStart: Int, selEnd: Int) {
        val end = text?.length ?: 0
        if (selStart != end || selEnd != end) setSelection(end) else super.onSelectionChanged(selStart, selEnd)
    }
}

/** Camera viewfinder: lime corner brackets around a centred area. */
internal class Viewfinder(context: Context, private val color: Int, private val glyphColor: Int? = null) : View(context) {
    private val density = resources.displayMetrics.density
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 4 * density; strokeCap = Paint.Cap.ROUND; this.color = this@Viewfinder.color }
    private val path = Path()
    private val glyph = glyphColor?.let { GlyphDrawable(Glyph.SCAN, it, (40 * density).toInt()) }
    var frameFraction = 1f

    override fun onDraw(canvas: Canvas) {
        val size = minOf(width, height) * frameFraction
        val l = (width - size) / 2; val t = (height - size) / 2; val r = l + size; val b = t + size
        val arm = size * 0.18f
        path.reset()
        path.moveTo(l, t + arm); path.lineTo(l, t); path.lineTo(l + arm, t)
        path.moveTo(r - arm, t); path.lineTo(r, t); path.lineTo(r, t + arm)
        path.moveTo(r, b - arm); path.lineTo(r, b); path.lineTo(r - arm, b)
        path.moveTo(l + arm, b); path.lineTo(l, b); path.lineTo(l, b - arm)
        canvas.drawPath(path, paint)
        glyph?.let {
            val g = (40 * density).toInt()
            it.setBounds((width - g) / 2, (height - g) / 2, (width + g) / 2, (height + g) / 2)
            it.draw(canvas)
        }
    }
}
