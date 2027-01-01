package com.siarr.app

import android.app.Activity
import android.content.Intent
import android.speech.RecognizerIntent
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/** The TV's recognizer owns microphone access. Siarr only receives the chosen text. */
class SiarrVoiceSearchModule(private val app: ReactApplicationContext) : ReactContextBaseJavaModule(app) {
    override fun getName() = "SiarrVoiceSearch"

    private var pending: Promise? = null
    private val listener = object : BaseActivityEventListener() {
        override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
            if (requestCode != REQUEST) return
            val result = pending ?: return
            pending = null
            val text = if (resultCode == Activity.RESULT_OK) runCatching {
                data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
                    ?.firstOrNull { it.isNotBlank() }?.trim()
            }.getOrNull() else null
            result.resolve(text)
        }
    }

    init { app.addActivityEventListener(listener) }

    @ReactMethod fun available(promise: Promise) {
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        promise.resolve(intent.resolveActivity(app.packageManager) != null)
    }

    @ReactMethod fun listen(promise: Promise) {
        app.runOnUiQueueThread {
            val activity = app.currentActivity
            if (pending != null || activity == null || activity.isFinishing || !activity.hasWindowFocus()) {
                promise.resolve(null)
                return@runOnUiQueueThread
            }
            pending = promise
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            try {
                activity.startActivityForResult(intent, REQUEST)
            } catch (_: RuntimeException) {
                pending = null
                promise.reject("unavailable", "Voice search unavailable")
            }
        }
    }

    override fun invalidate() {
        app.removeActivityEventListener(listener)
        app.runOnUiQueueThread {
            pending?.resolve(null)
            pending = null
        }
        super.invalidate()
    }

    companion object { private const val REQUEST = 0x51A8 }
}
