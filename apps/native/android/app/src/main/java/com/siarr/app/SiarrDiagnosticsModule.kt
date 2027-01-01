package com.siarr.app

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.os.Process
import android.os.SystemClock
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.security.MessageDigest

class SiarrDiagnosticsModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "SiarrDiagnostics"
  companion object { private val nextSession = java.util.concurrent.atomic.AtomicInteger() }
  private val prefs = context.getSharedPreferences("siarr-diagnostics", Context.MODE_PRIVATE)
  @Volatile private var active: String? = null
  private var previous: Thread.UncaughtExceptionHandler? = null
  private var handler: Thread.UncaughtExceptionHandler? = null

  private fun key(scope: String) = MessageDigest.getInstance("SHA-256")
    .digest(scope.toByteArray()).joinToString("") { "%02x".format(it) }

  // Match the previously opted-in process and profile. Never read a trace or exit description.
  private fun collectPreviousExit() {
    val owner = prefs.getString("owner", null) ?: return
    val pid = prefs.getInt("pid", 0)
    val since = prefs.getLong("since", 0)
    val edit = prefs.edit().remove("owner").remove("pid").remove("since")
    if (Build.VERSION.SDK_INT >= 30 && pid > 0 && prefs.getBoolean("reports:$owner", false)) {
      val manager = reactApplicationContext.getSystemService(ActivityManager::class.java)
      val exit = runCatching { manager?.getHistoricalProcessExitReasons(null, pid, 1)?.firstOrNull() }.getOrNull()
      if (exit != null && exit.timestamp >= since && exit.processName == reactApplicationContext.packageName) {
        when (exit.reason) {
          ApplicationExitInfo.REASON_CRASH -> edit.putString("pending:$owner", "crash")
          ApplicationExitInfo.REASON_CRASH_NATIVE -> edit.putString("pending:$owner", "native")
          ApplicationExitInfo.REASON_ANR -> edit.putString("pending:$owner", "anr")
        }
      }
    }
    edit.apply()
  }

  private fun track(owner: String?) {
    if (Build.VERSION.SDK_INT >= 30) {
      if (owner == null) {
        prefs.edit().remove("owner").remove("pid").remove("since").apply()
        return
      }
      prefs.edit().putString("owner", owner).putInt("pid", Process.myPid())
        .putLong("since", System.currentTimeMillis()).apply()
      return
    }
    // Older Fire TV / Android releases only expose uncaught JVM exceptions.
    if (handler != null && Thread.getDefaultUncaughtExceptionHandler() === handler) {
      Thread.setDefaultUncaughtExceptionHandler(previous)
    }
    handler = null
    if (owner == null) return
    val delegate = Thread.getDefaultUncaughtExceptionHandler() ?: return
    previous = delegate
    handler = Thread.UncaughtExceptionHandler { thread, error ->
      try {
        if (active == owner && prefs.getBoolean("reports:$owner", false)) {
          prefs.edit().putString("pending:$owner", if (error is OutOfMemoryError) "memory" else "crash").commit()
        }
      } finally {
        delegate.uncaughtException(thread, error)
      }
    }
    Thread.setDefaultUncaughtExceptionHandler(handler)
  }

  @ReactMethod(isBlockingSynchronousMethod = true)
  fun uptime(): Double = SystemClock.uptimeMillis().toDouble()

  @ReactMethod
  fun motion(id: Int, tag: Int, vertical: Boolean, distance: Double) {
    val owner = NavigationTiming.session
    if (owner == 0) return
    val context = reactApplicationContext
    context.runOnUiQueueThread {
      val view = runCatching { UIManagerHelper.getUIManagerForReactTag(context, tag)?.resolveView(tag) }.getOrNull()
      if (view != null) NavigationTiming.motion(context, owner, id, view, vertical, distance)
    }
  }

  override fun invalidate() {
    NavigationTiming.session = 0
    if (active != null) {
      active = null
      track(null)
    }
    super.invalidate()
  }

  @ReactMethod
  fun configure(scope: String, action: String, promise: Promise) {
    val id = key(scope)
    if (action == "start") {
      if (active == null) collectPreviousExit()
      active = id
    } else if (id != active) {
      promise.reject("profile", "Profile changed")
      return
    }
    val debug = prefs.getBoolean("debug:$id", false)
    val enabled = prefs.getBoolean("reports:$id", false)
    when (action) {
      "debug" -> prefs.edit().putBoolean("debug:$id", !debug).apply()
      "reports" -> prefs.edit().putBoolean("reports:$id", !enabled).remove("pending:$id").apply()
      "dismiss" -> prefs.edit().remove("pending:$id").apply()
      "stop" -> active = null
    }
    if (action == "start" || action == "stop" || action == "debug") {
      NavigationTiming.session = if (active != null && prefs.getBoolean("debug:$id", false)) nextSession.incrementAndGet() else 0
    }
    val reports = prefs.getBoolean("reports:$id", false)
    if (action == "start" || action == "reports" || action == "stop") track(active?.takeIf { reports })
    promise.resolve(Arguments.createMap().apply {
      putInt("session", NavigationTiming.session)
      putBoolean("debug", prefs.getBoolean("debug:$id", false))
      putBoolean("reports", reports)
      putString("pending", if (reports) prefs.getString("pending:$id", null) else null)
    })
  }
}
