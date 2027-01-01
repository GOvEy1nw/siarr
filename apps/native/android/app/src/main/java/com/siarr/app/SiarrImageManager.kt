package com.siarr.app

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.net.Uri
import android.view.View
import com.facebook.common.references.CloseableReference
import com.facebook.datasource.BaseDataSubscriber
import com.facebook.datasource.DataSource
import com.facebook.drawee.backends.pipeline.Fresco
import com.facebook.imagepipeline.common.Priority
import com.facebook.imagepipeline.common.ResizeOptions
import com.facebook.imagepipeline.image.CloseableBitmap
import com.facebook.imagepipeline.image.CloseableImage
import com.facebook.imagepipeline.request.ImageRequestBuilder
import com.facebook.react.bridge.Arguments
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp
import com.facebook.react.uimanager.events.RCTEventEmitter
import java.util.concurrent.ForkJoinPool

class SiarrImageManager : SimpleViewManager<SiarrImageView>() {
  override fun getName() = "SiarrImage"
  override fun createViewInstance(context: ThemedReactContext) = SiarrImageView(context)

  @ReactProp(name = "uri")
  fun setUri(view: SiarrImageView, uri: String?) {
    view.setUri(uri)
  }

  @ReactProp(name = "resizeMode")
  fun setResizeMode(view: SiarrImageView, mode: String?) {
    view.setResizeMode(mode ?: "cover")
  }

  override fun getExportedCustomDirectEventTypeConstants(): MutableMap<String, Any> =
    mutableMapOf("onImageError" to mutableMapOf("registrationName" to "onImageError"))
}

// Draws Fresco-cached artwork directly via Canvas.drawBitmap() with FILTER_BITMAP_FLAG
// and Bitmap.hasMipMap = true so Android HWUI/Skia uses GPU trilinear mipmap filtering
// (ReactImageView forces Fresco RoundedBitmapDrawable -> BitmapShader which ignores mipmaps).
class SiarrImageView(private val reactContext: ThemedReactContext) : View(reactContext) {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
  private val srcRect = Rect()
  private val dstRect = RectF()
  private var uri: String? = null
  private var resizeMode = "cover"
  private var request: DataSource<CloseableReference<CloseableImage>>? = null
  private var imageRef: CloseableReference<CloseableImage>? = null
  private var generation = 0
  private var pendingLoad = false

  fun setResizeMode(mode: String) {
    if (mode == resizeMode) return
    resizeMode = mode
    invalidate()
  }

  fun setUri(next: String?) {
    if (next == uri) return
    uri = next
    if (next.isNullOrBlank()) {
      pendingLoad = false
      loadUri(null)
    } else if (width > 0 && height > 0) {
      pendingLoad = false
      loadUri(next)
    } else {
      // Wait 1 layout pass so Fresco receives exact ResizeOptions(width, height) instead of decoding full 600px/1080p bitmaps.
      generation++
      request?.close()
      request = null
      replaceImage(null)
      pendingLoad = true
    }
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    if (pendingLoad && w > 0 && h > 0 && !uri.isNullOrBlank()) {
      pendingLoad = false
      loadUri(uri)
    }
  }

  private fun loadUri(target: String?) {
    generation++
    val token = generation
    request?.close()
    request = null
    if (target.isNullOrBlank()) {
      replaceImage(null)
      return
    }
    val parsed = try {
      Uri.parse(target)
    } catch (_: Throwable) {
      replaceImage(null)
      emitError()
      return
    }
    val builder = ImageRequestBuilder.newBuilderWithSource(parsed)
      .setRequestPriority(Priority.MEDIUM)
    if (width > 0 && height > 0) {
      builder.setResizeOptions(ResizeOptions(maxOf(64, width), maxOf(64, height)))
    }
    val imageRequest = builder.build()
    val pipeline = Fresco.getImagePipeline()

    // Synchronous memory-cache fast path avoids any 1-frame flash during TV scrolling.
    val cachedSource = pipeline.fetchImageFromBitmapCache(imageRequest, this)
    val cachedRef = if (cachedSource.isFinished) cachedSource.result else null
    cachedSource.close()
    val cachedBmp = (cachedRef?.get() as? CloseableBitmap)?.underlyingBitmap
    if (cachedBmp != null && !cachedBmp.isRecycled) {
      if (cachedBmp.config != Bitmap.Config.HARDWARE) cachedBmp.setHasMipMap(true)
      replaceImage(cachedRef)
      return
    }
    CloseableReference.closeSafely(cachedRef)
    replaceImage(null)

    val source = pipeline.fetchDecodedImage(imageRequest, this)
    request = source
    source.subscribe(object : BaseDataSubscriber<CloseableReference<CloseableImage>>() {
      override fun onNewResultImpl(dataSource: DataSource<CloseableReference<CloseableImage>>) {
        if (!dataSource.isFinished) return
        val result = dataSource.result
        val cloned = CloseableReference.cloneOrNull(result)
        CloseableReference.closeSafely(result)
        val bmp = (cloned?.get() as? CloseableBitmap)?.underlyingBitmap
        if (bmp != null && !bmp.isRecycled && bmp.config != Bitmap.Config.HARDWARE) {
          bmp.setHasMipMap(true)
        }
        post {
          if (generation != token) {
            CloseableReference.closeSafely(cloned)
            return@post
          }
          if (request === dataSource) request = null
          if (bmp == null || bmp.isRecycled) {
            CloseableReference.closeSafely(cloned)
            replaceImage(null)
            emitError()
          } else {
            replaceImage(cloned)
          }
        }
      }

      override fun onFailureImpl(dataSource: DataSource<CloseableReference<CloseableImage>>) {
        post {
          if (generation != token) return@post
          if (request === dataSource) request = null
          replaceImage(null)
          emitError()
        }
      }
    }, ForkJoinPool.commonPool())
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    val current = uri
    if (imageRef == null && request == null && !current.isNullOrBlank()) {
      if (width > 0 && height > 0) {
        pendingLoad = false
        loadUri(current)
      } else {
        pendingLoad = true
      }
    }
  }

  override fun onDetachedFromWindow() {
    generation++
    request?.close()
    request = null
    replaceImage(null)
    super.onDetachedFromWindow()
  }

  private fun replaceImage(next: CloseableReference<CloseableImage>?) {
    val old = imageRef
    imageRef = next
    invalidate()
    if (old !== next) CloseableReference.closeSafely(old)
  }

  private fun emitError() {
    if (id != NO_ID) {
      reactContext.getJSModule(RCTEventEmitter::class.java)
        .receiveEvent(id, "onImageError", Arguments.createMap())
    }
  }

  override fun onDraw(canvas: Canvas) {
    val bmp = (imageRef?.get() as? CloseableBitmap)?.underlyingBitmap ?: return
    if (bmp.isRecycled || width <= 0 || height <= 0 || bmp.width <= 0 || bmp.height <= 0) return
    val w = width.toFloat()
    val h = height.toFloat()
    val scale = if (resizeMode == "contain") {
      minOf(w / bmp.width, h / bmp.height)
    } else {
      maxOf(w / bmp.width, h / bmp.height)
    }
    val drawW = bmp.width * scale
    val drawH = bmp.height * scale
    val left = (w - drawW) / 2f
    val top = (h - drawH) / 2f
    srcRect.set(0, 0, bmp.width, bmp.height)
    dstRect.set(left, top, left + drawW, top + drawH)
    val save = canvas.save()
    canvas.clipRect(0f, 0f, w, h)
    canvas.drawBitmap(bmp, srcRect, dstRect, paint)
    canvas.restoreToCount(save)
  }
}
