package com.siarr.app

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.util.concurrent.CompletableFuture

internal fun returnedPosition(code: Int, action: String?, position: Any?, duration: Long): Long? {
    if (code == 1 && action == "net.gtvbox.videoplayer.result" && duration > 0) return duration
    if (code != Activity.RESULT_OK && code != Activity.RESULT_CANCELED) return null
    val ms = when (position) {
        is Int -> position.toLong()
        is Long -> position
        else -> return null
    }
    return ms.takeIf { it >= 0 && (duration <= 0 || it <= duration) && it <= 9007199254740991L }
}

class SiarrExternalPlayer(private val app: ReactApplicationContext) : ReactContextBaseJavaModule(app) {
    override fun getName() = "SiarrExternalPlayer"

    private class Session(val key: String, val grant: VideoGrant, val duration: Long) {
        val result = CompletableFuture<Long?>()
    }
    private var session: Session? = null
    private val listener = object : BaseActivityEventListener() {
        override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
            if (requestCode != REQUEST) return
            val current = session ?: return
            val ms = runCatching {
                @Suppress("DEPRECATION")
                val extras = data?.extras
                @Suppress("DEPRECATION")
                val value = extras?.get("extra_position") ?: extras?.get("position")
                returnedPosition(resultCode, data?.action, value, current.duration)
            }.getOrNull()
            finish(current, ms)
        }
    }

    init { app.addActivityEventListener(listener) }

    private fun finish(current: Session, ms: Long? = null) {
        current.grant.revoke()
        app.revokeUriPermission(current.grant.uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        current.result.complete(ms)
    }

    private fun targets(uri: Uri, mime: String) = app.packageManager.queryIntentActivities(
        Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime), PackageManager.MATCH_DEFAULT_ONLY
    ).map { it.activityInfo }.filter {
        // AOSP TV registers a placeholder named "None" for every media type.
        it.exported && it.packageName != app.packageName && it.packageName != "com.android.tv.frameworkpackagestubs"
    }

    @ReactMethod fun players(promise: Promise) {
        val list = Arguments.createArray()
        val example = Uri.parse("content://${app.packageName}.video/sample")
        for (target in (targets(example, "video/mp4") + targets(example, "video/x-matroska"))
            .distinctBy { it.packageName to it.name }) {
            list.pushMap(Arguments.createMap().apply {
                putString("id", ComponentName(target.packageName, target.name).flattenToString())
                putString("name", target.loadLabel(app.packageManager).toString())
            })
        }
        promise.resolve(list)
    }

    @ReactMethod fun open(key: String, component: String, url: String, auth: String, container: String,
        title: String, start: Double, duration: Double, promise: Promise) {
        if (Build.VERSION.SDK_INT < 26 || container !in listOf("mp4", "mkv") ||
            !start.isFinite() || start < 0 || start > Int.MAX_VALUE) {
            promise.resolve(false)
            return
        }
        val grant = runCatching { VideoGrant(app.packageName + ".video", url, auth, container) }.getOrNull()
        if (grant == null) {
            promise.resolve(false)
            return
        }
        val current = Session(key, grant, duration.toLong())
        app.runOnUiQueueThread {
            if (session?.result?.isDone == false) {
                promise.resolve(false)
                return@runOnUiQueueThread
            }
            session = current
            CompletableFuture.runAsync { grant.prepare() }.whenComplete { _, error ->
                app.runOnUiQueueThread launch@{
                    if (session !== current || current.result.isDone) {
                        promise.resolve(false)
                        return@launch
                    }
                    val launched = runCatching {
                        check(error == null)
                        val activity = requireNotNull(app.currentActivity)
                        check(activity.hasWindowFocus() && !activity.isFinishing)
                        val available = targets(grant.uri, grant.mime)
                        check(available.isNotEmpty())
                        val target = available.map { ComponentName(it.packageName, it.name) }
                            .firstOrNull { it.flattenToString() == component }
                        val intent = Intent(Intent.ACTION_VIEW).setDataAndType(grant.uri, grant.mime)
                            .setComponent(target).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            .putExtra("title", title).putExtra("return_result", true).putExtra("secure_uri", true)
                            .putExtra("position", start.toInt()).putExtra("from_start", start == 0.0)
                            .putExtra("startfrom", start.toInt()).putExtra("forceresume", false).putExtra("forcename", title)
                        if (current.duration > 0) intent.putExtra("extra_duration", current.duration)
                        grant.publish()
                        activity.startActivityForResult(intent, REQUEST)
                    }.isSuccess
                    if (!launched) finish(current)
                    promise.resolve(launched)
                }
            }
        }
    }

    @ReactMethod fun result(key: String, promise: Promise) {
        app.runOnUiQueueThread {
            val current = session?.takeIf { it.key == key }
            if (current == null) promise.resolve(null)
            else current.result.thenAccept { ms -> promise.resolve(ms?.toDouble()) }
        }
    }

    @ReactMethod fun release(key: String) {
        app.runOnUiQueueThread {
            session?.takeIf { it.key == key }?.let {
                if (!it.result.isDone) finish(it)
                session = null
            }
        }
    }

    override fun invalidate() {
        app.removeActivityEventListener(listener)
        app.runOnUiQueueThread {
            session?.let { finish(it) }
            session = null
        }
        super.invalidate()
    }

    companion object { private const val REQUEST = 0x51A7 }
}
