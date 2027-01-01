package com.siarr.app

import android.app.PictureInPictureParams
import android.app.UiModeManager
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.util.Rational
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.bridge.Arguments
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

data class SafeAreaInsets(val top: Double, val bottom: Double, val left: Double, val right: Double)

class MainActivity : ReactActivity() {

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "Siarr"

  // React Native TV drops raw repeat counts and does not map audio-track or media-skip keys.
  // Only take over horizontal navigation while the video or its seek bar owns focus.
  var playbackKeys: String? = null
  private var repeatedKey = KeyEvent.KEYCODE_UNKNOWN

  internal var currentInsets = SafeAreaInsets(0.0, 0.0, 0.0, 0.0)
    private set
  internal var onInsetsChanged: ((SafeAreaInsets) -> Unit)? = null
  internal var onPiPChanged: ((inPiP: Boolean, dismissed: Boolean) -> Unit)? = null

  private var immersiveActive = false
  private var autoPiPEnabled = false
  private var autoPiPWidth = 16.0
  private var autoPiPHeight = 9.0

  internal fun isTelevision(): Boolean =
    (getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager)?.currentModeType ==
      Configuration.UI_MODE_TYPE_TELEVISION

  internal fun canEnterPictureInPicture(): Boolean =
    !isTelevision() &&
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
      packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (!isTelevision()) configureMobileWindow()
  }

  @Suppress("DEPRECATION")
  private fun configureMobileWindow() {
    WindowCompat.setDecorFitsSystemWindows(window, false)
    if (Build.VERSION.SDK_INT < 35) {
      window.statusBarColor = Color.TRANSPARENT
      window.navigationBarColor = Color.TRANSPARENT
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      window.isNavigationBarContrastEnforced = false
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      window.attributes = window.attributes.apply {
        layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        } else {
          WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
      }
    }
    WindowCompat.getInsetsController(window, window.decorView).apply {
      isAppearanceLightStatusBars = false
      isAppearanceLightNavigationBars = false
    }
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(window.decorView) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      if (content != null && content.paddingBottom != ime.bottom) {
        content.setPadding(0, 0, 0, ime.bottom)
      }
      val density = view.resources.displayMetrics.density
      val next = SafeAreaInsets(
        top = pxToDp(bars.top, density),
        bottom = if (ime.bottom > 0) 0.0 else pxToDp(bars.bottom, density),
        left = pxToDp(bars.left, density),
        right = pxToDp(bars.right, density),
      )
      if (next != currentInsets) {
        currentInsets = next
        onInsetsChanged?.invoke(next)
      }
      insets
    }
    ViewCompat.requestApplyInsets(window.decorView)
  }

  internal fun setImmersivePlayback(enabled: Boolean) {
    if (isTelevision()) return
    immersiveActive = enabled
    applyImmersive(enabled)
  }

  private fun applyImmersive(enabled: Boolean) {
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    if (enabled) {
      controller.systemBarsBehavior =
        WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      controller.hide(WindowInsetsCompat.Type.systemBars())
    } else {
      controller.show(WindowInsetsCompat.Type.systemBars())
      controller.isAppearanceLightStatusBars = false
      controller.isAppearanceLightNavigationBars = false
    }
  }

  internal fun setAutoPiP(enabled: Boolean, width: Double, height: Double) {
    if (!canEnterPictureInPicture()) return
    autoPiPEnabled = enabled
    autoPiPWidth = width
    autoPiPHeight = height
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val (num, den) = clampPiPAspectRatio(width, height)
      runCatching {
        val params = PictureInPictureParams.Builder()
          .setAspectRatio(Rational(num, den))
          .setAutoEnterEnabled(enabled)
          .setSeamlessResizeEnabled(true)
          .build()
        setPictureInPictureParams(params)
      }
    }
  }

  internal fun enterPictureInPicture(width: Double, height: Double): Boolean {
    if (!canEnterPictureInPicture() || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
    val (num, den) = clampPiPAspectRatio(width, height)
    return runCatching {
      val builder = PictureInPictureParams.Builder()
        .setAspectRatio(Rational(num, den))
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        builder.setSeamlessResizeEnabled(true)
      }
      enterPictureInPictureMode(builder.build())
    }.getOrDefault(false)
  }

  override fun onUserLeaveHint() {
    super.onUserLeaveHint()
    if (!isTelevision() &&
      autoPiPEnabled &&
      Build.VERSION.SDK_INT in Build.VERSION_CODES.O..Build.VERSION_CODES.R &&
      !isInPictureInPictureMode
    ) {
      enterPictureInPicture(autoPiPWidth, autoPiPHeight)
    }
  }

  override fun onPictureInPictureModeChanged(
    isInPictureInPictureMode: Boolean,
    newConfig: Configuration,
  ) {
    super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
    if (isTelevision()) return
    val dismissed = !isInPictureInPictureMode &&
      !lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
    onPiPChanged?.invoke(isInPictureInPictureMode, dismissed)
    if (!isInPictureInPictureMode && !dismissed && immersiveActive) {
      applyImmersive(true)
    }
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus && !isTelevision() && immersiveActive &&
      (Build.VERSION.SDK_INT < Build.VERSION_CODES.N || !isInPictureInPictureMode)
    ) {
      applyImmersive(true)
    }
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    if (!isTelevision()) {
      ViewCompat.requestApplyInsets(window.decorView)
    }
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (NavigationTiming.session == 0 || event.action != KeyEvent.ACTION_DOWN) return dispatchPlayerKey(event)
    NavigationTiming.press(reactHost?.currentReactContext, event, currentFocus)
    return dispatchPlayerKey(event)
  }

  private fun dispatchPlayerKey(event: KeyEvent): Boolean {
    val mode = playbackKeys ?: return super.dispatchKeyEvent(event)
    val key = event.keyCode
    if (mode == "live" && key != KeyEvent.KEYCODE_MEDIA_AUDIO_TRACK) return super.dispatchKeyEvent(event)
    val type = when (key) {
      KeyEvent.KEYCODE_MEDIA_AUDIO_TRACK -> "audioTrack"
      KeyEvent.KEYCODE_MEDIA_SKIP_FORWARD -> "fastForward"
      KeyEvent.KEYCODE_MEDIA_SKIP_BACKWARD -> "rewind"
      KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_BUTTON_L1, KeyEvent.KEYCODE_BUTTON_L2 -> "seekLeft"
      KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_BUTTON_R1, KeyEvent.KEYCODE_BUTTON_R2 -> "seekRight"
      else -> return super.dispatchKeyEvent(event)
    }
    val seek = type == "seekLeft" || type == "seekRight"
    if (seek && mode == "controls") return super.dispatchKeyEvent(event)
    val context = reactHost?.currentReactContext ?: return super.dispatchKeyEvent(event)
    val threshold = if (mode == "hidden") 8 else 1
    when (event.action) {
      KeyEvent.ACTION_DOWN -> {
        if (!seek) return true
        if (event.repeatCount == 0) repeatedKey = KeyEvent.KEYCODE_UNKNOWN
        if (event.repeatCount < threshold) return true
        repeatedKey = key
      }
      KeyEvent.ACTION_UP -> {
        val repeated = repeatedKey == key
        if (repeated) repeatedKey = KeyEvent.KEYCODE_UNKNOWN
        if (event.isCanceled || repeated) return true
      }
      else -> return super.dispatchKeyEvent(event)
    }
    context.emitDeviceEvent("onHWKeyEvent", Arguments.createMap().apply {
      putString("eventType", type)
      putInt("eventKeyAction", event.action)
      putInt("seekRepeat", if (mode == "hidden") (event.repeatCount - threshold).coerceAtLeast(0) else event.repeatCount)
    })
    return true
  }

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)
}
