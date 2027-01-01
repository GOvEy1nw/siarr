package com.siarr.app

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.view.View
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

class SiarrPillIconManager : SimpleViewManager<SiarrPillIconView>() {
  override fun getName() = "SiarrPillIcon"

  override fun createViewInstance(context: ThemedReactContext) = SiarrPillIconView(context)

  @ReactProp(name = "iconKey")
  fun setIconKey(view: SiarrPillIconView, iconKey: String?) {
    view.setIconKey(iconKey ?: "tv")
  }

  @ReactProp(name = "tintColor")
  fun setTintColor(view: SiarrPillIconView, tintColor: String?) {
    val parsed = try {
      if (tintColor.isNullOrBlank()) Color.WHITE else Color.parseColor(tintColor)
    } catch (_: Exception) {
      Color.WHITE
    }
    view.setTint(parsed)
  }
}

class SiarrPillIconView(context: Context) : View(context) {
  private var key = "tv"
  private var tint = Color.WHITE
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
  private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
  private val clipPath = Path()
  private val path = Path()
  private val rect = RectF()

  fun setIconKey(next: String) {
    val normalized = next.lowercase()
    if (key == normalized) return
    key = normalized
    invalidate()
  }

  fun setTint(next: Int) {
    if (tint == next) return
    tint = next
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val w = width.toFloat()
    val h = height.toFloat()
    if (w <= 0f || h <= 0f) return
    val r = min(w, h) / 2f
    val cx = w / 2f
    val cy = h / 2f

    fun withCircleClip(block: () -> Unit) {
      canvas.save()
      clipPath.reset()
      clipPath.addCircle(cx, cy, r, Path.Direction.CW)
      canvas.clipPath(clipPath)
      block()
      canvas.restore()
    }

    when (key) {
      "flag_uk" -> withCircleClip {
        fill.color = 0xFF012169.toInt()
        canvas.drawRect(0f, 0f, w, h, fill)
        stroke.color = Color.WHITE
        stroke.strokeCap = Paint.Cap.BUTT
        stroke.strokeWidth = w * 0.22f
        canvas.drawLine(0f, 0f, w, h, stroke)
        canvas.drawLine(w, 0f, 0f, h, stroke)
        stroke.color = 0xFFC8102E.toInt()
        stroke.strokeWidth = w * 0.09f
        canvas.drawLine(0f, 0f, w, h, stroke)
        canvas.drawLine(w, 0f, 0f, h, stroke)
        fill.color = Color.WHITE
        canvas.drawRect(w * 0.37f, 0f, w * 0.63f, h, fill)
        canvas.drawRect(0f, h * 0.37f, w, h * 0.63f, fill)
        fill.color = 0xFFC8102E.toInt()
        canvas.drawRect(w * 0.42f, 0f, w * 0.58f, h, fill)
        canvas.drawRect(0f, h * 0.42f, w, h * 0.58f, fill)
      }
      "flag_pt" -> withCircleClip {
        fill.color = 0xFF006600.toInt()
        canvas.drawRect(0f, 0f, w * 0.42f, h, fill)
        fill.color = 0xFFFF0000.toInt()
        canvas.drawRect(w * 0.42f, 0f, w, h, fill)
        fill.color = 0xFFFFCC00.toInt()
        canvas.drawCircle(w * 0.42f, cy, w * 0.19f, fill)
        fill.color = 0xFFC8102E.toInt()
        canvas.drawCircle(w * 0.42f, cy, w * 0.10f, fill)
      }
      "flag_us" -> withCircleClip {
        fill.color = Color.WHITE
        canvas.drawRect(0f, 0f, w, h, fill)
        fill.color = 0xFFB22234.toInt()
        val stripeH = h / 9f
        var i = 0
        while (i < 9) {
          canvas.drawRect(0f, i * stripeH, w, (i + 1) * stripeH, fill)
          i += 2
        }
        fill.color = 0xFF3C3B6E.toInt()
        canvas.drawRect(0f, 0f, w * 0.52f, h * 0.55f, fill)
        fill.color = Color.WHITE
        val starR = w * 0.032f
        for (row in 0..2) {
          for (col in 0..2) {
            canvas.drawCircle(w * (0.14f + col * 0.14f), h * (0.15f + row * 0.14f), starR, fill)
          }
        }
      }
      "flag_ca" -> drawVerticalTricolor(canvas, w, h, 0xFFD80621.toInt(), Color.WHITE, 0xFFD80621.toInt(), ::withCircleClip)
      "flag_ie" -> drawVerticalTricolor(canvas, w, h, 0xFF169B62.toInt(), Color.WHITE, 0xFFFF883E.toInt(), ::withCircleClip)
      "flag_fr" -> drawVerticalTricolor(canvas, w, h, 0xFF0055A4.toInt(), Color.WHITE, 0xFFEF4135.toInt(), ::withCircleClip)
      "flag_it" -> drawVerticalTricolor(canvas, w, h, 0xFF009246.toInt(), Color.WHITE, 0xFFCE2B37.toInt(), ::withCircleClip)
      "flag_es" -> drawHorizontalTricolor(canvas, w, h, 0xFFAA151B.toInt(), 0xFFF1BF00.toInt(), 0xFFAA151B.toInt(), ::withCircleClip)
      "flag_de" -> drawHorizontalTricolor(canvas, w, h, 0xFF111111.toInt(), 0xFFDD0000.toInt(), 0xFFFFCE00.toInt(), ::withCircleClip)
      "flag_br" -> withCircleClip {
        fill.color = 0xFF009C3B.toInt()
        canvas.drawRect(0f, 0f, w, h, fill)
        fill.color = 0xFFFFDF00.toInt()
        canvas.drawCircle(cx, cy, w * 0.34f, fill)
        fill.color = 0xFF002776.toInt()
        canvas.drawCircle(cx, cy, w * 0.21f, fill)
      }
      "sport" -> withCircleClip {
        fill.color = 0xFFF3F4F6.toInt()
        canvas.drawCircle(cx, cy, r, fill)
        val dark = 0xFF1F2937.toInt()
        val pentR = r * 0.40f
        path.reset()
        stroke.color = dark
        stroke.strokeWidth = r * 0.12f
        fill.color = dark
        for (i in 0 until 5) {
          val angle = (-90.0 + i * 72.0) * PI / 180.0
          val px = cx + (pentR * cos(angle)).toFloat()
          val py = cy + (pentR * sin(angle)).toFloat()
          if (i == 0) path.moveTo(px, py) else path.lineTo(px, py)
          val ox = cx + (r * cos(angle)).toFloat()
          val oy = cy + (r * sin(angle)).toFloat()
          canvas.drawLine(px, py, ox, oy, stroke)
          canvas.drawCircle(ox, oy, r * 0.22f, fill)
        }
        path.close()
        canvas.drawPath(path, fill)
      }
      "kids" -> {
        fill.color = tint
        val gap = w * 0.14f
        val cell = (w - gap) / 2f
        val cr = cell * 0.28f
        rect.set(0f, 0f, cell, cell); canvas.drawRoundRect(rect, cr, cr, fill)
        rect.set(cell + gap, 0f, w, cell); canvas.drawRoundRect(rect, cr, cr, fill)
        rect.set(0f, cell + gap, cell, h); canvas.drawRoundRect(rect, cr, cr, fill)
        rect.set(cell + gap, cell + gap, w, h); canvas.drawRoundRect(rect, cr, cr, fill)
      }
      "movies" -> {
        stroke.color = tint
        val sw = w * 0.11f
        stroke.strokeWidth = sw
        rect.set(sw, h * 0.18f, w - sw, h * 0.82f)
        canvas.drawRoundRect(rect, w * 0.14f, w * 0.14f, stroke)
        canvas.drawLine(sw, h * 0.38f, w - sw, h * 0.38f, stroke)
      }
      "news" -> {
        stroke.color = tint
        val sw = w * 0.11f
        stroke.strokeWidth = sw
        rect.set(sw, h * 0.14f, w - sw, h * 0.86f)
        canvas.drawRoundRect(rect, w * 0.12f, w * 0.12f, stroke)
        canvas.drawLine(w * 0.28f, h * 0.40f, w * 0.72f, h * 0.40f, stroke)
        canvas.drawLine(w * 0.28f, h * 0.62f, w * 0.60f, h * 0.62f, stroke)
      }
      "globe" -> {
        stroke.color = tint
        val sw = w * 0.10f
        stroke.strokeWidth = sw
        val gr = r * 0.88f
        canvas.drawCircle(cx, cy, gr, stroke)
        canvas.drawLine(cx - gr, cy, cx + gr, cy, stroke)
        rect.set(cx - gr * 0.48f, cy - gr, cx + gr * 0.48f, cy + gr)
        canvas.drawOval(rect, stroke)
      }
      "favorites" -> {
        fill.color = tint
        path.reset()
        path.moveTo(cx, h * 0.84f)
        path.cubicTo(w * 0.12f, h * 0.56f, w * 0.08f, h * 0.20f, w * 0.30f, h * 0.18f)
        path.cubicTo(w * 0.42f, h * 0.17f, cx, h * 0.29f, cx, h * 0.33f)
        path.cubicTo(cx, h * 0.29f, w * 0.58f, h * 0.17f, w * 0.70f, h * 0.18f)
        path.cubicTo(w * 0.92f, h * 0.20f, w * 0.88f, h * 0.56f, cx, h * 0.84f)
        path.close()
        canvas.drawPath(path, fill)
      }
      "star" -> {
        fill.color = tint
        path.reset()
        val outer = r * 0.92f
        val inner = r * 0.42f
        for (i in 0 until 10) {
          val rad = if (i % 2 == 0) outer else inner
          val angle = (-90.0 + i * 36.0) * PI / 180.0
          val px = cx + (rad * cos(angle)).toFloat()
          val py = cy + (rad * sin(angle)).toFloat()
          if (i == 0) path.moveTo(px, py) else path.lineTo(px, py)
        }
        path.close()
        canvas.drawPath(path, fill)
      }
      else -> {
        stroke.color = tint
        val sw = w * 0.11f
        stroke.strokeWidth = sw
        stroke.strokeCap = Paint.Cap.ROUND
        rect.set(sw, h * 0.16f, w - sw, h * 0.72f)
        canvas.drawRoundRect(rect, w * 0.12f, w * 0.12f, stroke)
        canvas.drawLine(w * 0.30f, h * 0.86f, w * 0.70f, h * 0.86f, stroke)
      }
    }
  }

  private inline fun drawVerticalTricolor(
    canvas: Canvas,
    w: Float,
    h: Float,
    left: Int,
    middle: Int,
    right: Int,
    withCircleClip: (() -> Unit) -> Unit,
  ) = withCircleClip {
    val third = w / 3f
    fill.color = left; canvas.drawRect(0f, 0f, third, h, fill)
    fill.color = middle; canvas.drawRect(third, 0f, third * 2f, h, fill)
    fill.color = right; canvas.drawRect(third * 2f, 0f, w, h, fill)
  }

  private inline fun drawHorizontalTricolor(
    canvas: Canvas,
    w: Float,
    h: Float,
    top: Int,
    middle: Int,
    bottom: Int,
    withCircleClip: (() -> Unit) -> Unit,
  ) = withCircleClip {
    val third = h / 3f
    fill.color = top; canvas.drawRect(0f, 0f, w, third, fill)
    fill.color = middle; canvas.drawRect(0f, third, w, third * 2f, fill)
    fill.color = bottom; canvas.drawRect(0f, third * 2f, w, h, fill)
  }
}
