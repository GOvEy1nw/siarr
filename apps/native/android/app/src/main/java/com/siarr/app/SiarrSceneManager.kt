package com.siarr.app

import android.animation.ValueAnimator
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.Rect
import android.graphics.Shader
import android.view.View
import android.view.animation.PathInterpolator
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

class SiarrSceneManager : SimpleViewManager<SiarrScene>() {
  override fun getName() = "SiarrScene"
  override fun createViewInstance(context: ThemedReactContext) = SiarrScene(context)

  @ReactProp(name = "palette")
  fun setPalette(view: SiarrScene, value: ReadableArray?) {
    view.transition(IntArray(3) { if (value?.size() == 3) value.getInt(it) else 0 })
  }

  @ReactProp(name = "animate", defaultBoolean = true)
  fun setAnimate(view: SiarrScene, value: Boolean) {
    view.setAnimate(value)
  }
}

class SiarrScene(context: ThemedReactContext) : View(context) {
  private val glowPaint = Paint(Paint.DITHER_FLAG)
  private val blitPaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.DITHER_FLAG)
  private val glowBitmap = Bitmap.createBitmap(GLOW_WIDTH, GLOW_HEIGHT, Bitmap.Config.ARGB_8888)
  private val glowCanvas = Canvas(glowBitmap)
  private val bounds = Rect()
  private var target: IntArray? = null
  private val displayed = IntArray(3)
  private var renderedDirection = -1
  private var glowDirty = true
  private var animateEnabled = true
  private var motion: ValueAnimator? = null

  fun setAnimate(enabled: Boolean) {
    animateEnabled = enabled
    if (!enabled) {
      motion?.cancel()
      target?.copyInto(displayed)
      glowDirty = true
      invalidate()
    }
  }

  fun transition(next: IntArray) {
    if (next.contentEquals(target)) return
    motion?.cancel()
    val first = target == null
    target = next
    if (first || !animateEnabled || !isAttachedToWindow) {
      next.copyInto(displayed)
      glowDirty = true
      invalidate()
      return
    }
    // Retarget the colours actually on screen, even when a previous fade is interrupted.
    val from = displayed.copyOf()
    motion = ValueAnimator.ofFloat(0f, 1f).apply {
      duration = 600
      interpolator = PathInterpolator(.4f, 0f, .2f, 1f)
      addUpdateListener {
        val fraction = it.animatedFraction
        for (i in displayed.indices) {
          displayed[i] = androidx.core.graphics.ColorUtils.blendARGB(from[i], next[i], fraction)
        }
        glowDirty = true
        invalidate()
      }
      start()
    }
  }

  override fun onDetachedFromWindow() {
    motion?.cancel()
    target?.copyInto(displayed)
    glowDirty = true
    super.onDetachedFromWindow()
  }

  private fun renderGlow() {
    val w = GLOW_WIDTH.toFloat()
    val h = GLOW_HEIGHT.toFloat()
    val start = if (layoutDirection == LAYOUT_DIRECTION_RTL) w else 0f
    val end = w - start
    glowCanvas.drawColor(Color.BLACK)
    fun glow(x: Float, y: Float, rgb: Int, alpha: Int) {
      glowPaint.shader = RadialGradient(x, y, w * .8f, rgb or (alpha shl 24), rgb, Shader.TileMode.CLAMP)
      glowCanvas.drawRect(0f, 0f, w, h, glowPaint)
    }
    glow(start, 0f, displayed[0], 102)
    glow(end, h, displayed[1], 102)
    glow(start, h, 0, 255)
    glow(end, 0f, displayed[2], 89)
    renderedDirection = layoutDirection
    glowDirty = false
  }

  override fun onDraw(canvas: Canvas) {
    if (width == 0 || height == 0) return
    if (glowDirty || renderedDirection != layoutDirection) renderGlow()
    bounds.set(0, 0, width, height)
    canvas.drawBitmap(glowBitmap, null, bounds, blitPaint)
  }

  companion object {
    // Low-frequency radial glows upscale smoothly via GPU bilinear filtering + Paint.DITHER_FLAG without Mach blocks.
    private const val GLOW_WIDTH = 256
    private const val GLOW_HEIGHT = 144
  }
}
