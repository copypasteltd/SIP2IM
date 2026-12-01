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

    private fun states(normal: GradientDrawable, pressed: GradientDrawable, disabled: GradientDrawable) = StateListDrawable().apply {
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

    fun chip(value: CharSequence, semantic: Semantic) = text(12f, p.color(semantic), bold = true).apply {
        text = value
        background = rounded(p.soft(semantic), 12f)
        setPadding(dp(10f), dp(4f), dp(10f), dp(4f))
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
                minHeight = dp(40f)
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
            window.statusBarColor = p.bg
            window.navigationBarColor = p.bg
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

/** The large status ring of scheme 2: a progress arc around a phone glyph, with the state label inside. */
internal class StatusRing(context: Context, private val p: Palette) : View(context) {
    enum class Level { ONLINE, BUSY, IDLE, BLOCKED }
    private var level = Level.IDLE
    private var label = ""
    private val density = resources.displayMetrics.density
    private val track = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 10 * density; color = p.border }
    private val arc = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 10 * density; strokeCap = Paint.Cap.ROUND }
    private val glyph = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 2.5f * density; strokeJoin = Paint.Join.ROUND; strokeCap = Paint.Cap.ROUND; color = p.text }
    private val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = p.text; textSize = 20 * density; textAlign = Paint.Align.CENTER
        typeface = if (Build.VERSION.SDK_INT >= 21) Typeface.create("sans-serif-medium", Typeface.NORMAL) else Typeface.DEFAULT_BOLD
    }
    private val halo = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val box = RectF()
    private val path = Path()

    fun show(level: Level, label: String) {
        if (this.level == level && this.label == label) return
        this.level = level
        this.label = label
        contentDescription = label
        invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val size = (196 * density).toInt()
        setMeasuredDimension(resolveSize(size, widthMeasureSpec), size)
    }

    override fun onDraw(canvas: Canvas) {
        val cx = width / 2f
        val cy = height / 2f
        val r = minOf(width, height) / 2f - track.strokeWidth
        halo.color = when (level) { Level.ONLINE -> p.accentSoft; Level.BLOCKED -> p.errSoft; Level.BUSY -> p.warnSoft; Level.IDLE -> p.raised }
        canvas.drawCircle(cx, cy, r - track.strokeWidth, halo)
        track.pathEffect = if (level == Level.IDLE) DashPathEffect(floatArrayOf(6 * density, 6 * density), 0f) else null
        canvas.drawCircle(cx, cy, r, track)
        box.set(cx - r, cy - r, cx + r, cy + r)
        val sweep = when (level) { Level.ONLINE -> 360f; Level.BUSY -> 250f; Level.BLOCKED -> 360f; Level.IDLE -> 0f }
        arc.color = when (level) { Level.ONLINE -> p.accent; Level.BUSY -> p.warn; Level.BLOCKED -> p.err; Level.IDLE -> p.border }
        if (sweep > 0) canvas.drawArc(box, -90f, sweep, false, arc)
        // Phone glyph above the label.
        val w = 26 * density; val h = 40 * density; val top = cy - h - 4 * density
        box.set(cx - w / 2, top, cx + w / 2, top + h)
        glyph.color = p.text
        canvas.drawRoundRect(box, 6 * density, 6 * density, glyph)
        path.reset(); path.moveTo(cx - 4 * density, top + h - 6 * density); path.lineTo(cx + 4 * density, top + h - 6 * density)
        canvas.drawPath(path, glyph)
        labelPaint.color = p.text
        canvas.drawText(label, cx, cy + 30 * density, labelPaint)
    }
}
