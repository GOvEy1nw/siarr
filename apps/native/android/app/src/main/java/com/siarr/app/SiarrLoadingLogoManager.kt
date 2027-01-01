package com.siarr.app

import android.animation.ValueAnimator
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Shader
import android.view.View
import android.view.animation.LinearInterpolator
import androidx.core.content.ContextCompat
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

class SiarrLoadingLogoManager : SimpleViewManager<SiarrLoadingLogoView>() {
  override fun getName() = "SiarrLoadingLogo"
  override fun createViewInstance(context: ThemedReactContext) = SiarrLoadingLogoView(context)

  @ReactProp(name = "color", customType = "Color")
  fun setColor(view: SiarrLoadingLogoView, color: Int?) {
    view.setLogoColor(color ?: Color.rgb(0xF2, 0xF2, 0xF2))
  }

  @ReactProp(name = "animate", defaultBoolean = true)
  fun setAnimate(view: SiarrLoadingLogoView, animate: Boolean) {
    view.setAnimate(animate)
  }
}

class SiarrLoadingLogoView(context: ThemedReactContext) : View(context) {
  private val logo = ContextCompat.getDrawable(context, R.drawable.siarr_sign_in_banner)
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_IN)
  }
  private var logoColor = Color.rgb(0xF2, 0xF2, 0xF2)
  private var animateShimmer = true
  private var shimmer = -0.5f
  private var animator: ValueAnimator? = null

  fun setLogoColor(color: Int) {
    logoColor = color
    invalidate()
  }

  fun setAnimate(value: Boolean) {
    if (animateShimmer == value) return
    animateShimmer = value
    if (animateShimmer && isAttachedToWindow) startShimmer()
    else {
      animator?.cancel()
      animator = null
    }
    invalidate()
  }

  private fun startShimmer() {
    animator?.cancel()
    animator = ValueAnimator.ofFloat(-0.5f, 1.5f).apply {
      duration = 1600L
      repeatCount = ValueAnimator.INFINITE
      interpolator = LinearInterpolator()
      addUpdateListener {
        shimmer = it.animatedValue as Float
        invalidate()
      }
      start()
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (animateShimmer) startShimmer()
  }

  override fun onDetachedFromWindow() {
    animator?.cancel()
    animator = null
    super.onDetachedFromWindow()
  }

  override fun onDraw(canvas: Canvas) {
    val drawable = logo ?: return
    if (width <= 0 || height <= 0) return
    val w = width.toFloat()
    val h = height.toFloat()
    val intrinsicW = drawable.intrinsicWidth.coerceAtLeast(1).toFloat()
    val intrinsicH = drawable.intrinsicHeight.coerceAtLeast(1).toFloat()
    val scale = minOf(w / intrinsicW, h / intrinsicH)
    val drawW = (intrinsicW * scale).toInt()
    val drawH = (intrinsicH * scale).toInt()
    val left = (width - drawW) / 2
    val top = (height - drawH) / 2

    val layer = canvas.saveLayer(0f, 0f, w, h, null)
    drawable.setBounds(left, top, left + drawW, top + drawH)
    drawable.draw(canvas)

    if (animateShimmer) {
      val dim = Color.argb((Color.alpha(logoColor) * 0.3f).toInt(), Color.red(logoColor), Color.green(logoColor), Color.blue(logoColor))
      paint.shader = LinearGradient(
        w * (shimmer - 0.3f), 0f,
        w * (shimmer + 0.3f), h,
        intArrayOf(dim, logoColor, dim),
        floatArrayOf(0f, 0.5f, 1f),
        Shader.TileMode.CLAMP
      )
      canvas.drawRect(0f, 0f, w, h, paint)
    } else {
      paint.shader = null
      paint.color = logoColor
      canvas.drawRect(0f, 0f, w, h, paint)
    }
    canvas.restoreToCount(layer)
  }
}
