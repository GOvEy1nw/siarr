package com.siarr.app

import android.app.UiModeManager
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.lang.ref.WeakReference
import kotlin.math.roundToInt

internal fun pxToDp(px: Int, density: Float): Double {
  if (px <= 0 || !density.isFinite() || density <= 0f) return 0.0
  return ((px / density) * 10.0).roundToInt() / 10.0
}

/**
 * Android PictureInPictureParams rejects aspect ratios outside [1/2.39, 2.39].
 * Clamp to a safe integer ratio within [100/239, 239/100] and default to 16:9.
 */
internal fun clampPiPAspectRatio(width: Double, height: Double): Pair<Int, Int> {
  if (!width.isFinite() || !height.isFinite() || width <= 0.0 || height <= 0.0) {
    return 16 to 9
  }
  val ratio = width / height
  val minRatio = 100.0 / 239.0
  val maxRatio = 239.0 / 100.0
  val clamped = ratio.coerceIn(minRatio, maxRatio)
  return (clamped * 1000.0).roundToInt().coerceAtLeast(1) to 1000
}

class SiarrInsetsModule(private val context: ReactApplicationContext) :
  ReactContextBaseJavaModule(context), LifecycleEventListener {

  private var attachedActivity = WeakReference<MainActivity>(null)

  init {
    context.addLifecycleEventListener(this)
    context.runOnUiQueueThread { attachActivity() }
  }

  override fun getName(): String = "SiarrInsets"

  private fun isTelevision(): Boolean =
    (context.getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager)?.currentModeType ==
      Configuration.UI_MODE_TYPE_TELEVISION

  override fun getConstants(): MutableMap<String, Any> {
    val activity = context.currentActivity as? MainActivity
    val insets = activity?.currentInsets ?: SafeAreaInsets(0.0, 0.0, 0.0, 0.0)
    val tv = isTelevision()
    val tablet = !tv && context.resources.configuration.smallestScreenWidthDp >= 600
    val pipSupported = !tv &&
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
      context.packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)
    return mutableMapOf(
      "top" to insets.top,
      "bottom" to insets.bottom,
      "left" to insets.left,
      "right" to insets.right,
      "isTablet" to tablet,
      "pipSupported" to pipSupported,
    )
  }

  private fun attachActivity() {
    val activity = context.currentActivity as? MainActivity ?: return
    if (attachedActivity.get() === activity) return
    detachActivity()
    attachedActivity = WeakReference(activity)
    activity.onInsetsChanged = { insets ->
      emit("SiarrSafeAreaInsets", insets.toMap())
    }
    activity.onPiPChanged = { inPiP, dismissed ->
      emit("SiarrPiPChanged", Arguments.createMap().apply {
        putBoolean("inPiP", inPiP)
        putBoolean("dismissed", dismissed)
      })
    }
  }

  private fun detachActivity() {
    attachedActivity.get()?.let { activity ->
      activity.onInsetsChanged = null
      activity.onPiPChanged = null
    }
    attachedActivity.clear()
  }

  private fun emit(event: String, payload: WritableMap) {
    if (!context.hasActiveReactInstance()) return
    runCatching {
      context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(event, payload)
    }
  }

  private fun SafeAreaInsets.toMap(): WritableMap = Arguments.createMap().apply {
    putDouble("top", top)
    putDouble("bottom", bottom)
    putDouble("left", left)
    putDouble("right", right)
  }

  @ReactMethod
  fun getInsets(promise: Promise) {
    context.runOnUiQueueThread {
      attachActivity()
      val insets = (context.currentActivity as? MainActivity)?.currentInsets
        ?: SafeAreaInsets(0.0, 0.0, 0.0, 0.0)
      promise.resolve(insets.toMap())
    }
  }

  @ReactMethod
  fun setImmersive(enabled: Boolean) {
    context.runOnUiQueueThread {
      attachActivity()
      (context.currentActivity as? MainActivity)?.setImmersivePlayback(enabled)
    }
  }

  @ReactMethod
  fun setAutoPiP(enabled: Boolean, width: Double, height: Double) {
    context.runOnUiQueueThread {
      attachActivity()
      (context.currentActivity as? MainActivity)?.setAutoPiP(enabled, width, height)
    }
  }

  @ReactMethod
  fun enterPictureInPicture(width: Double, height: Double, promise: Promise) {
    context.runOnUiQueueThread {
      attachActivity()
      val entered = (context.currentActivity as? MainActivity)
        ?.enterPictureInPicture(width, height) ?: false
      promise.resolve(entered)
    }
  }

  @ReactMethod
  fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) = Unit

  @ReactMethod
  fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Double) = Unit

  override fun onHostResume() {
    context.runOnUiQueueThread { attachActivity() }
  }

  override fun onHostPause() = Unit

  override fun onHostDestroy() {
    context.runOnUiQueueThread { detachActivity() }
  }

  override fun invalidate() {
    context.removeLifecycleEventListener(this)
    context.runOnUiQueueThread { detachActivity() }
    super.invalidate()
  }
}
