package com.siarr.app

import android.os.Build
import android.os.SystemClock
import android.view.KeyEvent
import android.view.View
import android.view.ViewTreeObserver
import android.widget.EditText
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext

/** Only active for a signed-in profile with debug logging on. No view labels or text. */
internal object NavigationTiming {
    @Volatile var session = 0
    private var sequence = 0

    fun press(context: ReactContext?, event: KeyEvent, focus: View?) {
        if (context == null || focus is EditText) return
        val key = when (event.keyCode) {
            KeyEvent.KEYCODE_DPAD_LEFT -> "left"
            KeyEvent.KEYCODE_DPAD_RIGHT -> "right"
            KeyEvent.KEYCODE_DPAD_UP -> "up"
            KeyEvent.KEYCODE_DPAD_DOWN -> "down"
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> "select"
            KeyEvent.KEYCODE_BACK -> "back"
            else -> return
        }
        val now = SystemClock.uptimeMillis()
        val id = ++sequence
        // Enqueue before React Native TV dispatches its equivalent event without a timestamp.
        context.emitDeviceEvent("siarrNavigation", Arguments.createMap().apply {
            putInt("session", session)
            putInt("id", id)
            putString("key", key)
            putBoolean("repeat", event.repeatCount > 0)
            putDouble("start", event.eventTime.toDouble())
            putDouble("time", now.toDouble())
        })
        // ViewRoot can transfer focus *after* the Activity returns from dispatchKeyEvent.
        val root = focus?.rootView ?: return
        val observer = root.viewTreeObserver
        val owner = session
        val listener = object : ViewTreeObserver.OnGlobalFocusChangeListener, Runnable {
            override fun onGlobalFocusChanged(old: View?, target: View?) {
                if (target == null) return
                run()
                if (owner != session || id != sequence || target === focus || target is EditText) return
                mark(context, owner, id, "focus")
                frame(context, owner, id, target)
            }
            override fun run() {
                if (observer.isAlive) observer.removeOnGlobalFocusChangeListener(this)
                root.removeCallbacks(this)
            }
        }
        observer.addOnGlobalFocusChangeListener(listener)
        root.postDelayed(listener, 750)
    }

    private fun mark(context: ReactContext, owner: Int, id: Int, stage: String) {
        if (owner == 0 || owner != session || !context.hasActiveReactInstance()) return
        context.emitDeviceEvent("siarrNavigation", Arguments.createMap().apply {
            putInt("session", owner)
            putInt("id", id)
            putString("stage", stage)
            putDouble("time", SystemClock.uptimeMillis().toDouble())
        })
    }

    private fun frame(context: ReactContext, owner: Int, id: Int, target: View, preDraw: Boolean = false) {
        val observer = target.viewTreeObserver
        if (!observer.isAlive) return
        if (Build.VERSION.SDK_INT >= 29 && target.isHardwareAccelerated) {
            observer.registerFrameCommitCallback { mark(context, owner, id, "frame") }
        } else if (preDraw) {
            // The motion callback runs during pre-draw. Older Android has no frame submission callback.
            mark(context, owner, id, "draw")
        }
    }

    // A pinned row keeps focus on one view. Wait for an actual change in the moving strip.
    fun motion(context: ReactContext, owner: Int, id: Int, view: View, vertical: Boolean, distance: Double) {
        val observer = view.viewTreeObserver
        if (!observer.isAlive || !view.isAttachedToWindow || session != owner) return
        val start = distance * view.resources.displayMetrics.density
        val listener = object : ViewTreeObserver.OnPreDrawListener, Runnable {
            var displaced = false
            override fun onPreDraw(): Boolean {
                if (session != owner || !view.isAttachedToWindow) {
                    run()
                    return true
                }
                val offset = kotlin.math.abs(if (vertical) view.translationY else view.translationX)
                if (offset > 0f) displaced = true
                if (displaced && offset < start - 1) {
                    run()
                    frame(context, owner, id, view, preDraw = true)
                }
                return true
            }
            override fun run() {
                if (observer.isAlive) observer.removeOnPreDrawListener(this)
                view.removeCallbacks(this)
            }
        }
        observer.addOnPreDrawListener(listener)
        view.postDelayed(listener, 1000)
    }
}
