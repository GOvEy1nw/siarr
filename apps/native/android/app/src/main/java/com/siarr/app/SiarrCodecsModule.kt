package com.siarr.app

import android.content.pm.ActivityInfo
import android.graphics.Color
import android.graphics.Typeface
import android.view.ViewTreeObserver
import android.media.AudioFormat
import android.media.MediaCodecInfo.CodecProfileLevel
import android.os.Build
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Looper
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.util.Util
import androidx.media3.decoder.ffmpeg.FfmpegAudioRenderer
import androidx.media3.decoder.ffmpeg.FfmpegLibrary
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.Renderer
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.PlayerView
import androidx.media3.ui.SubtitleView
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.util.Locale

class SiarrCodecsModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName(): String = "SiarrCodecs"

  override fun getConstants() = mutableMapOf<String, Any>(
    "versionName" to BuildConfig.VERSION_NAME,
    "versionCode" to BuildConfig.VERSION_CODE,
    "applicationId" to BuildConfig.APPLICATION_ID
  )

  @ReactMethod
  fun playbackKeys(mode: String?) {
    reactApplicationContext.runOnUiQueueThread {
      (reactApplicationContext.currentActivity as? MainActivity)?.playbackKeys = mode
    }
  }

  @ReactMethod
  fun componentNotice(id: String, promise: Promise) {
    val path = when (id) {
      "audio" -> "siarr-audio/NOTICE.txt"
      "av1" -> "siarr-av1/NOTICE.txt"
      "ass" -> "siarr-ass/NOTICE.txt"
      "hdr" -> "siarr-hdr-notices.txt"
      "ffmpeg" -> "siarr-audio/LICENSE.md"
      "apache" -> "siarr-audio/LICENSE-APACHE-2.0.txt"
      "lgpl" -> "siarr-audio/COPYING.LGPLv2.1"
      "gpl" -> "siarr-audio/LICENSE-PERSONAL-GPL-2.0.txt"
      else -> return promise.resolve(null)
    }
    val text = runCatching {
      reactApplicationContext.assets.open(path).bufferedReader().use { it.readText() }
    }.getOrNull()
    promise.resolve(text)
  }

  private fun withPlayer(tag: Double, promise: Promise, action: (PlayerView, ExoPlayer) -> Any?) {
    val id = tag.toInt()
    if (!tag.isFinite() || id <= 0 || id.toDouble() != tag) {
      promise.resolve(null)
      return
    }
    val context = reactApplicationContext
    context.runOnUiQueueThread {
      val snapshot = runCatching {
        val manager = UIManagerHelper.getUIManagerForReactTag(context, id)
          ?: return@runCatching null
        val host = manager.resolveView(id) ?: return@runCatching null
        if (!host.isAttachedToWindow) return@runCatching null
        // Same scoped subtree lookup as ASS; never pick a global or ambiguous player.
        val candidates = mutableListOf<PlayerView>()
        fun collect(view: View) {
          if (candidates.size > 1) return
          if (view is PlayerView) { candidates.add(view); return }
          if (view is ViewGroup) for (i in 0 until view.childCount) collect(view.getChildAt(i))
        }
        collect(host)
        val view = candidates.singleOrNull() ?: return@runCatching null
        val player = view.player as? ExoPlayer ?: return@runCatching null
        if (!view.isAttachedToWindow || player.applicationLooper != Looper.myLooper() ||
          player.isReleased || player.currentMediaItem == null) return@runCatching null
        action(view, player)
      }.getOrNull()
      promise.resolve(snapshot)
    }
  }

  @ReactMethod
  fun centreBoost(tag: Double, db: Double, promise: Promise) = withPlayer(tag, promise) { _, player ->
    val format = player.audioFormat ?: return@withPlayer null
    if (format.channelCount < 6) return@withPlayer "stereo"
    val decoders = (0 until player.rendererCount).mapNotNull { player.getRenderer(it) as? FfmpegAudioRenderer }
    if (decoders.isEmpty()) return@withPlayer null
    val boost = db.toInt().coerceIn(0, 12)
    val active = decoders.any { it.state != Renderer.STATE_DISABLED }
    val dolby = format.sampleMimeType in listOf("audio/ac3", "audio/eac3", "audio/eac3-joc")
    // A passthrough stream must be selected again to start or stop decoding Dolby audio.
    if ((!active && boost > 0) || (active && dolby && boost == 0)) return@withPlayer "restart"
    decoders.forEach { it.setCentreBoostDb(boost) }
    "updated"
  }

  private val hardwareDecoders by lazy {
    if (Build.VERSION.SDK_INT < 29) emptySet() else runCatching {
      MediaCodecList(MediaCodecList.ALL_CODECS).codecInfos
        .filter { !it.isEncoder && it.isHardwareAccelerated }.map { it.name }.toSet()
    }.getOrDefault(emptySet())
  }

  // AAC surround and stereo can be assigned to different renderers. The video
  // wrapper's indexed audio picker only exposes groups on the first renderer.
  @ReactMethod
  fun liveFormat(tag: Double, promise: Promise) = withPlayer(tag, promise) { _, player ->
    fun layout(format: Format) = when (format.channelCount) {
      2 -> "Stereo"
      6 -> "5.1"
      8 -> "7.1"
      else -> null
    }
    val result = Arguments.createMap()
    player.videoFormat?.let { video ->
      if (video.height > 0) result.putInt("height", video.height)
      if (video.frameRate.isFinite() && video.frameRate >= 1) result.putInt("fps", video.frameRate.toInt())
    }
    player.audioFormat?.let { layout(it) }?.let { result.putString("layout", it) }
    val tracks = Arguments.createArray()
    // Reading WritableNativeArray.size() during construction caches a partial snapshot.
    var position = 0
    for (group in player.currentTracks.groups) {
      if (group.type != C.TRACK_TYPE_AUDIO) continue
      for (index in 0 until group.length) {
        if (!group.isTrackSupported(index)) continue
        val format = group.getTrackFormat(index)
        val language = format.language?.takeUnless { it.isBlank() || it == "und" }
          ?.let { Locale.forLanguageTag(it).displayLanguage }?.takeIf { it.isNotBlank() }
        val title = language ?: format.label?.takeIf { it.isNotBlank() } ?: "Track ${position + 1}"
        tracks.pushMap(Arguments.createMap().apply {
          putInt("index", position++)
          putInt("group", System.identityHashCode(group.mediaTrackGroup))
          putInt("track", index)
          putString("label", listOfNotNull(title, layout(format)).joinToString(" · "))
          putBoolean("selected", group.isTrackSelected(index))
        })
      }
    }
    result.putArray("tracks", tracks)
    result
  }

  // Jellyfin stream indices include audio, video and external files. Match
  // embedded image subtitle streams in file order, then pin the actual Media3 group.
  @ReactMethod
  fun imageSubtitle(tag: Double, ordinal: Double, count: Double, opacity: Double, kind: String?, promise: Promise) =
    withPlayer(tag, promise) { view, player ->
      val mime = imageSubtitleMimeFor(kind) ?: return@withPlayer false
      val captions = view.subtitleView ?: return@withPlayer false
      val images = mutableListOf<TrackSelectionOverride>()
      for (group in player.currentTracks.groups) {
        if (group.type != C.TRACK_TYPE_TEXT) continue
        for (i in 0 until group.length) {
          val format = group.getTrackFormat(i)
          // Media3 can parse subtitles during extraction and carry the original MIME in codecs.
          if (format.sampleMimeType == mime || format.codecs == mime) {
            if (!group.isTrackSupported(i)) return@withPlayer false
            images.add(TrackSelectionOverride(group.mediaTrackGroup, i))
          }
        }
      }
      if (images.size != count.toInt()) return@withPlayer false
      val selected = images.getOrNull(ordinal.toInt()) ?: return@withPlayer false
      captions.alpha = opacity.toFloat().coerceIn(10f, 100f) / 100f
      player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
        .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
        .setOverrideForType(selected)
        .build()
      true
    }

  // Track groups can be split across decoders. Neither their position nor the
  // Jellyfin stream index identifies the audio group inside a container file.
  @ReactMethod
  fun selectFileAudio(tag: Double, codec: String, language: String, channels: Double, count: Double,
                      apply: Boolean, promise: Promise) = withPlayer(tag, promise) { _, player ->
    val mimes = audioMimesFor(codec)
    if (mimes.isEmpty()) return@withPlayer null
    val expected = language.takeUnless { it.isBlank() || it.equals("und", ignoreCase = true) }
      ?.let { Util.normalizeLanguageCode(it) }
    val targetChannels = channels.toInt()
    val flexibleChannels = mimes.any {
      it == MimeTypes.AUDIO_DTS || it == MimeTypes.AUDIO_DTS_HD || it == MimeTypes.AUDIO_DTS_EXPRESS ||
        it == MimeTypes.AUDIO_DTS_X || it == MimeTypes.AUDIO_TRUEHD || it == "audio/mlp"
    }
    fun matchesLanguage(format: Format): Boolean {
      val actual = format.language?.takeUnless { it.isBlank() || it.equals("und", ignoreCase = true) }
        ?.let { Util.normalizeLanguageCode(it) }
      return actual == expected
    }
    fun matches(format: Format) = format.sampleMimeType in mimes &&
      (format.channelCount == targetChannels || (flexibleChannels && format.channelCount <= 0)) &&
      matchesLanguage(format)
    val groups = player.currentTracks.groups.filter { it.type == C.TRACK_TYPE_AUDIO }
    if (groups.sumOf { it.length } != count.toInt()) return@withPlayer null
    val (group, index) = groups.flatMap { group ->
      (0 until group.length).filter { matches(group.getTrackFormat(it)) }.map { group to it }
    }.singleOrNull() ?: return@withPlayer null
    if (!group.isTrackSupported(index)) return@withPlayer null
    if (group.isTrackSelected(index) && player.audioFormat?.let {
        it.sampleMimeType in mimes && (it.channelCount == targetChannels || (flexibleChannels && it.channelCount <= 0))
      } == true) return@withPlayer "selected"
    if (apply) {
      player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
        .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
        .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, index))
        .build()
    }
    "pending"
  }

  @ReactMethod
  fun selectLiveAudio(tag: Double, id: Double, track: Double, promise: Promise) = withPlayer(tag, promise) { _, player ->
    // A retune can replace all the groups while the dialog is open.
    val group = player.currentTracks.groups.singleOrNull {
      it.type == C.TRACK_TYPE_AUDIO && System.identityHashCode(it.mediaTrackGroup).toDouble() == id
    } ?: return@withPlayer false
    val index = track.toInt()
    if (index !in 0 until group.length || !group.isTrackSupported(index)) return@withPlayer false
    player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
      .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, index))
      .build()
    true
  }

  // Observe the active AudioTrack, not the source codec or receiver capabilities.
  // A Dolby source may be decoded to PCM, and AAC may be converted to AC-3.
  @ReactMethod
  fun observePlaybackSpeed(tag: Double, subscription: Double, promise: Promise) = withPlayer(tag, promise) { _, player ->
    val metrics = SiarrSubtitlePlugin.metricsFor(player) ?: return@withPlayer false
    val context = reactApplicationContext
    val event = "SiarrPlaybackSpeed:" + subscription.toLong()
    val notify: (Int) -> Unit = { encoding ->
      if (context.hasActiveReactInstance()) context.emitDeviceEvent(event, Util.isEncodingLinearPcm(encoding))
    }
    metrics.onOutputEncoding = notify
    metrics.audioOutput?.let { notify(it.encoding) }
    true
  }

  @ReactMethod
  fun playbackStats(tag: Double, promise: Promise) {
    // Resolve codec capabilities on the native modules queue before the UI snapshot.
    val hardware = hardwareDecoders
    withPlayer(tag, promise) { view, player -> snapshot(view, player, hardware) }
  }

  @ReactMethod
  fun deviceStats(tag: Double, promise: Promise) {
    reactApplicationContext.runOnUiQueueThread {
      val stats = Arguments.createMap()
      val view = runCatching {
        UIManagerHelper.getUIManagerForReactTag(reactApplicationContext, tag.toInt())?.resolveView(tag.toInt())
      }.getOrNull()
      view?.display?.mode?.let { mode ->
        if (mode.physicalWidth > 0 && mode.physicalHeight > 0 &&
          mode.refreshRate.isFinite() && mode.refreshRate > 0) {
          val hz = String.format(Locale.ROOT, "%.2f", mode.refreshRate).trimEnd('0').trimEnd('.')
          stats.putString("display", "${mode.physicalWidth} × ${mode.physicalHeight} · $hz Hz (id=${mode.modeId})")
        }
      }
      val runtime = Runtime.getRuntime()
      val allocated = runtime.totalMemory()
      val used = (allocated - runtime.freeMemory()).coerceAtLeast(0)
      stats.putString("heap", String.format(Locale.ROOT, "%.1f / %.1f MB",
        used / 1048576.0, allocated / 1048576.0))
      promise.resolve(stats)
    }
  }

  private fun snapshot(view: PlayerView, player: ExoPlayer, hardware: Set<String>): com.facebook.react.bridge.WritableMap {
    val stats = Arguments.createMap()
    SiarrSubtitlePlugin.metricsFor(player)?.let { metrics ->
      fun label(name: String) = if (name in hardware) "$name (HW)" else name
      metrics.videoDecoder?.let { stats.putString("videoDecoder", label(it)) }
      metrics.audioDecoder?.let { stats.putString("audioDecoder", label(it)) }
      metrics.estimateBps?.let { stats.putDouble("estimateBps", it.toDouble()) }
      metrics.transferBps?.let { stats.putDouble("transferBps", it) }
      metrics.audioOutput?.let { output ->
        val encoding = when (output.encoding) {
          AudioFormat.ENCODING_AC3 -> "AC-3"
          AudioFormat.ENCODING_E_AC3 -> "E-AC-3"
          AudioFormat.ENCODING_E_AC3_JOC -> "E-AC-3 JOC"
          AudioFormat.ENCODING_DTS -> "DTS"
          AudioFormat.ENCODING_DTS_HD -> "DTS-HD"
          AudioFormat.ENCODING_DOLBY_TRUEHD -> "TrueHD"
          AudioFormat.ENCODING_PCM_16BIT -> "PCM 16-bit"
          AudioFormat.ENCODING_PCM_FLOAT -> "PCM float"
          else -> "Encoding " + output.encoding
        }
        val channels = when (output.channelConfig) {
          AudioFormat.CHANNEL_OUT_STEREO -> "stereo"
          AudioFormat.CHANNEL_OUT_5POINT1 -> "5.1"
          AudioFormat.CHANNEL_OUT_7POINT1_SURROUND -> "7.1"
          else -> Integer.bitCount(output.channelConfig).toString() + " ch"
        }
        stats.putString("audioOutput", "$encoding · $channels · " + output.sampleRate + " Hz")
        stats.putInt("audioEncoding", output.encoding)
      }
    }
    view.display?.mode?.let { mode ->
      if (mode.physicalWidth > 0 && mode.physicalHeight > 0 &&
        mode.refreshRate.isFinite() && mode.refreshRate > 0) {
        val hz = String.format(Locale.ROOT, "%.2f", mode.refreshRate).trimEnd('0').trimEnd('.')
        stats.putString("display", "${mode.physicalWidth} × ${mode.physicalHeight} · $hz Hz (id=${mode.modeId})")
      }
    }
    player.videoDecoderCounters?.let { counters ->
      counters.ensureUpdated()
      stats.putInt("rendered", counters.renderedOutputBufferCount)
      stats.putInt("dropped", counters.droppedBufferCount)
    }
    val runtime = Runtime.getRuntime()
    val allocated = runtime.totalMemory()
    val used = (allocated - runtime.freeMemory()).coerceAtLeast(0)
    stats.putString("heap", String.format(Locale.ROOT, "%.1f / %.1f MB",
      used / 1048576.0, allocated / 1048576.0))
    player.videoFormat?.let { stats.putString("video", diagnosticFormat(it, true)) }
    player.audioFormat?.let { stats.putString("audio", diagnosticFormat(it, false)) }
    val buffered = player.totalBufferedDuration
    if (buffered >= 0) stats.putDouble("bufferMs", buffered.toDouble())
    val trackList = Arguments.createArray()
    for (group in player.currentTracks.groups) {
      val type = when (group.type) {
        C.TRACK_TYPE_VIDEO -> "VIDEO"
        C.TRACK_TYPE_AUDIO -> "AUDIO"
        C.TRACK_TYPE_TEXT -> "TEXT"
        else -> continue
      }
      for (i in 0 until group.length) {
        val format = group.getTrackFormat(i)
        val support = when (group.getTrackSupport(i)) {
          C.FORMAT_HANDLED -> "HANDLED"
          C.FORMAT_EXCEEDS_CAPABILITIES -> "EXCEEDS_CAPABILITIES"
          C.FORMAT_UNSUPPORTED_DRM -> "UNSUPPORTED_DRM"
          C.FORMAT_UNSUPPORTED_SUBTYPE -> "UNSUPPORTED_SUBTYPE"
          else -> "UNSUPPORTED_TYPE"
        }
        val labels = Arguments.createArray()
        format.label?.takeIf { it.isNotBlank() }?.let { labels.pushString(it) }
        format.language?.takeIf { it.isNotBlank() && it != "und" }?.let { labels.pushString(it.uppercase(Locale.ROOT)) }
        trackList.pushMap(Arguments.createMap().apply {
          putString("id", format.id ?: i.toString())
          putString("type", type)
          putString("codec", format.codecs ?: format.sampleMimeType ?: "-")
          putString("supported", support)
          putBoolean("selected", group.isTrackSelected(i))
          putArray("labels", labels)
        })
      }
    }
    if (trackList.size() > 0) stats.putArray("tracks", trackList)
    return stats
  }

  private fun diagnosticFormat(format: Format, video: Boolean): String {
    // Only fixed codec labels and numeric format fields; no IDs, labels, URLs or metadata.
    val codec = when (format.sampleMimeType) {
      "video/avc" -> "H.264"
      "video/hevc" -> "HEVC"
      "video/av01" -> "AV1"
      "video/dolby-vision" -> "Dolby Vision"
      "video/x-vnd.on2.vp9" -> "VP9"
      "video/x-vnd.on2.vp8" -> "VP8"
      "video/mpeg2", "video/mpeg" -> "MPEG-2"
      "video/mp4v-es" -> "MPEG-4"
      "video/wvc1" -> "VC-1"
      "video/3gpp" -> "H.263"
      "audio/mp4a-latm" -> "AAC"
      "audio/ac3" -> "AC-3"
      "audio/eac3", "audio/eac3-joc" -> "E-AC-3"
      "audio/ac4" -> "AC-4"
      "audio/vnd.dts" -> "DTS"
      "audio/vnd.dts.hd" -> "DTS-HD"
      "audio/vnd.dts.uhd", "audio/vnd.dts.uhd;profile=p2" -> "DTS:X"
      "audio/true-hd" -> "TrueHD"
      "audio/mlp" -> "MLP"
      "audio/opus" -> "Opus"
      "audio/vorbis" -> "Vorbis"
      "audio/flac" -> "FLAC"
      "audio/alac" -> "ALAC"
      "audio/raw" -> "PCM"
      "audio/g711-alaw" -> "PCM A-law"
      "audio/g711-mlaw" -> "PCM μ-law"
      "audio/mpeg", "audio/mpeg-L1", "audio/mpeg-L2" -> "MPEG Audio"
      else -> if (video) "Video" else "Audio"
    }
    val parts = mutableListOf(codec)
    if (video) {
      if (format.width > 0 && format.height > 0) parts.add("${format.width} × ${format.height}")
    } else {
      if (format.channelCount > 0) parts.add("${format.channelCount} ch")
      if (format.sampleRate > 0) parts.add("${format.sampleRate} Hz")
    }
    return parts.joinToString(" · ")
  }

  @ReactMethod
  fun audioCapabilities(promise: Promise) {
    // Inspect the system route independently of the user's forced output preference.
    val route = SiarrAudioOutput.detectRoute(reactApplicationContext, "auto")
    val result = Arguments.createMap()
    result.putBoolean("systemAc3", route.ac3)
    result.putBoolean("localAc3", runCatching {
      FfmpegLibrary.supportsFormat(MimeTypes.AUDIO_AAC) && FfmpegLibrary.supportsAc3Encoding()
    }.getOrDefault(false))
    promise.resolve(result)
  }

  @ReactMethod
  fun canPassAc3(promise: Promise) {
    promise.resolve(SiarrAudioOutput.canPassAc3(reactApplicationContext))
  }

  @ReactMethod
  fun canPassEac3(promise: Promise) {
    promise.resolve(SiarrAudioOutput.canPassEac3(reactApplicationContext))
  }

  @ReactMethod
  fun configureAudio(mode: String, boost: Double, rate: Boolean, resolution: Boolean, av1: String, decoder: String, promise: Promise) {
    SiarrAudioOutput.av1Mode = when {
      av1 != "fallback" -> "system"
      SiarrAudioOutput.dav1dAvailable() -> av1
      else -> "system"
    }
    val available = SiarrAudioOutput.configure(mode, boost.toInt(), decoder)
    val direct = Arguments.createArray()
    if (available) {
      for ((codec, mime) in mapOf(
        "dts" to MimeTypes.AUDIO_DTS, "dca" to MimeTypes.AUDIO_DTS,
        "truehd" to MimeTypes.AUDIO_TRUEHD, "mlp" to MimeTypes.AUDIO_TRUEHD,
        "flac" to MimeTypes.AUDIO_FLAC, "alac" to MimeTypes.AUDIO_ALAC,
        "opus" to MimeTypes.AUDIO_OPUS, "vorbis" to MimeTypes.AUDIO_VORBIS,
        "mp3" to MimeTypes.AUDIO_MPEG, "mp2" to MimeTypes.AUDIO_MPEG_L2,
        "aac_latm" to MimeTypes.AUDIO_AAC,
        "pcm_alaw" to MimeTypes.AUDIO_ALAW, "pcm_mulaw" to MimeTypes.AUDIO_MLAW
      )) {
        if (runCatching { FfmpegLibrary.supportsFormat(mime) }.getOrDefault(false)) direct.pushString(codec)
      }
      // Media3 decodes uncompressed PCM natively alongside FFmpeg codecs.
      for (pcm in listOf("pcm_s16le", "pcm_s20le", "pcm_s24le")) direct.pushString(pcm)
    }
    reactApplicationContext.runOnUiQueueThread {
      SiarrDisplay.configure(reactApplicationContext.currentActivity?.window, rate, resolution)
      promise.resolve(if (available) direct else false)
    }
  }

  // Media3 has no public outline width setter. Match the personal TV player,
  // retaining the library default if a different version changes its canvas.
  private fun outline(captions: SubtitleView, width: Float): (() -> Unit)? = runCatching {
    val canvas = captions.getChildAt(0)
    val painters = canvas.javaClass.getDeclaredField("painters").apply { isAccessible = true }
      .get(canvas) as List<*>
    val field = Class.forName("androidx.media3.ui.SubtitlePainter").getDeclaredField("outlineWidth")
      .apply { isAccessible = true }
    // Painters are allocated lazily as cues arrive. No reflection on steady-state frames.
    var previous: Any? = null
    var failed = false
    val update: () -> Unit = {
      if (!failed && previous !== painters.lastOrNull()) {
        try {
          for (painter in painters) field.setFloat(painter, width)
          previous = painters.lastOrNull()
        } catch (_: Exception) {
          failed = true
        }
      }
    }
    update
  }.getOrNull()

  @ReactMethod
  fun subtitlePreview(tag: Double, hdr: Boolean, promise: Promise) {
    val context = reactApplicationContext
    context.runOnUiQueueThread {
      val supported = runCatching {
        if (Build.VERSION.SDK_INT < 26) return@runCatching false
        val id = tag.toInt()
        val panel = UIManagerHelper.getUIManagerForReactTag(context, id)?.resolveView(id)
          ?: return@runCatching false
        val slot = androidx.media3.ui.R.id.exo_subtitles
        (panel.getTag(slot) as? View.OnAttachStateChangeListener)?.onViewDetachedFromWindow(panel)
        if (!panel.isAttachedToWindow || panel.display?.isHdr != true) return@runCatching false
        // The editor lives in a React Native modal. Keep the preview mode on
        // that dialog, never on the activity behind it or the video surface.
        val root = panel.rootView
        val activity = context.currentActivity ?: return@runCatching true
        val params = root.layoutParams as? WindowManager.LayoutParams ?: return@runCatching true
        if (hdr && root !== activity.window.decorView && params.colorMode != ActivityInfo.COLOR_MODE_HDR) {
          val previous = params.colorMode
          fun mode(value: Int) {
            params.colorMode = value
            if (root.isAttachedToWindow) runCatching { activity.windowManager.updateViewLayout(root, params) }
          }
          val restore = object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(v: View) = Unit
            override fun onViewDetachedFromWindow(v: View) {
              v.removeOnAttachStateChangeListener(this)
              v.setTag(slot, null)
              mode(previous)
            }
          }
          panel.setTag(slot, restore)
          panel.addOnAttachStateChangeListener(restore)
          mode(ActivityInfo.COLOR_MODE_HDR)
        }
        true
      }.getOrDefault(false)
      promise.resolve(supported)
    }
  }

  private fun withCaptions(tag: Double, action: (View, SubtitleView) -> Unit) {
    val context = reactApplicationContext
    context.runOnUiQueueThread {
      val id = tag.toInt()
      val manager = UIManagerHelper.getUIManagerForReactTag(context, id) ?: return@runOnUiQueueThread
      val host = runCatching { manager.resolveView(id) }.getOrNull() ?: return@runOnUiQueueThread
      val captions = host.findViewById<SubtitleView>(androidx.media3.ui.R.id.exo_subtitles)
        ?: return@runOnUiQueueThread
      action(host, captions)
    }
  }

  @ReactMethod
  fun captionControls(tag: Double, compact: Boolean, seeking: Boolean) {
    withCaptions(tag) { _, captions ->
      // Bitmap cues use coordinates on the original video plane. Scale the
      // whole plane from the top centre rather than changing the picture.
      captions.visibility = if (seeking) View.INVISIBLE else View.VISIBLE
      val scale = if (compact) 0.7f else 1f
      captions.pivotY = 0f
      captions.pivotX = captions.width / 2f
      captions.animate().scaleX(scale).scaleY(scale).setDuration(180).start()
    }
  }

  // Scope styling to the current VOD surface. The player may already have unmounted.
  @ReactMethod
  fun styleSubtitles(
    tag: Double, size: Double, padding: Double, text: Double, background: Double,
    edge: String, edgeColour: Double, bold: Boolean, italic: Boolean, backgroundStyle: String, outlineWidth: Double
  ) {
    withCaptions(tag) { host, captions ->
      val edgeType = when (edge) {
        "Outline" -> CaptionStyleCompat.EDGE_TYPE_OUTLINE
        "Shadow" -> CaptionStyleCompat.EDGE_TYPE_DROP_SHADOW
        else -> CaptionStyleCompat.EDGE_TYPE_NONE
      }
      val font = (if (bold) Typeface.BOLD else 0) or (if (italic) Typeface.ITALIC else 0)
      val colour = background.toLong().toInt()
      captions.setApplyEmbeddedStyles(false)
      captions.setStyle(CaptionStyleCompat(
        text.toLong().toInt(), if (backgroundStyle == "Wrap") colour else Color.TRANSPARENT,
        if (backgroundStyle == "Boxed") colour else Color.TRANSPARENT,
        edgeType, edgeColour.toLong().toInt(), Typeface.defaultFromStyle(font)
      ))
      captions.setFixedTextSize(TypedValue.COMPLEX_UNIT_PX, size.toFloat())
      captions.setBottomPaddingFraction(0f)
      // Media3 zooms the entire PlayerView content frame, including its subtitle child.
      // Measure from the visible player host, even if a cropped frame extends off screen.
      val slot = androidx.media3.ui.R.id.exo_subtitles
      (captions.getTag(slot) as? View.OnAttachStateChangeListener)?.onViewDetachedFromWindow(captions)
      val updateOutline = if (edge == "Outline")
        outline(captions, outlineWidth.toFloat().coerceIn(.5f, 16f) * captions.resources.displayMetrics.density)
      else null
      fun position() {
        if (host.height <= 0 || captions.height <= 0) return
        val frame = IntArray(2)
        val viewport = IntArray(2)
        host.getLocationInWindow(viewport)
        captions.getLocationInWindow(frame)
        val x = frame[0] - viewport[0]
        val y = frame[1] - viewport[1]
        val bottom = y + captions.height - host.height
        val top = maxOf(0, -y)
        val inset = (padding.toInt() + bottom).coerceIn(0, maxOf(0, captions.height - top - (size * 2.6).toInt()))
        captions.setPadding(maxOf(0, -x), top, maxOf(0, x + captions.width - host.width), inset)
      }
      val listener = View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> position() }
      val draw = updateOutline?.let { apply -> ViewTreeObserver.OnPreDrawListener { apply(); true } }
      val lifecycle = object : View.OnAttachStateChangeListener {
        override fun onViewAttachedToWindow(v: View) {
          if (draw != null) v.viewTreeObserver.addOnPreDrawListener(draw)
        }

        override fun onViewDetachedFromWindow(v: View) {
          if (draw != null && v.viewTreeObserver.isAlive) v.viewTreeObserver.removeOnPreDrawListener(draw)
          v.removeOnLayoutChangeListener(listener)
          v.removeOnAttachStateChangeListener(this)
          v.setTag(slot, null)
        }
      }
      captions.setTag(slot, lifecycle)
      captions.addOnLayoutChangeListener(listener)
      captions.addOnAttachStateChangeListener(lifecycle)
      if (captions.isAttachedToWindow) lifecycle.onViewAttachedToWindow(captions)
      position()
    }
  }

  @ReactMethod
  fun setSubtitleDelay(label: String, milliseconds: Double, promise: Promise) {
    reactApplicationContext.runOnUiQueueThread {
      val applied = runCatching {
        SiarrSubtitlePlugin.setDelay(label, (milliseconds * 1000).toLong())
      }.getOrDefault(false)
      promise.resolve(applied)
    }
  }

  @ReactMethod
  fun supports(
    codec: String,
    width: Double,
    height: Double,
    fps: Double,
    bitDepth: Double,
    hdr: String?,
    dvLevel: Double,
    overrideDisplay: Boolean,
    requireDvConverter: Boolean,
    hardwareOnly: Boolean,
    promise: Promise,
  ) {
    if (hardwareOnly && Build.VERSION.SDK_INT < 29) return promise.resolve(false)
    val normalizedCodec = codec.lowercase(Locale.ROOT)
    val dolby = dolbyVisionProfileFor(hdr, Build.VERSION.SDK_INT)
    if (dolby != null) {
      val validCodec = (hdr == "DV10" && normalizedCodec == "av1") || (hdr != "DV10" && normalizedCodec == "hevc")
      if (!validCodec || bitDepth != 10.0 || dvLevel !in 1.0..12.0 || dvLevel % 1.0 != 0.0) {
        return promise.resolve(false)
      }
    }
    val mimeType = videoMimeFor(normalizedCodec, dolby != null) ?: run {
      promise.resolve(false)
      return
    }
    if (!isDimension(width) || !isDimension(height) || !fps.isFinite() || fps <= 0 ||
      (bitDepth != 8.0 && bitDepth != 10.0)) {
      promise.resolve(false)
      return
    }

    val requireHwAv1 = mimeType == MediaFormat.MIMETYPE_VIDEO_AV1 && SiarrAudioOutput.av1Mode == "system"
    val codecs = try {
      MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
    } catch (_: RuntimeException) {
      emptyArray()
    }
    // Native Dolby Vision Profile 7 (dual-layer EL) requires multi-instance HEVC decoding.
    val multiInstanceHevc = hdr != "DV7" || codecs.any { info ->
      !info.isEncoder && info.supportedTypes.any { it.equals(MediaFormat.MIMETYPE_VIDEO_HEVC, ignoreCase = true) } &&
        runCatching { info.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_HEVC).maxSupportedInstances > 1 }.getOrDefault(false)
    }
    val fireTvHi10P = normalizedCodec == "h264" && bitDepth == 10.0 && hdr == null && !hardwareOnly &&
      Build.MODEL in HI10P_FIRE_TV_MODELS && width <= 4096 && height <= 2160 && fps <= 60

    val supported = fireTvHi10P || (multiInstanceHevc && codecs.any { info ->
      try {
        if (info.isEncoder) return@any false
        if ((hardwareOnly || hdr != null || requireHwAv1) && Build.VERSION.SDK_INT >= 29 && !info.isHardwareAccelerated) {
          return@any false
        }
        val type = info.supportedTypes.firstOrNull {
          it.equals(mimeType, ignoreCase = true)
        } ?: return@any false
        val capabilities = info.getCapabilitiesForType(type)
        val video = capabilities.videoCapabilities ?: return@any false
        val profileOk = if (dolby != null) {
          capabilities.profileLevels.any { it.profile == dolby && it.level >= (1 shl (dvLevel.toInt() - 1)) }
        } else if (capabilities.profileLevels.isEmpty() && hdr == null && bitDepth == 8.0 &&
            mimeType in FLEXIBLE_PROFILE_VIDEO_MIMES) {
          true
        } else {
          capabilities.profileLevels.any { supportsVideoProfile(mimeType, it.profile, bitDepth.toInt(), hdr) }
        }
        profileOk && video.areSizeAndRateSupported(width.toInt(), height.toInt(), fps)
      } catch (_: RuntimeException) {
        // A broken vendor entry must not hide another usable decoder.
        false
      }
    })
    val softwareAv1 = mimeType == MediaFormat.MIMETYPE_VIDEO_AV1 && !hardwareOnly &&
      SiarrAudioOutput.av1Mode == "fallback" && SiarrAudioOutput.dav1dAvailable() &&
      (hdr == null || hdr == "HDR10" || hdr == "HDR10Plus" || hdr == "HLG")
    if (hdr != null) {
      if ((!supported && !softwareAv1) || requireDvConverter && !SiarrDolbyVision.available) return promise.resolve(false)
      val context = reactApplicationContext
      context.runOnUiQueueThread {
        val verified = runCatching {
          val display = context.currentActivity?.window?.decorView?.display ?: return@runCatching false
          overrideDisplay || SiarrDisplay.supportsHdr(display, hdr)
        }.getOrDefault(false)
        if (verified) promise.resolve(hdr) else promise.resolve(false)
      }
      return
    }
    promise.resolve(supported || softwareAv1)
  }

  private fun isDimension(value: Double): Boolean =
    value.isFinite() && value >= 1 && value <= Int.MAX_VALUE.toDouble() && value % 1.0 == 0.0

  private companion object {
    val HI10P_FIRE_TV_MODELS = setOf("AFTMA08C15", "AFTKRT", "AFTKA", "AFTKM", "AFTMM")
    val FLEXIBLE_PROFILE_VIDEO_MIMES = setOf(
      MediaFormat.MIMETYPE_VIDEO_VP8,
      MediaFormat.MIMETYPE_VIDEO_VP9,
      MediaFormat.MIMETYPE_VIDEO_MPEG2,
      MediaFormat.MIMETYPE_VIDEO_MPEG4,
      MimeTypes.VIDEO_VC1,
    )
  }
}

internal fun imageSubtitleMimeFor(kind: String?): String? = when (kind?.lowercase(Locale.ROOT)) {
  null, "", "pgs" -> MimeTypes.APPLICATION_PGS
  "vobsub", "dvdsub", "idx" -> MimeTypes.APPLICATION_VOBSUB
  "dvbsub" -> MimeTypes.APPLICATION_DVBSUBS
  else -> null
}

internal fun audioMimesFor(codec: String): Set<String> = when (codec.lowercase(Locale.ROOT)) {
  "aac", "aac_latm" -> setOf(MimeTypes.AUDIO_AAC)
  "ac3" -> setOf(MimeTypes.AUDIO_AC3)
  "eac3" -> setOf(MimeTypes.AUDIO_E_AC3, MimeTypes.AUDIO_E_AC3_JOC)
  "dts", "dca" -> setOf(
    MimeTypes.AUDIO_DTS,
    MimeTypes.AUDIO_DTS_HD,
    MimeTypes.AUDIO_DTS_EXPRESS,
    MimeTypes.AUDIO_DTS_X,
  )
  "truehd", "mlp" -> setOf(MimeTypes.AUDIO_TRUEHD, "audio/mlp")
  "flac" -> setOf(MimeTypes.AUDIO_FLAC)
  "alac" -> setOf(MimeTypes.AUDIO_ALAC)
  "opus" -> setOf(MimeTypes.AUDIO_OPUS)
  "vorbis" -> setOf(MimeTypes.AUDIO_VORBIS)
  "mp3", "mp2" -> setOf(MimeTypes.AUDIO_MPEG, MimeTypes.AUDIO_MPEG_L1, MimeTypes.AUDIO_MPEG_L2)
  "pcm_s16le", "pcm_s20le", "pcm_s24le", "pcm_s32le" -> setOf(MimeTypes.AUDIO_RAW)
  "pcm_alaw" -> setOf(MimeTypes.AUDIO_ALAW)
  "pcm_mulaw" -> setOf(MimeTypes.AUDIO_MLAW)
  else -> emptySet()
}

internal fun dolbyVisionProfileFor(hdr: String?, sdkInt: Int = Build.VERSION.SDK_INT): Int? = when (hdr) {
  "DV5" -> CodecProfileLevel.DolbyVisionProfileDvheStn
  "DV7" -> CodecProfileLevel.DolbyVisionProfileDvheDtb
  "DV8" -> CodecProfileLevel.DolbyVisionProfileDvheSt
  "DV10" -> if (sdkInt >= 30) CodecProfileLevel.DolbyVisionProfileDvav110 else 0x400
  else -> null
}

internal fun videoMimeFor(codec: String, dolbyVision: Boolean = false): String? = when (codec.lowercase(Locale.ROOT)) {
  "hevc", "h265" -> if (dolbyVision) MediaFormat.MIMETYPE_VIDEO_DOLBY_VISION else MediaFormat.MIMETYPE_VIDEO_HEVC
  "av1" -> if (dolbyVision) MediaFormat.MIMETYPE_VIDEO_DOLBY_VISION else MediaFormat.MIMETYPE_VIDEO_AV1
  "h264", "avc" -> MediaFormat.MIMETYPE_VIDEO_AVC
  "vp9" -> MediaFormat.MIMETYPE_VIDEO_VP9
  "vp8" -> MediaFormat.MIMETYPE_VIDEO_VP8
  "mpeg2video", "mpeg" -> MediaFormat.MIMETYPE_VIDEO_MPEG2
  "mpeg4", "xvid" -> MediaFormat.MIMETYPE_VIDEO_MPEG4
  "vc1" -> MimeTypes.VIDEO_VC1
  else -> null
}

internal fun supportsVideoProfile(mimeType: String, profile: Int, bitDepth: Int, hdr: String?): Boolean {
  if (hdr != null) {
    if (bitDepth != 10) return false
    val (pq, plus) = when (mimeType) {
      MediaFormat.MIMETYPE_VIDEO_HEVC ->
        CodecProfileLevel.HEVCProfileMain10HDR10 to CodecProfileLevel.HEVCProfileMain10HDR10Plus
      MediaFormat.MIMETYPE_VIDEO_AV1 ->
        CodecProfileLevel.AV1ProfileMain10HDR10 to CodecProfileLevel.AV1ProfileMain10HDR10Plus
      MediaFormat.MIMETYPE_VIDEO_VP9 ->
        CodecProfileLevel.VP9Profile2HDR to CodecProfileLevel.VP9Profile2HDR10Plus
      else -> return false
    }
    if (hdr == "HDR10Plus") return profile == plus
    if (hdr == "HDR10") return profile == plus || profile == pq
    if (hdr != "HLG") return false
  }
  return when (mimeType) {
    MediaFormat.MIMETYPE_VIDEO_AVC -> when (profile) {
      CodecProfileLevel.AVCProfileBaseline,
      CodecProfileLevel.AVCProfileConstrainedBaseline,
      CodecProfileLevel.AVCProfileMain,
      CodecProfileLevel.AVCProfileHigh -> bitDepth == 8
      CodecProfileLevel.AVCProfileHigh10 -> bitDepth == 8 || bitDepth == 10
      else -> false
    }
    MediaFormat.MIMETYPE_VIDEO_HEVC -> when (profile) {
      CodecProfileLevel.HEVCProfileMain -> bitDepth == 8
      CodecProfileLevel.HEVCProfileMain10,
      CodecProfileLevel.HEVCProfileMain10HDR10,
      CodecProfileLevel.HEVCProfileMain10HDR10Plus -> true
      else -> false
    }
    MediaFormat.MIMETYPE_VIDEO_AV1 -> when (profile) {
      CodecProfileLevel.AV1ProfileMain8 -> bitDepth == 8
      CodecProfileLevel.AV1ProfileMain10,
      CodecProfileLevel.AV1ProfileMain10HDR10,
      CodecProfileLevel.AV1ProfileMain10HDR10Plus -> true
      else -> false
    }
    MediaFormat.MIMETYPE_VIDEO_VP9 -> when (profile) {
      CodecProfileLevel.VP9Profile0 -> bitDepth == 8
      CodecProfileLevel.VP9Profile2,
      CodecProfileLevel.VP9Profile2HDR,
      CodecProfileLevel.VP9Profile2HDR10Plus -> true
      else -> false
    }
    MediaFormat.MIMETYPE_VIDEO_VP8,
    MediaFormat.MIMETYPE_VIDEO_MPEG2,
    MediaFormat.MIMETYPE_VIDEO_MPEG4,
    MimeTypes.VIDEO_VC1 -> bitDepth == 8
    else -> false
  }
}
