package com.siarr.app

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.storage.StorageManager
import android.view.Surface
import android.graphics.SurfaceTexture
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import androidx.annotation.RequiresApi
import com.facebook.react.bridge.*
import com.facebook.react.uimanager.UIManagerHelper
import java.util.concurrent.Executors

internal object SiarrMpvBridge {
    val available by lazy {
        Build.VERSION.SDK_INT >= 26 && runCatching { System.loadLibrary("siarrmpv") }.isSuccess
    }
    external fun start(app: Context, surface: Surface, fd: Int, format: String, resume: Double, paused: Boolean,
        buffer: Int, track: Int, channels: Int, boost: Int, stereo: Boolean, encoded: Boolean,
        passthrough: Int, side: Boolean, index: Int, hardwareOnly: Boolean): Long
    external fun update(handle: Long, paused: Boolean, speed: Double, scale: Int, seek: Double)
    external fun boost(handle: Long, db: Int): Boolean
    external fun sample(handle: Long): DoubleArray
    external fun stop(handle: Long)
}

class SiarrMpvModule(private val app: ReactApplicationContext) :
    ReactContextBaseJavaModule(app), LifecycleEventListener {
    override fun getName() = "SiarrMpv"
    override fun getConstants() = mutableMapOf<String, Any>("available" to SiarrMpvBridge.available)
    private val worker = Executors.newSingleThreadExecutor()
    private var session: Session? = null

    init { app.addLifecycleEventListener(this) }

    @RequiresApi(26)
    private inner class Session(val id: Int, val host: ViewGroup, val grant: VideoGrant,
        val format: String, val resume: Double, val buffer: Int, var paused: Boolean,
        val track: Int, val channels: Int, val side: Boolean, val codec: String, var plan: MpvAudio,
        val index: Int, val hardwareOnly: Boolean) :
        TextureView.SurfaceTextureListener, View.OnLayoutChangeListener {
        val video = TextureView(host.context)
        private var output: Surface? = null
        private val audio = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build())
            .setOnAudioFocusChangeListener { change ->
                if (session === this) {
                    interrupted = change < 0
                    applyControls()
                }
            }.build()
        var interrupted = false
        var background = false
        var speed = 1.0
        var scale = 0
        @Volatile private var closed = false
        private var started = false
        // Only the worker touches the native handle and descriptor.
        var handle = 0L
        var fd: ParcelFileDescriptor? = null
        var failed = false

        // Audio capabilities can advertise AC-3 even when the current sink
        // rejects MPV's IEC 61937 carrier. Probe without writing any samples.
        private fun acceptsCarrier(): Boolean = runCatching {
            val rate = if (plan.passthrough == 2) 192000 else 48000
            val mask = AudioFormat.CHANNEL_OUT_STEREO
            val encoding = AudioFormat.ENCODING_IEC61937
            val minimum = AudioTrack.getMinBufferSize(rate, mask, encoding)
            if (minimum <= 0) return false
            val track = AudioTrack.Builder().setAudioAttributes(AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build())
                .setAudioFormat(AudioFormat.Builder().setSampleRate(rate).setChannelMask(mask).setEncoding(encoding).build())
                .setBufferSizeInBytes((minimum * 2).coerceIn(rate * 3 / 10, rate * 6 / 10)).build()
            try { track.state == AudioTrack.STATE_INITIALIZED } finally { track.release() }
        }.getOrDefault(false)

        fun mount() {
            if (audio.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                close()
                return
            }
            video.keepScreenOn = true
            video.isFocusable = false
            video.surfaceTextureListener = this
            host.addOnLayoutChangeListener(this)
            host.addView(video)
            layout()
        }

        fun layout() {
            video.measure(View.MeasureSpec.makeMeasureSpec(host.width, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(host.height, View.MeasureSpec.EXACTLY))
            video.layout(0, 0, host.width, host.height)
        }

        override fun onLayoutChange(v: View, l: Int, t: Int, r: Int, b: Int, ol: Int, ot: Int, or: Int, ob: Int) = layout()
        override fun onSurfaceTextureUpdated(texture: SurfaceTexture) = Unit
        override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) = Unit
        override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
            if (started || closed || width <= 0 || height <= 0) return
            started = true
            val surface = Surface(texture)
            output = surface
            val initialPause = paused || interrupted || background
            worker.execute {
                try {
                    grant.prepare()
                    if (closed) return@execute
                    val file = grant.open(requireNotNull(app.getSystemService(StorageManager::class.java)))
                    fd = file
                    if (closed || !surface.isValid) return@execute
                    if (plan.encoded && !acceptsCarrier()) {
                        plan = MpvAudio(true, false, 0, plan.boost)
                    }
                    handle = SiarrMpvBridge.start(app.applicationContext, surface, file.fd, format, resume, initialPause,
                        buffer, track, channels, plan.boost, plan.stereo, plan.encoded, plan.passthrough, side, index, hardwareOnly)
                    failed = handle == 0L
                    app.runOnUiQueueThread { if (!closed) applyControls() }
                } catch (_: Exception) {
                    failed = true
                }
            }
        }

        fun applyControls(seek: Double = -1.0) {
            if (closed) return
            val hold = paused || interrupted || background
            video.keepScreenOn = !hold
            val rate = speed
            val fit = scale
            worker.execute { if (handle != 0L && !closed) SiarrMpvBridge.update(handle, hold, rate, fit, seek) }
        }

        override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
            // Android is already detaching the view. Removing it again here
            // re-enters TextureView teardown and releases its texture twice.
            close(detaching = true)
            return true
        }

        fun close(detaching: Boolean = false) {
            if (closed) return
            closed = true
            if (session === this) session = null
            grant.revoke()
            audio.abandonAudioFocusRequest(focus)
            video.surfaceTextureListener = null
            host.removeOnLayoutChangeListener(this)
            if (!detaching && video.parent === host) host.removeView(video)
            worker.execute {
                if (handle != 0L) SiarrMpvBridge.stop(handle)
                handle = 0
                output?.release()
                fd?.close()
            }
        }
    }

    @ReactMethod fun open(tag: Double, url: String, authorization: String, container: String, resume: Double,
        paused: Boolean, buffer: Double, audio: ReadableMap, index: Double, hardwareOnly: Boolean, promise: Promise) {
        app.runOnUiQueueThread {
            if (!SiarrMpvBridge.available || Build.VERSION.SDK_INT < 26) {
                promise.resolve(false)
                return@runOnUiQueueThread
            }
            val id = tag.toInt()
            val ok = runCatching {
                val host = UIManagerHelper.getUIManagerForReactTag(app, id)?.resolveView(id) as? ViewGroup
                    ?: return@runCatching false
                session?.close()
                val grant = VideoGrant(app.packageName + ".video", url, authorization, container)
                val channels = audio.getInt("channels")
                val codec = audio.getString("codec").orEmpty()
                val plan = SiarrAudioOutput.mpvAudio(app, channels, codec)
                val format = when (container.lowercase()) {
                    "mkv", "webm" -> "matroska"
                    "mp4", "m4v", "mov" -> "mov"
                    "avi", "xvid" -> "avi"
                    "ts", "mpegts", "m2ts" -> "mpegts"
                    "mpeg", "mpg", "vob" -> "mpeg"
                    "asf", "wmv" -> "asf"
                    "ogm", "ogv" -> "ogg"
                    else -> ""
                }
                val current = Session(id, host, grant, format, resume, buffer.toInt(), paused,
                    audio.getInt("track"), channels, audio.getBoolean("side"), codec, plan, index.toInt(), hardwareOnly)
                session = current
                current.mount()
                session === current
            }.getOrDefault(false)
            promise.resolve(ok)
        }
    }

    @ReactMethod fun controls(tag: Double, paused: Boolean, speed: Double, scale: Double, seek: Double) {
        app.runOnUiQueueThread {
            session?.takeIf { it.id == tag.toInt() }?.let {
                it.paused = paused
                it.speed = speed
                it.scale = scale.toInt()
                it.applyControls(seek)
            }
        }
    }

    @ReactMethod fun boost(tag: Double, promise: Promise) {
        app.runOnUiQueueThread {
            val current = session?.takeIf { it.id == tag.toInt() }
            if (current == null) {
                promise.resolve(false)
                return@runOnUiQueueThread
            }
            val requested = SiarrAudioOutput.mpvAudio(app, current.channels, current.codec)
            worker.execute {
                val next = if (current.plan.stereo && requested.encoded) current.plan.copy(boost = requested.boost) else requested
                val updated = current.handle != 0L && current.plan.copy(boost = next.boost) == next &&
                    SiarrMpvBridge.boost(current.handle, next.boost)
                if (updated) current.plan = next
                promise.resolve(updated)
            }
        }
    }

    @ReactMethod fun sample(tag: Double, promise: Promise) {
        app.runOnUiQueueThread {
            val current = session
            if (current == null || current.id != tag.toInt()) {
                promise.resolve(null)
                return@runOnUiQueueThread
            }
            val held = current.paused || current.background || current.interrupted
            worker.execute {
                if (current.failed) promise.resolve(null)
                else {
                    val sample = Arguments.createArray()
                    if (current.handle != 0L) {
                        SiarrMpvBridge.sample(current.handle).forEach { sample.pushDouble(it) }
                        sample.pushDouble(if (held) 1.0 else 0.0)
                        sample.pushDouble(current.plan.boost.toDouble())
                        sample.pushDouble(current.plan.passthrough.toDouble())
                    }
                    promise.resolve(sample)
                }
            }
        }
    }

    @ReactMethod fun release(tag: Double) {
        app.runOnUiQueueThread { session?.takeIf { it.id == tag.toInt() }?.close() }
    }

    override fun onHostPause() { session?.let { it.background = true; it.applyControls() } }
    override fun onHostResume() { session?.let { it.background = false; it.applyControls() } }
    override fun onHostDestroy() { session?.close() }
    override fun invalidate() {
        app.removeLifecycleEventListener(this)
        app.runOnUiQueueThread { session?.close(); worker.shutdown() }
        super.invalidate()
    }
}
