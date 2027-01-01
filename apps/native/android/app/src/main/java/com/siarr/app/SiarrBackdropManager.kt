package com.siarr.app

import android.animation.ValueAnimator
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.net.Uri
import android.view.View
import com.facebook.common.references.CloseableReference
import com.facebook.datasource.DataSource
import com.facebook.drawee.backends.pipeline.Fresco
import com.facebook.imagepipeline.common.Priority
import com.facebook.imagepipeline.datasource.BaseBitmapDataSubscriber
import com.facebook.imagepipeline.image.CloseableImage
import com.facebook.imagepipeline.request.ImageRequestBuilder
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.util.concurrent.ForkJoinPool

class SiarrBackdropManager : SimpleViewManager<SiarrBackdropView>() {
  override fun getName() = "SiarrBackdrop"
  override fun createViewInstance(context: ThemedReactContext) = SiarrBackdropView(context)

  @ReactProp(name = "uri")
  fun setUri(view: SiarrBackdropView, uri: String?) {
    view.setUri(uri)
  }

  @ReactProp(name = "dim", defaultFloat = 0.55f)
  fun setDim(view: SiarrBackdropView, dim: Float) {
    view.setDim(dim)
  }
}

// Mirrors private Siarr Backdrop.kt: draws the top-right backdrop feathered cleanly to
// transparent via DST_IN masks so the SiarrScene ambient glow blends seamlessly underneath.
class SiarrBackdropView(context: ThemedReactContext) : View(context) {
  private val bitmapPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
  private val maskPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_IN)
  }
  private val srcRect = Rect()
  private val dstRect = RectF()
  private var uri: String? = null
  private var dim = 0.55f
  private var request: DataSource<CloseableReference<CloseableImage>>? = null
  private var bitmap: Bitmap? = null
  private var fadeAlpha = 255
  private var shownUri: String? = null
  private var animator: ValueAnimator? = null
  private var generation = 0

  fun setDim(value: Float) {
    dim = value.coerceIn(0f, 1f)
    invalidate()
  }

  fun setUri(next: String?) {
    if (next == uri) return
    uri = next
    shownUri = null
    loadUri(next, animate = true)
  }

  private fun loadUri(target: String?, animate: Boolean) {
    generation++
    val token = generation
    request?.close()
    request = null
    if (target.isNullOrBlank() || target.toHttpUrlOrNull() == null) {
      replaceBitmap(null)
      return
    }
    val imageRequest = ImageRequestBuilder.newBuilderWithSource(Uri.parse(target))
      .setRequestPriority(Priority.MEDIUM)
      .build()
    val source = Fresco.getImagePipeline().fetchDecodedImage(imageRequest, this)
    request = source
    source.subscribe(object : BaseBitmapDataSubscriber() {
      override fun onNewResultImpl(decoded: Bitmap?) {
        val copy = decoded?.takeIf { !it.isRecycled }?.copy(Bitmap.Config.ARGB_8888, false)
        copy?.setHasMipMap(true)
        post {
          if (generation != token) {
            copy?.recycle()
            return@post
          }
          replaceBitmap(copy)
          if (copy != null) {
            shownUri = target
            if (animate) animateFadeIn() else {
              animator?.cancel()
              fadeAlpha = 255
              invalidate()
            }
          }
        }
      }

      override fun onFailureImpl(dataSource: DataSource<CloseableReference<CloseableImage>>) {
        post { if (generation == token) replaceBitmap(null) }
      }
    }, ForkJoinPool.commonPool())
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    val current = uri
    if (bitmap == null && request == null && !current.isNullOrBlank()) {
      loadUri(current, animate = shownUri != current)
    }
  }

  private fun animateFadeIn() {
    animator?.cancel()
    fadeAlpha = 0
    animator = ValueAnimator.ofInt(0, 255).apply {
      duration = 450L
      addUpdateListener {
        fadeAlpha = it.animatedValue as Int
        invalidate()
      }
      start()
    }
  }

  private fun replaceBitmap(next: Bitmap?) {
    val old = bitmap
    bitmap = next
    invalidate()
    if (old != null && old !== next && !old.isRecycled) old.recycle()
  }

  override fun onDetachedFromWindow() {
    generation++
    animator?.cancel()
    animator = null
    request?.close()
    request = null
    replaceBitmap(null)
    super.onDetachedFromWindow()
  }

  override fun onDraw(canvas: Canvas) {
    val bmp = bitmap ?: return
    if (bmp.isRecycled || width <= 0 || height <= 0) return
    val w = width.toFloat()
    val h = height.toFloat()
    val layer = canvas.saveLayer(0f, 0f, w, h, null)

    // Center-crop the backdrop inside the view bounds.
    val scale = maxOf(w / bmp.width, h / bmp.height)
    val drawW = bmp.width * scale
    val drawH = bmp.height * scale
    val left = (w - drawW) / 2f
    val top = (h - drawH) / 2f
    srcRect.set(0, 0, bmp.width, bmp.height)
    dstRect.set(left, top, left + drawW, top + drawH)
    bitmapPaint.alpha = (fadeAlpha * (1f - dim)).toInt().coerceIn(0, 255)
    canvas.drawBitmap(bmp, srcRect, dstRect, bitmapPaint)

    // Feather left edge to transparent so the ambient SceneColours glow shows through cleanly.
    val rtl = layoutDirection == LAYOUT_DIRECTION_RTL
    maskPaint.shader = LinearGradient(
      if (rtl) w else 0f, 0f,
      if (rtl) 0f else w, 0f,
      intArrayOf(Color.TRANSPARENT, Color.BLACK, Color.BLACK),
      floatArrayOf(0f, 0.36f, 1f),
      Shader.TileMode.CLAMP
    )
    canvas.drawRect(0f, 0f, w, h, maskPaint)

    // Feather bottom edge and slight top vignette to transparent.
    maskPaint.shader = LinearGradient(
      0f, 0f, 0f, h,
      intArrayOf(Color.argb(180, 0, 0, 0), Color.BLACK, Color.BLACK, Color.TRANSPARENT),
      floatArrayOf(0f, 0.14f, 0.52f, 1f),
      Shader.TileMode.CLAMP
    )
    canvas.drawRect(0f, 0f, w, h, maskPaint)
    canvas.restoreToCount(layer)
  }
}
