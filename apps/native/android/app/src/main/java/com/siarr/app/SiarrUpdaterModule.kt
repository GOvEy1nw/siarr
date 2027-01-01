package com.siarr.app

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class SiarrUpdaterModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val executor = Executors.newSingleThreadExecutor()
  private val downloading = AtomicBoolean(false)

  private val httpClient: OkHttpClient by lazy {
    OkHttpClient.Builder()
      .connectTimeout(20, TimeUnit.SECONDS)
      .readTimeout(60, TimeUnit.SECONDS)
      .followRedirects(true)
      .followSslRedirects(true)
      .addNetworkInterceptor { chain ->
        val reqUrl = chain.request().url
        if (!isTrustedGitHubHost(reqUrl.scheme, reqUrl.host)) {
          throw SecurityException("Untrusted update host")
        }
        chain.proceed(chain.request())
      }
      .build()
  }

  override fun getName(): String = "SiarrUpdater"

  private fun isTrustedGitHubHost(scheme: String, host: String): Boolean {
    if (!scheme.equals("https", ignoreCase = true)) return false
    val lower = host.lowercase()
    return lower == "github.com" || lower.endsWith(".github.com") || lower.endsWith(".githubusercontent.com")
  }

  private fun updatesDir(): File = File(context.cacheDir, "updates")
  private fun pendingApkFile(): File = File(updatesDir(), "siarr-update.apk")

  private fun canRequestInstalls(): Boolean =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      context.packageManager.canRequestPackageInstalls()
    } else {
      true
    }

  private fun emitProgress(received: Long, total: Long) {
    val pct = if (total > 0L) ((received * 100L) / total).toInt().coerceIn(0, 100) else -1
    val payload = Arguments.createMap().apply {
      putDouble("receivedBytes", received.toDouble())
      putDouble("totalBytes", total.toDouble())
      putInt("percent", pct)
    }
    try {
      context
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("SiarrUpdateProgress", payload)
    } catch (_: Throwable) {
      // React catalyst instance may be tearing down.
    }
  }

  private fun isValidApkArchive(file: File): Boolean {
    if (!file.isFile || file.length() < 1024L) return false
    val header = ByteArray(4)
    FileInputStream(file).use { input ->
      if (input.read(header) != 4) return false
    }
    return header[0] == 0x50.toByte() &&
      header[1] == 0x4B.toByte() &&
      header[2] == 0x03.toByte() &&
      header[3] == 0x04.toByte()
  }

  private fun launchPackageInstaller(apkFile: File) {
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", apkFile)
    val intent = Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(uri, "application/vnd.android.package-archive")
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    val activity = context.currentActivity
    if (activity != null) {
      activity.startActivity(intent)
    } else {
      context.startActivity(intent)
    }
  }

  private fun launchUnknownSourcesSettings() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val specific = Intent(
        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
        Uri.parse("package:${context.packageName}"),
      ).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      try {
        context.startActivity(specific)
        return
      } catch (_: Throwable) {
        // Some Android TV firmwares do not support package-scoped unknown-sources intents.
      }
    }
    val fallback = Intent(Settings.ACTION_SECURITY_SETTINGS).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    context.startActivity(fallback)
  }

  @ReactMethod
  fun addListener(eventName: String) {
    // Required by React Native NativeEventEmitter.
  }

  @ReactMethod
  fun removeListeners(count: Int) {
    // Required by React Native NativeEventEmitter.
  }

  @ReactMethod
  fun canInstall(promise: Promise) {
    promise.resolve(canRequestInstalls())
  }

  @ReactMethod
  fun hasPendingApk(promise: Promise) {
    promise.resolve(isValidApkArchive(pendingApkFile()))
  }

  @ReactMethod
  fun openInstallPermissionSettings(promise: Promise) {
    try {
      launchUnknownSourcesSettings()
      promise.resolve(true)
    } catch (err: Throwable) {
      promise.reject("PERMISSION_SETTINGS_ERROR", err.message ?: "Could not open install permission settings")
    }
  }

  @ReactMethod
  fun installPending(promise: Promise) {
    val apk = pendingApkFile()
    if (!isValidApkArchive(apk)) {
      promise.reject("NO_PENDING_APK", "Downloaded update package is no longer cached. Download again.")
      return
    }
    if (!canRequestInstalls()) {
      try {
        launchUnknownSourcesSettings()
      } catch (_: Throwable) {}
      promise.resolve("permission_required")
      return
    }
    try {
      launchPackageInstaller(apk)
      promise.resolve("launched")
    } catch (err: Throwable) {
      promise.reject("INSTALL_FAILED", err.message ?: "Could not launch Android package installer")
    }
  }

  @ReactMethod
  fun downloadAndInstall(apkUrl: String, promise: Promise) {
    val parsed = apkUrl.trim().toHttpUrlOrNull()
    if (parsed == null || !isTrustedGitHubHost(parsed.scheme, parsed.host)) {
      promise.reject("INVALID_UPDATE_URL", "Update URL must be an HTTPS GitHub Release asset.")
      return
    }
    if (!downloading.compareAndSet(false, true)) {
      promise.reject("ALREADY_DOWNLOADING", "An update download is already in progress.")
      return
    }

    executor.execute {
      try {
        val dir = updatesDir()
        if (!dir.exists() && !dir.mkdirs()) {
          throw IllegalStateException("Could not create update cache directory")
        }
        val target = pendingApkFile()
        val temp = File(dir, "siarr-update.apk.part")
        if (temp.exists()) temp.delete()

        val request = Request.Builder()
          .url(parsed)
          .header("Accept", "application/octet-stream")
          .get()
          .build()

        httpClient.newCall(request).execute().use { response ->
          val finalUrl = response.request.url
          if (!isTrustedGitHubHost(finalUrl.scheme, finalUrl.host)) {
            throw SecurityException("Redirected to untrusted update host")
          }
          if (!response.isSuccessful) {
            throw IllegalStateException("Download failed with HTTP ${response.code}")
          }
          val body = response.body ?: throw IllegalStateException("Empty update response")
          val total = body.contentLength()
          var received = 0L
          var lastEmit = 0L

          emitProgress(0L, total)
          body.byteStream().use { input ->
            FileOutputStream(temp).use { output ->
              val buffer = ByteArray(32 * 1024)
              while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                if (read == 0) continue
                output.write(buffer, 0, read)
                received += read
                val now = System.currentTimeMillis()
                if (now - lastEmit >= 120L) {
                  lastEmit = now
                  emitProgress(received, total)
                }
              }
              output.flush()
            }
          }
          emitProgress(received, if (total > 0L) total else received)
        }

        if (!isValidApkArchive(temp)) {
          temp.delete()
          throw IllegalStateException("Downloaded file is not a valid Android APK package")
        }

        if (target.exists()) target.delete()
        if (!temp.renameTo(target)) {
          temp.copyTo(target, overwrite = true)
          temp.delete()
        }

        if (!canRequestInstalls()) {
          try {
            launchUnknownSourcesSettings()
          } catch (_: Throwable) {}
          promise.resolve("permission_required")
        } else {
          launchPackageInstaller(target)
          promise.resolve("launched")
        }
      } catch (err: Throwable) {
        promise.reject("UPDATE_DOWNLOAD_FAILED", err.message ?: "Update download failed")
      } finally {
        downloading.set(false)
      }
    }
  }
}
