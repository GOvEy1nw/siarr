package com.siarr.app

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Handler
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.ffmpeg.FfmpegAudioRenderer
import androidx.media3.decoder.ffmpeg.FfmpegLibrary
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.audio.AudioCapabilities
import androidx.media3.exoplayer.audio.AudioRendererEventListener
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import java.util.concurrent.atomic.AtomicReference

/** New players use an immutable settings snapshot; existing players retain theirs. */
@UnstableApi
object SiarrAudioOutput {
  private data class Settings(val mode: String = "auto", val boostDb: Int = 0, val decoder: String = "dynamic")
  private val settings = AtomicReference(Settings())
  @Volatile var av1Mode = "system"
  private val rejected = AtomicReference<Set<Int>?>(null)

  private fun outputs(context: Context): Set<Int> = try {
    context.getSystemService(AudioManager::class.java)?.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
      ?.map { it.id }?.toSet() ?: emptySet()
  } catch (_: RuntimeException) {
    emptySet()
  }

  // Don't keep trying an unusable encoded output on every episode or IPTV retry.
  fun rejectRoute(context: Context) {
    rejected.set(outputs(context))
  }

  @JvmStatic
  fun configure(mode: String, boostDb: Int, decoder: String): Boolean {
    rejected.set(null)
    val output = when {
      mode == "stereo" -> "stereo"
      mode == "ac3" -> "ac3"
      else -> "auto"
    }
    // The decoder preference controls Media3 renderer registration. MPV has its own decoder.
    settings.set(Settings(output, boostDb.coerceIn(0, 12), decoder))
    return decoder != "disabled" && available()
  }

  @JvmStatic
  fun create(context: Context): DefaultRenderersFactory {
    val snapshot = settings.get()
    return AudioRenderers(context, route(context, snapshot), snapshot.boostDb, snapshot.decoder)
      .setEnableDecoderFallback(true)
  }

  internal fun canPassAc3(context: Context): Boolean {
    val snapshot = settings.get()
    return route(context, snapshot).ac3
  }

  internal fun canPassEac3(context: Context): Boolean {
    val snapshot = settings.get()
    val current = route(context, snapshot)
    return current.eac3 && !current.stereo && !current.pinAc3
  }

  internal fun dav1dAvailable(): Boolean = runCatching {
    androidx.media3.decoder.av1.Dav1dLibrary.isAvailable()
  }.getOrDefault(false)

  internal fun mpvAudio(context: Context, channels: Int, codec: String): MpvAudio {
    val snapshot = settings.get()
    return mpvAudioPlan(route(context, snapshot), channels, codec, snapshot.boostDb)
  }

  private fun route(context: Context, snapshot: Settings): AudioRoute {
    val blocked = rejected.get()
    val retry = blocked != null && blocked == outputs(context)
    if (blocked != null && !retry) rejected.compareAndSet(blocked, null)
    return detectRoute(context, if (retry) "stereo" else snapshot.mode)
  }

  private fun available(): Boolean = try {
    FfmpegLibrary.isAvailable()
  } catch (_: LinkageError) {
    false
  } catch (_: RuntimeException) {
    false
  }

  internal fun detectRoute(context: Context, mode: String): AudioRoute = try {
    val manager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    if (manager == null) {
      audioRoute("stereo", false, 2, false)
    } else {
      val bluetooth = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any {
        it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || it.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
          it.type == AudioDeviceInfo.TYPE_BLE_SPEAKER || it.type == AudioDeviceInfo.TYPE_BLE_BROADCAST
      }
      if (bluetooth || mode == "stereo") {
        audioRoute(mode, false, 2, bluetooth)
      } else {
        val caps = AudioCapabilities.getCapabilities(context, AudioAttributes.DEFAULT, null, emptyList())
        val ac3 = caps.supportsEncoding(C.ENCODING_AC3)
        val channels = if (mode == "auto" && !ac3 && caps.supportsEncoding(C.ENCODING_E_AC3)) 6 else caps.maxChannelCount
        audioRoute(mode, ac3, channels, false).copy(eac3 = caps.supportsEncoding(C.ENCODING_E_AC3))
      }
    }
  } catch (_: RuntimeException) {
    // Unknown routes must not advertise encoded surround output.
    audioRoute("stereo", false, 2, false)
  }

  private class AudioRenderers(
    context: Context,
    private val route: AudioRoute,
    private val boostDb: Int,
    private val decoder: String,
    private val av1: String = av1Mode,
  ) : DefaultRenderersFactory(context) {
    @Suppress("DEPRECATION")
    override fun buildAudioSink(context: Context, enableFloatOutput: Boolean, enableAudioOutputPlaybackParameters: Boolean): AudioSink? {
      if (route.stereo) {
        return DefaultAudioSink.Builder()
          .setAudioCapabilities(AudioCapabilities(intArrayOf(C.ENCODING_PCM_16BIT), 2))
          .setEnableFloatOutput(enableFloatOutput)
          .setEnableAudioOutputPlaybackParameters(enableAudioOutputPlaybackParameters)
          .build()
      }
      if (route.pinAc3) {
        val caps = AudioCapabilities.getCapabilities(context, AudioAttributes.DEFAULT, null, emptyList())
        val encodings = linkedSetOf(C.ENCODING_PCM_16BIT, C.ENCODING_AC3)
        for (encoding in intArrayOf(C.ENCODING_E_AC3, C.ENCODING_E_AC3_JOC, C.ENCODING_AC4,
          C.ENCODING_DTS, C.ENCODING_DTS_HD, C.ENCODING_DOLBY_TRUEHD)) {
          if (caps.supportsEncoding(encoding)) encodings.add(encoding)
        }
        return DefaultAudioSink.Builder()
          .setAudioCapabilities(AudioCapabilities(encodings.toIntArray(), maxOf(6, caps.maxChannelCount)))
          .setEnableFloatOutput(enableFloatOutput)
          .setEnableAudioOutputPlaybackParameters(enableAudioOutputPlaybackParameters)
          .build()
      }
      return super.buildAudioSink(context, enableFloatOutput, enableAudioOutputPlaybackParameters)
    }

    override fun getCodecAdapterFactory() =
      SiarrDolbyVision.adapters(SiarrHevcMetadataStripper.adapters(super.getCodecAdapterFactory()))

    override fun buildVideoRenderers(
      context: Context,
      extensionRendererMode: Int,
      mediaCodecSelector: MediaCodecSelector,
      enableDecoderFallback: Boolean,
      eventHandler: Handler,
      eventListener: androidx.media3.exoplayer.video.VideoRendererEventListener,
      allowedVideoJoiningTimeMs: Long,
      out: ArrayList<Renderer>,
    ) {
      // Register Libdav1dVideoRenderer after MediaCodecVideoRenderer whenever available so hardware
      // AV1 always runs first and software dav1d acts as automatic fallback on unsupported streams.
      val mode = if (av1 == "fallback" || dav1dAvailable()) EXTENSION_RENDERER_MODE_ON else EXTENSION_RENDERER_MODE_OFF
      super.buildVideoRenderers(context, mode, mediaCodecSelector, enableDecoderFallback,
        eventHandler, eventListener, allowedVideoJoiningTimeMs, out)
    }

    override fun buildAudioRenderers(
      context: Context,
      extensionRendererMode: Int,
      mediaCodecSelector: MediaCodecSelector,
      enableDecoderFallback: Boolean,
      audioSink: AudioSink,
      eventHandler: Handler,
      eventListener: AudioRendererEventListener,
      out: ArrayList<Renderer>,
    ) {
      val firstAudio = out.size
      // Own FFmpeg placement instead of also loading Media3's reflective extension.
      super.buildAudioRenderers(context, EXTENSION_RENDERER_MODE_OFF, mediaCodecSelector,
        enableDecoderFallback, audioSink, eventHandler, eventListener, out)
      if (decoder == "disabled" || !available()) return
      val general = ffmpeg(eventHandler, eventListener, audioSink, processingOnly = false)
      when (decoder) {
        "preferred" -> out.add(firstAudio, general)
        "fallback" -> out.add(general)
        else -> {
          out.add(firstAudio, ffmpeg(eventHandler, eventListener, audioSink, processingOnly = true))
          out.add(general)
        }
      }
    }

    private fun ffmpeg(handler: Handler, listener: AudioRendererEventListener, sink: AudioSink, processingOnly: Boolean) =
      FfmpegAudioRenderer(handler, listener, sink).apply {
        setAc3TranscodeEnabled(route.ac3 && !route.stereo)
        setStereoDownmixEnabled(route.stereo)
        setCentreBoostDb(boostDb)
        setProcessingOnly(processingOnly)
      }
  }
}

internal data class AudioRoute(val ac3: Boolean, val stereo: Boolean, val pinAc3: Boolean, val eac3: Boolean = false)

internal data class MpvAudio(val stereo: Boolean, val encoded: Boolean, val passthrough: Int, val boost: Int)

internal fun mpvAudioPlan(route: AudioRoute, channels: Int, codec: String, gain: Int): MpvAudio {
  if (channels <= 2 || channels > 8) return MpvAudio(true, false, 0, 0)
  val boost = if (channels >= 6) gain.coerceIn(0, 12) else 0
  val pass = when {
    route.stereo || boost != 0 -> 0
    codec == "ac3" && channels <= 6 && route.ac3 -> 1
    codec == "eac3" && route.eac3 && !route.pinAc3 -> 2
    else -> 0
  }
  return MpvAudio(route.stereo, !route.stereo && (route.ac3 || pass != 0), pass, boost)
}

/** Personal Siarr policy, kept pure so safety overrides can be checked without a device. */
internal fun audioRoute(mode: String, systemAc3: Boolean, channels: Int, bluetooth: Boolean): AudioRoute = when {
  bluetooth || mode == "stereo" -> AudioRoute(ac3 = false, stereo = true, pinAc3 = false)
  mode == "ac3" -> AudioRoute(ac3 = true, stereo = false, pinAc3 = !systemAc3)
  else -> AudioRoute(ac3 = systemAc3, stereo = !systemAc3 && channels <= 2, pinAc3 = false)
}
