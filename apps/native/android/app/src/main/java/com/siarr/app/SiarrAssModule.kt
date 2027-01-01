package com.siarr.app

import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.media3.ui.PlayerView
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.uimanager.UIManagerHelper
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** One session per tagged video, never a process-wide or last-created player. */
class SiarrAssModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context), LifecycleEventListener {
  private val sessions = mutableMapOf<Int, SiarrAssOverlay>()
  private val worker = ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS, LinkedBlockingQueue())
  @Volatile private var destroyed = false
  private var foreground = true

  init { context.addLifecycleEventListener(this) }
  override fun getName() = "SiarrAss"

  @ReactMethod
  fun attach(tag: Double, script: String, delayMs: Double, promise: Promise) {
    val id = viewTag(tag)
    if (id == null || !delayMs.isFinite() || script.length > SiarrAssEngine.MAX_SCRIPT_BYTES || script.isBlank()) {
      promise.resolve(false)
      return
    }
    UiThreadUtil.runOnUiThread {
      if (destroyed) { promise.resolve(false); return@runOnUiThread }
      sessions.remove(id)?.close()
      val manager = runCatching { UIManagerHelper.getUIManagerForReactTag(context, id) }.getOrNull()
      val host = runCatching { manager?.resolveView(id) }.getOrNull()
      val views = mutableListOf<PlayerView>()
      if (host != null) collectPlayers(host, views)
      val video = views.singleOrNull()
      val player = video?.player
      val surface = video?.videoSurfaceView
      val parent = surface?.parent as? FrameLayout
      if (host == null || !host.isAttachedToWindow || video == null || player == null ||
          player.currentMediaItem == null || surface == null || parent == null) {
        promise.resolve(false)
        return@runOnUiThread
      }
      // An ancestor tag and a Video tag can resolve to the same player. Replace, never double-render.
      sessions.values.filter { it.video === video }.toList().forEach { it.close() }
      val overlay = SiarrAssOverlay(context, host, video, player, surface, parent, script,
        delayMs.toLong(), worker, promise) { closed ->
          if (sessions[id] === closed) sessions.remove(id)
        }
      sessions[id] = overlay
      overlay.setForeground(foreground)
      try { overlay.start() } catch (_: RuntimeException) { overlay.close() }
    }
  }

  @ReactMethod
  fun delay(tag: Double, delayMs: Double, promise: Promise) {
    val id = viewTag(tag)
    if (id == null || !delayMs.isFinite()) { promise.resolve(false); return }
    UiThreadUtil.runOnUiThread {
      promise.resolve(!destroyed && sessions[id]?.changeDelay(delayMs.toLong()) == true)
    }
  }

  @ReactMethod
  fun detach(tag: Double) {
    val id = viewTag(tag) ?: return
    UiThreadUtil.runOnUiThread { sessions.remove(id)?.close() }
  }

  override fun onHostResume(): Unit {
    UiThreadUtil.runOnUiThread {
      foreground = true
      sessions.values.toList().forEach { it.setForeground(true) }
    }
  }
  override fun onHostPause(): Unit {
    UiThreadUtil.runOnUiThread {
      foreground = false
      sessions.values.toList().forEach { it.setForeground(false) }
    }
  }
  override fun onHostDestroy(): Unit {
    UiThreadUtil.runOnUiThread {
      sessions.values.toList().forEach { it.close() }
    }
  }
  override fun invalidate() {
    destroyed = true
    context.removeLifecycleEventListener(this)
    UiThreadUtil.runOnUiThread {
      sessions.values.toList().forEach { it.close() }
      worker.shutdown() // Drain native releases; never interrupt JNI or discard teardown work.
    }
    super.invalidate()
  }

  private fun collectPlayers(view: View, result: MutableList<PlayerView>) {
    if (view is PlayerView) { result.add(view); return }
    if (view is ViewGroup) for (i in 0 until view.childCount) collectPlayers(view.getChildAt(i), result)
  }
  private fun viewTag(value: Double): Int? = value.toInt().takeIf { value.isFinite() && it > 0 && it.toDouble() == value }
}
