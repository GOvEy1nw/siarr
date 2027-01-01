package com.siarr.app

import androidx.media3.common.Format
import androidx.media3.exoplayer.DecoderCounters
import androidx.media3.exoplayer.DecoderReuseEvaluation
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.analytics.AnalyticsListener.EventTime

// One listener per player, attached before prepare. The overlay can open well
// after decoder initialization, and a track change may reuse a decoder.
internal class SiarrPlayerMetrics : AnalyticsListener {
  var videoDecoder: String? = null
    private set
  var audioDecoder: String? = null
    private set
  var audioOutput: AudioSink.AudioTrackConfig? = null
    private set
  var onOutputEncoding: ((Int) -> Unit)? = null
  var transferBps: Double? = null
    private set
  var estimateBps: Long? = null
    private set

  override fun onVideoDecoderInitialized(eventTime: EventTime, decoderName: String, initializedTimestampMs: Long, initializationDurationMs: Long) {
    videoDecoder = decoderName
  }

  override fun onAudioDecoderInitialized(eventTime: EventTime, decoderName: String, initializedTimestampMs: Long, initializationDurationMs: Long) {
    audioDecoder = decoderName
  }

  override fun onVideoInputFormatChanged(eventTime: EventTime, format: Format, decoderReuseEvaluation: DecoderReuseEvaluation?) {
    decoderReuseEvaluation?.let { if (it.result != DecoderReuseEvaluation.REUSE_RESULT_NO) videoDecoder = it.decoderName }
  }

  override fun onAudioInputFormatChanged(eventTime: EventTime, format: Format, decoderReuseEvaluation: DecoderReuseEvaluation?) {
    decoderReuseEvaluation?.let { if (it.result != DecoderReuseEvaluation.REUSE_RESULT_NO) audioDecoder = it.decoderName }
  }

  override fun onVideoDecoderReleased(eventTime: EventTime, decoderName: String) {
    if (videoDecoder == decoderName) videoDecoder = null
  }

  override fun onAudioDecoderReleased(eventTime: EventTime, decoderName: String) {
    if (audioDecoder == decoderName) audioDecoder = null
  }

  override fun onVideoDisabled(eventTime: EventTime, decoderCounters: DecoderCounters) {
    videoDecoder = null
  }

  override fun onAudioDisabled(eventTime: EventTime, decoderCounters: DecoderCounters) {
    audioDecoder = null
    audioOutput = null
  }

  override fun onAudioTrackInitialized(eventTime: EventTime, audioTrackConfig: AudioSink.AudioTrackConfig) {
    audioOutput = audioTrackConfig
    onOutputEncoding?.invoke(audioTrackConfig.encoding)
  }

  override fun onAudioTrackReleased(eventTime: EventTime, audioTrackConfig: AudioSink.AudioTrackConfig) {
    if (audioOutput === audioTrackConfig) audioOutput = null
  }

  override fun onBandwidthEstimate(eventTime: EventTime, totalLoadTimeMs: Int, totalBytesLoaded: Long, bitrateEstimate: Long) {
    if (totalLoadTimeMs <= 0 || totalBytesLoaded <= 0) return
    transferBps = totalBytesLoaded * 8000.0 / totalLoadTimeMs
    estimateBps = bitrateEstimate.takeIf { it > 0 }
  }
}
