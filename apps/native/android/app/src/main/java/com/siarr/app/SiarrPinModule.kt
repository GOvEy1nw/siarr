package com.siarr.app

import android.app.Activity
import android.app.Dialog
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.util.SparseLongArray
import android.view.Gravity
import android.view.KeyEvent
import android.view.Window
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.common.LifecycleState
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.nio.ByteBuffer
import java.security.KeyStore
import java.security.MessageDigest
import java.util.concurrent.Executors
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKey

/** PIN entry and key material stay native; JS owns verifier storage and lockout policy. */
class SiarrPinModule(private val context: ReactApplicationContext) :
  ReactContextBaseJavaModule(context), LifecycleEventListener {
  private val worker = Executors.newSingleThreadExecutor()
  @Volatile private var destroyed = false
  private var active: Entry? = null // UI-thread confined, including promise settlement.
  private var protectedWindow: Window? = null
  private var windowWasSecure = false

  init { context.addLifecycleEventListener(this) }
  override fun getName(): String = "SiarrPin"

  @ReactMethod
  fun protectWindow(enabled: Boolean) {
    UiThreadUtil.runOnUiThread {
      if (!enabled) {
        releaseWindow()
      } else if (!destroyed) {
        val activity = context.currentActivity
        if (activity != null && !activity.isFinishing && !activity.isDestroyed) {
          val window = activity.window
          if (protectedWindow !== window) {
            releaseWindow()
            windowWasSecure = window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0
            protectedWindow = window
          }
          window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
      }
    }
  }

  private fun releaseWindow() {
    if (!windowWasSecure) protectedWindow?.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    protectedWindow = null
    windowWasSecure = false
  }

  @ReactMethod
  fun prompt(scope: String, verifier: String?, promise: Promise) {
    if (scope.isEmpty() || scope.length > 16384 ||
      (verifier != null && !verifier.matches(Regex("[0-9a-f]{64}")))) {
      promise.reject("E_PIN_INPUT", "Invalid PIN scope or verifier.")
      return
    }
    UiThreadUtil.runOnUiThread {
      val activity = context.currentActivity
      when {
        destroyed -> promise.reject("E_PIN_CLOSED", "PIN entry is unavailable.")
        active != null -> promise.reject("E_PIN_BUSY", "PIN entry is already open.")
        activity == null || activity.isFinishing || activity.isDestroyed ||
          context.lifecycleState != LifecycleState.RESUMED ->
          promise.reject("E_PIN_ACTIVITY", "PIN entry needs an active screen.")
        else -> {
          val entry = try { Entry(activity, scope, verifier, promise) } catch (_: Exception) {
            promise.reject("E_PIN", "Unable to create PIN entry.")
            return@runOnUiThread
          }
          active = entry
          try { entry.show() } catch (_: Exception) {
            finish(entry, error = "Unable to show PIN entry.")
          }
        }
      }
    }
  }

  private inner class Entry(
    val activity: Activity, val scope: String, val verifier: String?, val promise: Promise,
  ) {
    val dialog = Dialog(activity)
    val digits = ByteArray(4)
    var first: ByteArray? = null
    var count = 0
    var busy = false
    val pressed = SparseLongArray()
    lateinit var heading: TextView
    lateinit var hint: TextView
    lateinit var dots: List<TextView>

    fun show() {
      dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
      val panel = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        setPadding(dp(28), dp(24), dp(28), dp(20))
        background = GradientDrawable().apply {
          setColor(Color.rgb(25, 25, 27)); cornerRadius = dp(18).toFloat()
        }
      }
      fun text(size: Float) = TextView(activity).apply {
        setTextColor(Color.WHITE); textSize = size; gravity = Gravity.CENTER
        setPadding(0, dp(6), 0, dp(6))
      }
      heading = text(23f).also { panel.addView(it) }
      hint = text(16f).also { panel.addView(it) }
      val row = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER
        setPadding(0, dp(18), 0, dp(18))
        importantForAccessibility = android.view.View.IMPORTANT_FOR_ACCESSIBILITY_YES
      }
      dots = List(4) {
        text(30f).apply {
          importantForAccessibility = android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO
          row.addView(this, LinearLayout.LayoutParams(dp(48), dp(54)))
        }
      }
      panel.addView(row)
      fun button(label: String, result: String) {
        panel.addView(Button(activity).apply {
          this.text = label; isAllCaps = false; setTextColor(Color.WHITE)
          background = StateListDrawable().apply {
            fun shape(focused: Boolean) = GradientDrawable().apply {
              setColor(if (focused) Color.rgb(65, 65, 69) else Color.rgb(41, 41, 44))
              cornerRadius = dp(8).toFloat()
              if (focused) setStroke(dp(2), Color.WHITE)
            }
            addState(intArrayOf(android.R.attr.state_focused), shape(true))
            addState(intArrayOf(android.R.attr.state_pressed), shape(true))
            addState(intArrayOf(), shape(false))
          }
          setOnClickListener { if (!busy || result == "cancel") finish(this@Entry, result) }
        }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(52)))
      }
      if (verifier != null) button("Sign in with Jellyfin", "signin")
      button("Cancel", "cancel")
      dialog.setContentView(panel)
      dialog.setCanceledOnTouchOutside(false)
      dialog.setOnCancelListener { finish(this, "cancel") }
      dialog.setOnDismissListener { finish(this, "cancel") }
      // Capture directions before focus navigation and require a fresh down/up pair.
      // The Enter release which opened this dialog can never activate server sign-in.
      dialog.setOnKeyListener { _, key, event ->
        val token = token(key)
        val enter = key == KeyEvent.KEYCODE_DPAD_CENTER || key == KeyEvent.KEYCODE_ENTER ||
          key == KeyEvent.KEYCODE_NUMPAD_ENTER
        if (key == KeyEvent.KEYCODE_BACK || token != null || enter) {
          if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            pressed.put(key, event.downTime)
          } else if (event.action == KeyEvent.ACTION_UP) {
            val fresh = pressed.indexOfKey(key) >= 0 && pressed.get(key) == event.downTime
            pressed.delete(key)
            if (fresh && !event.isCanceled) {
              when {
                key == KeyEvent.KEYCODE_BACK -> finish(this, "cancel")
                !busy && token != null -> input(token)
                !busy && enter && verifier != null -> finish(this, "signin")
              }
            }
          }
          true
        } else false
      }
      update()
      dialog.window?.apply {
        setBackgroundDrawableResource(android.R.color.transparent)
        addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND or WindowManager.LayoutParams.FLAG_SECURE)
        setDimAmount(0.65f)
        setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
      }
      dialog.show()
      dialog.window?.setLayout(
        minOf(dp(480), activity.resources.displayMetrics.widthPixels - dp(40)),
        WindowManager.LayoutParams.WRAP_CONTENT,
      )
    }

    fun update(message: String? = null) {
      heading.text = if (verifier != null) "Enter PIN" else if (first == null) "Create PIN" else "Confirm PIN"
      hint.text = message ?: if (first != null) "Repeat the same four keys." else "Enter four direction or number keys."
      dots.forEachIndexed { index, view -> view.text = if (index < count) "●" else "○" }
      (dots[0].parent as LinearLayout).contentDescription = "$count of 4 keys entered"
    }

    fun input(value: Byte) {
      if (active !== this || count >= 4) return
      digits[count++] = value
      update()
      if (count != 4) return
      if (verifier == null && first == null) {
        first = digits.copyOf(); digits.fill(0); count = 0; update()
        return
      }
      val confirmation = first
      if (confirmation != null && !MessageDigest.isEqual(confirmation, digits)) {
        confirmation.fill(0); first = null; digits.fill(0); count = 0
        update("PINs did not match. Enter four keys again.")
        return
      }
      confirmation?.fill(0); first = null
      busy = true
      hint.text = if (verifier == null) "Saving…" else "Checking…"
      val pin = digits.copyOf()
      digits.fill(0)
      try {
        worker.execute {
          var result: String? = null
          var failed = false
          try {
            val digest = sign(scope, pin, verifier == null)
            try {
              result = if (verifier == null) hex(digest) else {
                val expected = ByteArray(32) { index -> verifier.substring(index * 2, index * 2 + 2).toInt(16).toByte() }
                try { if (MessageDigest.isEqual(expected, digest)) "ok" else "wrong" }
                finally { expected.fill(0) }
              }
            } finally { digest.fill(0) }
          } catch (_: Exception) { failed = true }
          finally { pin.fill(0) }
          UiThreadUtil.runOnUiThread {
            if (active === this) {
              if (destroyed || context.currentActivity !== activity || activity.isFinishing || activity.isDestroyed ||
                context.lifecycleState != LifecycleState.RESUMED) finish(this, "cancel")
              else if (failed) finish(this, error = "Secure PIN operation failed.")
              else finish(this, result)
            }
          }
        }
      } catch (_: Exception) {
        pin.fill(0)
        finish(this, error = "Secure PIN operation is unavailable.")
      }
    }

    fun dp(value: Int): Int = (value * activity.resources.displayMetrics.density).toInt()
  }

  private fun finish(entry: Entry, result: String? = null, error: String? = null) {
    if (active !== entry) return
    active = null
    entry.digits.fill(0); entry.first?.fill(0); entry.first = null; entry.pressed.clear()
    entry.dialog.setOnCancelListener(null); entry.dialog.setOnDismissListener(null)
    entry.dialog.setOnKeyListener(null)
    runCatching { entry.dialog.dismiss() }
    if (error != null || result == null) entry.promise.reject("E_PIN", error ?: "Secure PIN operation failed.")
    else entry.promise.resolve(result)
  }

  override fun onHostResume(): Unit = Unit
  override fun onHostPause(): Unit {
    UiThreadUtil.runOnUiThread { active?.let { finish(it, "cancel") } }
  }
  override fun onHostDestroy(): Unit {
    UiThreadUtil.runOnUiThread {
      active?.let { finish(it, "cancel") }
      releaseWindow()
    }
  }
  override fun invalidate() {
    destroyed = true
    context.removeLifecycleEventListener(this)
    UiThreadUtil.runOnUiThread {
      active?.let { finish(it, "cancel") }
      releaseWindow()
    }
    // Let an in-flight operation wipe its private PIN copy in finally.
    worker.shutdown()
    super.invalidate()
  }

  companion object {
    private const val ALIAS = "SiarrPin.HmacSha256.v1"
    private val keyLock = Any()

    private fun token(key: Int): Byte? = when (key) {
      in KeyEvent.KEYCODE_0..KeyEvent.KEYCODE_9 -> (key - KeyEvent.KEYCODE_0).toByte()
      in KeyEvent.KEYCODE_NUMPAD_0..KeyEvent.KEYCODE_NUMPAD_9 -> (key - KeyEvent.KEYCODE_NUMPAD_0).toByte()
      KeyEvent.KEYCODE_DPAD_UP -> 10.toByte()
      KeyEvent.KEYCODE_DPAD_DOWN -> 11.toByte()
      KeyEvent.KEYCODE_DPAD_LEFT -> 12.toByte()
      KeyEvent.KEYCODE_DPAD_RIGHT -> 13.toByte()
      else -> null
    }

    private fun sign(scope: String, pin: ByteArray, create: Boolean): ByteArray {
      val key = synchronized(keyLock) {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (store.containsAlias(ALIAS)) {
          store.getKey(ALIAS, null) as? SecretKey ?: error("Unavailable PIN key")
        } else {
          // Missing keys during verification must never be silently replaced.
          check(create)
          KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_HMAC_SHA256, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN).setKeySize(256).build())
          }.generateKey()
        }
      }
      val mac = Mac.getInstance("HmacSHA256").apply { init(key) }
      // Versioned domain + length-prefixed UTF-8 scope + four distinct key tokens.
      // Keep this framing stable: persisted verifiers depend on it.
      val scopeBytes = scope.toByteArray(Charsets.UTF_8)
      mac.update("SiarrPin.v1\u0000".toByteArray(Charsets.UTF_8))
      mac.update(ByteBuffer.allocate(4).putInt(scopeBytes.size).array())
      mac.update(scopeBytes)
      return mac.doFinal(pin)
    }

    private fun hex(value: ByteArray): String {
      val alphabet = "0123456789abcdef"
      return buildString(value.size * 2) {
        value.forEach { byte -> val n = byte.toInt() and 255; append(alphabet[n ushr 4]); append(alphabet[n and 15]) }
      }
    }
  }
}
