package com.siarr.app

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.net.Uri
import android.util.LruCache
import android.view.View
import com.facebook.common.references.CloseableReference
import com.facebook.datasource.DataSource
import com.facebook.drawee.backends.pipeline.Fresco
import com.facebook.imagepipeline.common.Priority
import com.facebook.imagepipeline.datasource.BaseBitmapDataSubscriber
import com.facebook.imagepipeline.image.CloseableImage
import com.facebook.imagepipeline.request.ImageRequestBuilder
import com.facebook.react.bridge.Arguments
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp
import com.facebook.react.uimanager.events.RCTEventEmitter
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.util.concurrent.ForkJoinPool

class SiarrLogoManager : SimpleViewManager<SiarrLogoView>() {
  override fun getName() = "SiarrLogo"
  override fun createViewInstance(context: ThemedReactContext) = SiarrLogoView(context)

  @ReactProp(name = "uri")
  fun setUri(view: SiarrLogoView, uri: String?) {
    view.setUri(uri)
  }

  @ReactProp(name = "align")
  fun setAlign(view: SiarrLogoView, align: String?) {
    view.setAlign(align ?: "start")
  }

  override fun getExportedCustomDirectEventTypeConstants(): MutableMap<String, Any> =
    mutableMapOf("onLogoError" to mutableMapOf("registrationName" to "onLogoError"))
}

class SiarrLogoView(private val reactContext: ThemedReactContext) : View(reactContext) {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
  private val srcRect = Rect()
  private val dstRect = RectF()
  private var uri: String? = null
  private var align = "start"
  private var request: DataSource<CloseableReference<CloseableImage>>? = null
  private var bitmap: Bitmap? = null
  private var generation = 0

  fun setAlign(value: String) {
    align = value
    invalidate()
  }

  fun setUri(next: String?) {
    if (next == uri) return
    uri = next
    loadUri(next)
  }

  private fun loadUri(target: String?) {
    generation++
    val token = generation
    request?.close()
    request = null
    if (target.isNullOrBlank() || target.toHttpUrlOrNull() == null) {
      replaceBitmap(null)
      if (!target.isNullOrBlank()) emitError()
      return
    }
    trimmedCache.get(target)?.takeUnless { it.isRecycled }?.let { cached ->
      replaceBitmap(cached)
      return
    }
    replaceBitmap(null)
    val imageRequest = ImageRequestBuilder.newBuilderWithSource(Uri.parse(target))
      .setRequestPriority(Priority.HIGH)
      .build()
    val source = Fresco.getImagePipeline().fetchDecodedImage(imageRequest, this)
    request = source
    source.subscribe(object : BaseBitmapDataSubscriber() {
      override fun onNewResultImpl(decoded: Bitmap?) {
        val trimmed = decoded?.let { trimTransparentBounds(it) }
        trimmed?.setHasMipMap(true)
        if (trimmed != null) trimmedCache.put(target, trimmed)
        post {
          if (generation != token) return@post
          if (trimmed == null) emitError()
          else replaceBitmap(trimmed)
        }
      }

      override fun onFailureImpl(dataSource: DataSource<CloseableReference<CloseableImage>>) {
        post { if (generation == token) emitError() }
      }
    }, ForkJoinPool.commonPool())
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    val current = uri
    if (bitmap == null && request == null && !current.isNullOrBlank()) {
      loadUri(current)
    }
  }

  private fun replaceBitmap(next: Bitmap?) {
    // Bitmaps are shared via trimmedCache; let GC collect evicted entries rather than recycling while another view draws.
    bitmap = next
    invalidate()
  }

  private fun emitError() {
    if (id != NO_ID) {
      reactContext.getJSModule(RCTEventEmitter::class.java)
        .receiveEvent(id, "onLogoError", Arguments.createMap())
    }
  }

  override fun onDetachedFromWindow() {
    generation++
    request?.close()
    request = null
    replaceBitmap(null)
    super.onDetachedFromWindow()
  }

  override fun onDraw(canvas: Canvas) {
    val bmp = bitmap ?: return
    if (bmp.isRecycled || width <= 0 || height <= 0) return
    val scale = minOf(width.toFloat() / bmp.width, height.toFloat() / bmp.height)
    val drawW = bmp.width * scale
    val drawH = bmp.height * scale
    val left = when (align) {
      "center" -> (width - drawW) / 2f
      "end" -> width - drawW
      else -> if (layoutDirection == LAYOUT_DIRECTION_RTL) width - drawW else 0f
    }
    val top = (height - drawH) / 2f
    srcRect.set(0, 0, bmp.width, bmp.height)
    dstRect.set(left, top, left + drawW, top + drawH)
    canvas.drawBitmap(bmp, srcRect, dstRect, paint)
  }

  companion object {
    // 16 MB in-memory LRU for trimmed title logos so repeated focus/detail visits skip pixel scanning.
    private val trimmedCache = object : LruCache<String, Bitmap>(16 * 1024 * 1024) {
      override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount.coerceAtLeast(1)
    }

    fun clearCache() {
      trimmedCache.evictAll()
    }

    // Trims transparent PNG/WebP borders from title logos for crisp leading alignment.
    private fun trimTransparentBounds(input: Bitmap): Bitmap? {
      if (input.width <= 0 || input.height <= 0) return null
      if (!input.hasAlpha()) return input.copy(Bitmap.Config.ARGB_8888, false)
      var left = input.width
      var top = input.height
      var right = -1
      var bottom = -1
      val row = IntArray(input.width)
      for (y in 0 until input.height) {
        input.getPixels(row, 0, input.width, 0, y, input.width, 1)
        for (x in row.indices) {
          if (row[x] ushr 24 != 0) {
            if (x < left) left = x
            if (y < top) top = y
            if (x > right) right = x
            bottom = y
          }
        }
      }
      if (right < left) return input.copy(Bitmap.Config.ARGB_8888, false)
      return Bitmap.createBitmap(input, left, top, right - left + 1, bottom - top + 1)
    }
  }
}
