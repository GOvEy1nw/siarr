package com.siarr.app

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.media3.common.Player
import androidx.media3.ui.PlayerView
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.UiThreadUtil
import io.github.peerless2012.ass.AssFrame
import java.util.concurrent.Future
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.atomic.AtomicBoolean

/** Transparent child of the actual video frame: fit/zoom/crop use the same bounds and clipping. */
internal class SiarrAssOverlay(
  context: Context,
  private val host: View,
  val video: PlayerView,
  private val player: Player,
  private val surface: View,
  private val container: FrameLayout,
  script: String,
  private var delayMs: Long,
  private val worker: ThreadPoolExecutor,
  promise: Promise,
  private val onClosed: (SiarrAssOverlay) -> Unit,
) : View(context), Runnable {
  private val closed = AtomicBoolean(false)
  private val item = player.currentMediaItem
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
  private var pending: Promise? = promise
  @Volatile private var script: String? = script
  private var initJob: Future<*>? = null
  private var engine: SiarrAssEngine? = null // Worker only, including disposal.
  private var ready = false
  private var foreground = true
  private var inFlight = false
  private var dirty = true
  private var generation = 0L
  private var lastTime = Long.MIN_VALUE
  private var frame: AssFrame? = null
  private var frameWidth = 0
  private var frameHeight = 0
  private var captionVisibility: Int? = null
  private val timeout = Runnable { close() }
  private val hostListener = object : OnAttachStateChangeListener {
    override fun onViewAttachedToWindow(view: View) = Unit
    override fun onViewDetachedFromWindow(view: View) = close()
  }
  private val playerListener = object : Player.Listener {
    override fun onEvents(player: Player, events: Player.Events) {
      if (!current()) { close(); return }
      if (events.contains(Player.EVENT_POSITION_DISCONTINUITY) || events.contains(Player.EVENT_PLAYBACK_STATE_CHANGED)) {
        generation++
        frame = null
        invalidate()
      }
      dirty = true
      schedule()
    }
  }

  init {
    isFocusable = false
    isClickable = false
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    setWillNotDraw(false)
  }

  fun start() {
    host.addOnAttachStateChangeListener(hostListener)
    player.addListener(playerListener)
    container.addView(this, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    postDelayed(timeout, 5000)
    initJob = worker.submit {
      if (closed.get()) return@submit
      try {
        val text = script ?: return@submit
        engine = SiarrAssEngine.open(text)
        script = null
        UiThreadUtil.runOnUiThread {
          if (!current()) close() else { ready = true; schedule() }
        }
      } catch (_: RuntimeException) {
        UiThreadUtil.runOnUiThread { close() }
      } catch (_: LinkageError) {
        UiThreadUtil.runOnUiThread { close() }
      } catch (_: OutOfMemoryError) {
        UiThreadUtil.runOnUiThread { close() }
      }
    }
  }

  private fun current(): Boolean = !closed.get() && host.isAttachedToWindow && video.isAttachedToWindow &&
    video.player === player && video.videoSurfaceView === surface && surface.parent === container && player.currentMediaItem == item

  fun changeDelay(value: Long): Boolean {
    if (!current() || !ready || pending != null) return false
    delayMs = value
    generation++
    dirty = true
    frame = null
    invalidate()
    schedule()
    return true
  }

  fun setForeground(value: Boolean) {
    foreground = value
    if (value) { dirty = true; schedule() } else removeCallbacks(this)
  }

  private fun schedule() {
    removeCallbacks(this)
    if (!closed.get() && ready && foreground) postOnAnimation(this)
  }

  override fun run() {
    if (!current()) { close(); return }
    if (!ready || !foreground || !isShown) return
    val time = assTime(player.currentPosition, delayMs)
    if (!inFlight && width > 0 && height > 0 && (dirty || time != lastTime)) {
      val w = width
      val h = height
      val videoSize = player.videoSize
      val request = generation
      dirty = false
      lastTime = time
      inFlight = true
      worker.execute {
        if (closed.get()) return@execute
        try {
          val output = engine?.frame(time, w, h, videoSize.width, videoSize.height)
          UiThreadUtil.runOnUiThread {
            inFlight = false
            if (!current()) { close(); return@runOnUiThread }
            if (request != generation) { dirty = true; schedule(); return@runOnUiThread }
            if (output == null) { close(); return@runOnUiThread }
            if (output.changed != 0 || frame == null || frameWidth != w || frameHeight != h) {
              frame = output
              frameWidth = w
              frameHeight = h
              invalidate()
            }
            if (pending != null) {
              captionVisibility = video.subtitleView?.visibility
              video.subtitleView?.visibility = INVISIBLE
              removeCallbacks(timeout)
              runCatching { pending?.resolve(true) }
              pending = null
            }
          }
        } catch (_: RuntimeException) {
          UiThreadUtil.runOnUiThread { close() }
        } catch (_: LinkageError) {
          UiThreadUtil.runOnUiThread { close() }
        } catch (_: OutOfMemoryError) {
          UiThreadUtil.runOnUiThread { close() }
        }
      }
    }
    // No JS progress timer or extrapolated wall clock. At most one native frame is in flight.
    if (player.isPlaying) postOnAnimation(this) else postDelayed(this, 250)
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    generation++
    dirty = true
    frame = null
    schedule()
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    if (visibility == VISIBLE) schedule() else removeCallbacks(this)
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    close()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val images = frame?.images ?: return
    if (frameWidth <= 0 || frameHeight <= 0) return
    val save = canvas.save()
    canvas.scale(width.toFloat() / frameWidth, height.toFloat() / frameHeight)
    for (image in images) {
      val bitmap = image.bitmap ?: continue
      if (bitmap.isRecycled) continue
      paint.color = assColour(image.color)
      canvas.drawBitmap(bitmap, image.x.toFloat(), image.y.toFloat(), paint)
    }
    canvas.restoreToCount(save)
  }

  fun close() {
    if (!closed.compareAndSet(false, true)) return
    script = null
    removeCallbacks(this)
    removeCallbacks(timeout)
    host.removeOnAttachStateChangeListener(hostListener)
    runCatching { player.removeListener(playerListener) }
    captionVisibility?.let { if (video.subtitleView?.visibility == INVISIBLE) video.subtitleView?.visibility = it }
    frame = null // Bitmap ownership stays with libass/GC; never recycle a bitmap used by a display list.
    runCatching { pending?.resolve(false) }
    pending = null
    onClosed(this)
    (parent as? android.view.ViewGroup)?.removeView(this)
    initJob?.cancel(false)
    worker.purge()
    worker.execute { engine?.close(); engine = null }
  }
}
