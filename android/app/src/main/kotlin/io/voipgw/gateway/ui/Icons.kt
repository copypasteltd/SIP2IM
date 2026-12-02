package io.voipgw.gateway.ui

import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.drawable.Drawable

/** Line icons on a 24-unit grid with a 1.8-unit stroke, drawn in code so they work from API 19 without vector support. */
internal enum class Glyph {
    PHONE, DEVICE, CHAT, SEND, SIM, SIM_OFF, GEAR, GLOBE, PALETTE, BELL, LAYERS, BATTERY, GAUGE, WARN, CHECK,
    CHECK_CIRCLE, INFO, CHEVRON, SCAN, PAUSE, PLAY, REFRESH, MORE, SHIELD, CLOCK, ARROW_IN, ARROW_OUT, CHAT_IN, SIGNAL, LINK
}

internal class GlyphDrawable(private val glyph: Glyph, private val ink: Int, private val sizePx: Int) : Drawable() {
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE; strokeWidth = 1.8f; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND; this.color = ink
    }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL; this.color = ink }
    private val path = Path()
    private val box = RectF()

    override fun getIntrinsicWidth() = sizePx
    override fun getIntrinsicHeight() = sizePx
    override fun setAlpha(alpha: Int) { stroke.alpha = alpha; fill.alpha = alpha }
    override fun setColorFilter(colorFilter: ColorFilter?) { stroke.colorFilter = colorFilter; fill.colorFilter = colorFilter }
    @Deprecated("Deprecated in Java")
    override fun getOpacity() = PixelFormat.TRANSLUCENT

    override fun draw(canvas: Canvas) {
        val b = bounds
        if (b.width() <= 0) return
        canvas.save()
        canvas.translate(b.left.toFloat(), b.top.toFloat())
        canvas.scale(b.width() / 24f, b.height() / 24f)
        paint(canvas)
        canvas.restore()
    }

    private fun line(c: Canvas, x1: Float, y1: Float, x2: Float, y2: Float) = c.drawLine(x1, y1, x2, y2, stroke)
    private fun poly(c: Canvas, vararg p: Float, close: Boolean = false) {
        path.reset(); path.moveTo(p[0], p[1])
        var i = 2
        while (i < p.size) { path.lineTo(p[i], p[i + 1]); i += 2 }
        if (close) path.close()
        c.drawPath(path, stroke)
    }
    private fun rrect(c: Canvas, l: Float, t: Float, r: Float, bt: Float, rad: Float) { box.set(l, t, r, bt); c.drawRoundRect(box, rad, rad, stroke) }
    private fun circle(c: Canvas, x: Float, y: Float, r: Float) = c.drawCircle(x, y, r, stroke)
    private fun dot(c: Canvas, x: Float, y: Float, r: Float = 1.2f) = c.drawCircle(x, y, r, fill)

    private fun handset(c: Canvas) {
        path.reset()
        path.moveTo(5f, 4f); path.lineTo(8.5f, 4f); path.lineTo(10.5f, 9f); path.lineTo(8f, 10.5f)
        path.quadTo(9.6f, 14.4f, 13.5f, 16f); path.lineTo(15f, 13.5f); path.lineTo(20f, 15.5f); path.lineTo(20f, 19f)
        path.quadTo(20f, 21f, 18f, 21f); path.cubicTo(9.5f, 21f, 3f, 14.5f, 3f, 6f); path.quadTo(3f, 4f, 5f, 4f); path.close()
        c.drawPath(path, stroke)
    }

    private fun bubble(c: Canvas) {
        rrect(c, 3f, 4f, 21f, 16f, 3.5f)
        poly(c, 7.5f, 16f, 7.5f, 20f, 11.5f, 16f)
    }

    private fun sim(c: Canvas) {
        path.reset(); path.moveTo(8f, 3f); path.lineTo(15f, 3f); path.lineTo(19f, 7f); path.lineTo(19f, 19f)
        path.quadTo(19f, 21f, 17f, 21f); path.lineTo(7f, 21f); path.quadTo(5f, 21f, 5f, 19f); path.lineTo(5f, 6f)
        path.quadTo(5f, 3f, 8f, 3f); path.close(); c.drawPath(path, stroke)
        rrect(c, 8.5f, 11f, 15.5f, 17.5f, 1f)
    }

    private fun paint(c: Canvas) {
        when (glyph) {
            Glyph.PHONE -> handset(c)
            Glyph.DEVICE -> { rrect(c, 7f, 2.5f, 17f, 21.5f, 2.5f); line(c, 11f, 18.5f, 13f, 18.5f) }
            Glyph.CHAT -> { bubble(c); dot(c, 8.5f, 10f); dot(c, 12f, 10f); dot(c, 15.5f, 10f) }
            Glyph.CHAT_IN -> { bubble(c); poly(c, 12f, 6.5f, 12f, 12.5f); poly(c, 9.5f, 10f, 12f, 12.5f, 14.5f, 10f) }
            Glyph.SEND -> { poly(c, 21f, 3f, 3f, 10.5f, 10f, 13.5f, 13.5f, 21f, close = true); line(c, 10f, 13.5f, 21f, 3f) }
            Glyph.SIM -> sim(c)
            Glyph.SIM_OFF -> { sim(c); line(c, 3f, 3f, 21f, 21f) }
            Glyph.GEAR -> {
                circle(c, 12f, 12f, 3f); circle(c, 12f, 12f, 7f)
                for (i in 0 until 8) {
                    val a = Math.toRadians(i * 45.0)
                    line(c, (12 + 7 * Math.cos(a)).toFloat(), (12 + 7 * Math.sin(a)).toFloat(), (12 + 9.5 * Math.cos(a)).toFloat(), (12 + 9.5 * Math.sin(a)).toFloat())
                }
            }
            Glyph.GLOBE -> { circle(c, 12f, 12f, 9f); box.set(8f, 3f, 16f, 21f); c.drawOval(box, stroke); line(c, 3f, 12f, 21f, 12f) }
            Glyph.PALETTE -> {
                path.reset(); path.moveTo(12f, 3f); path.cubicTo(7f, 3f, 3f, 7f, 3f, 12f); path.cubicTo(3f, 17f, 7f, 21f, 12f, 21f)
                path.cubicTo(13.5f, 21f, 14f, 19.5f, 13.3f, 18.4f); path.cubicTo(12.4f, 17f, 13.3f, 15.5f, 15f, 15.5f); path.lineTo(17f, 15.5f)
                path.cubicTo(19.2f, 15.5f, 21f, 13.7f, 21f, 11.5f); path.cubicTo(21f, 6.8f, 17f, 3f, 12f, 3f); c.drawPath(path, stroke)
                dot(c, 7.5f, 11f); dot(c, 10f, 7f); dot(c, 14.5f, 7f)
            }
            Glyph.BELL -> {
                path.reset(); path.moveTo(6f, 16f); path.lineTo(6f, 11f); path.cubicTo(6f, 7.5f, 8.7f, 5f, 12f, 5f)
                path.cubicTo(15.3f, 5f, 18f, 7.5f, 18f, 11f); path.lineTo(18f, 16f); path.lineTo(19.5f, 17.5f); path.lineTo(4.5f, 17.5f); path.close()
                c.drawPath(path, stroke); line(c, 10f, 20.5f, 14f, 20.5f)
            }
            Glyph.LAYERS -> { poly(c, 12f, 3f, 21f, 8f, 12f, 13f, 3f, 8f, close = true); poly(c, 3f, 12f, 12f, 17f, 21f, 12f); poly(c, 3f, 16f, 12f, 21f, 21f, 16f) }
            Glyph.BATTERY -> { rrect(c, 3f, 7f, 19f, 17f, 2f); line(c, 21.5f, 10.5f, 21.5f, 13.5f); poly(c, 12f, 9f, 9.5f, 12.5f, 12.5f, 12.5f, 10f, 16f) }
            Glyph.GAUGE -> { box.set(3f, 5f, 21f, 23f); c.drawArc(box, 180f, 180f, false, stroke); line(c, 12f, 14f, 16.5f, 9f); dot(c, 12f, 14f, 1.5f) }
            Glyph.WARN -> { poly(c, 12f, 3.5f, 22f, 20f, 2f, 20f, close = true); line(c, 12f, 9.5f, 12f, 14f); dot(c, 12f, 17f) }
            Glyph.CHECK -> poly(c, 5f, 12.5f, 10f, 17f, 19f, 7f)
            Glyph.CHECK_CIRCLE -> { circle(c, 12f, 12f, 9f); poly(c, 8f, 12.2f, 11f, 15f, 16f, 9.5f) }
            Glyph.INFO -> { circle(c, 12f, 12f, 9f); line(c, 12f, 11f, 12f, 16.5f); dot(c, 12f, 7.8f) }
            Glyph.CHEVRON -> poly(c, 9f, 6f, 15f, 12f, 9f, 18f)
            Glyph.SCAN -> {
                poly(c, 3f, 8f, 3f, 3f, 8f, 3f); poly(c, 16f, 3f, 21f, 3f, 21f, 8f)
                poly(c, 21f, 16f, 21f, 21f, 16f, 21f); poly(c, 8f, 21f, 3f, 21f, 3f, 16f); line(c, 7f, 12f, 17f, 12f)
            }
            Glyph.PAUSE -> { line(c, 9f, 6f, 9f, 18f); line(c, 15f, 6f, 15f, 18f) }
            Glyph.PLAY -> poly(c, 8f, 5f, 19f, 12f, 8f, 19f, close = true)
            Glyph.REFRESH -> { box.set(4f, 4f, 20f, 20f); c.drawArc(box, -60f, 300f, false, stroke); poly(c, 16f, 2.8f, 16.3f, 5.6f, 13.5f, 6.2f) }
            Glyph.MORE -> { dot(c, 12f, 5f, 1.7f); dot(c, 12f, 12f, 1.7f); dot(c, 12f, 19f, 1.7f) }
            Glyph.SHIELD -> {
                path.reset(); path.moveTo(12f, 3f); path.lineTo(19f, 6f); path.lineTo(19f, 11f); path.cubicTo(19f, 16f, 16f, 19.5f, 12f, 21f)
                path.cubicTo(8f, 19.5f, 5f, 16f, 5f, 11f); path.lineTo(5f, 6f); path.close(); c.drawPath(path, stroke)
                poly(c, 9f, 12f, 11.3f, 14.3f, 15.5f, 10f)
            }
            Glyph.CLOCK -> { circle(c, 12f, 12f, 9f); poly(c, 12f, 7f, 12f, 12f, 15.5f, 14f) }
            Glyph.ARROW_IN -> { line(c, 17f, 7f, 7f, 17f); poly(c, 7f, 10f, 7f, 17f, 14f, 17f) }
            Glyph.ARROW_OUT -> { line(c, 7f, 17f, 17f, 7f); poly(c, 10f, 7f, 17f, 7f, 17f, 14f) }
            Glyph.SIGNAL -> { line(c, 5f, 19f, 5f, 16f); line(c, 10f, 19f, 10f, 12f); line(c, 15f, 19f, 15f, 8f); line(c, 20f, 19f, 20f, 4f) }
            Glyph.LINK -> { rrect(c, 2.5f, 8.5f, 13f, 15.5f, 3.5f); rrect(c, 11f, 8.5f, 21.5f, 15.5f, 3.5f) }
        }
    }
}
