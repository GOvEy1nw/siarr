package com.siarr.app

import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.MediaSource
import com.brentvatne.common.api.Source
import com.brentvatne.exoplayer.CMCDConfig
import com.brentvatne.exoplayer.RNVExoplayerPlugin

object SiarrSubtitlePlugin : RNVExoplayerPlugin {
  lateinit var application: android.app.Application

  override fun overrideMediaSourceFactory(
    source: Source,
    mediaSourceFactory: MediaSource.Factory,
    mediaDataSourceFactory: DataSource.Factory,
  ): MediaSource.Factory? {
    val dolby = SiarrDolbyVision.forSource(source.extension)
    if (dolby == null && source.sideLoadedTextTracks?.tracks.isNullOrEmpty()) return null
    if (mediaSourceFactory.supportedTypes.none {
        it == C.CONTENT_TYPE_HLS || it == C.CONTENT_TYPE_OTHER
      }) return null

    // RNV's typed factories don't merge SubtitleConfigurations. Reuse its
    // header-aware data source so authenticated sidecars use the source headers.
    val factory = if (dolby == null) DefaultMediaSourceFactory(mediaDataSourceFactory)
      else DefaultMediaSourceFactory(mediaDataSourceFactory, dolby.extractors())
    return factory.apply {
      setSubtitleParserFactory(SiarrSubtitleParsers())
      source.cmcdProps?.let {
        setCmcdConfigurationFactory(CMCDConfig(it).toCmcdConfigurationFactory())
      }
    }
  }

  override fun overrideMediaItemBuilder(
    source: Source,
    mediaItemBuilder: MediaItem.Builder,
  ): MediaItem.Builder? {
    if (source.sideLoadedTextTracks?.tracks.isNullOrEmpty()) return null
    return if (source.extension == "m3u8") {
      mediaItemBuilder.setMimeType(MimeTypes.APPLICATION_M3U8)
    } else {
      null
    }
  }

  // RNV delivers its player lifecycle callbacks on the UI thread.
  private val players = mutableMapOf<ExoPlayer, SiarrPlayerMetrics>()

  internal fun metricsFor(player: ExoPlayer) = players[player]

  override fun onInstanceCreated(id: String, player: ExoPlayer) {
    if (player in players) return
    val metrics = SiarrPlayerMetrics()
    players[player] = metrics
    player.addAnalyticsListener(metrics)
    SiarrDisplay.attach(player)
    player.addListener(object : Player.Listener {
      override fun onPlayerError(error: PlaybackException) {
        if (player in players && (error.errorCode == PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED ||
            error.errorCode == PlaybackException.ERROR_CODE_AUDIO_TRACK_WRITE_FAILED)) {
          SiarrAudioOutput.rejectRoute(application)
        }
      }
    })
  }

  override fun onInstanceRemoved(id: String, player: ExoPlayer) {
    // RNV normally calls this hook after release. Never call back into a released player.
    val metrics = players.remove(player)
    if (metrics != null && !player.isReleased) player.removeAnalyticsListener(metrics)
    SiarrDisplay.detach(player)
  }

  fun setDelay(label: String, offsetUs: Long): Boolean {
    for (player in players.keys) {
      val item = player.currentMediaItem ?: continue
      val subtitle = item.localConfiguration?.subtitleConfigurations?.singleOrNull() ?: continue
      if (subtitle.label != label || subtitle.mimeType != MimeTypes.TEXT_VTT) continue
      // The timeline can expose the original configuration after resume. Apply explicit resets too.
      val shifted = subtitle.buildUpon().setTimeOffsetUs(offsetUs).build()
      val updated = item.buildUpon().setSubtitleConfigurations(listOf(shifted)).build()
      player.replaceMediaItem(player.currentMediaItemIndex, updated)
      // Re-select only text to flush buffered cues, including the displayed cue while paused.
      val text = C.TRACK_TYPE_TEXT
      val selected = player.trackSelectionParameters
      if (player.currentTracks.isTypeSelected(text) && text !in selected.disabledTrackTypes) {
        player.addListener(object : Player.Listener {
          override fun onTracksChanged(tracks: Tracks) {
            if (tracks.isTypeSelected(text)) return
            player.removeListener(this)
            // Rapid adjustments can replace the item again before this callback runs.
            val active = player.currentMediaItem?.localConfiguration?.subtitleConfigurations?.singleOrNull()
            if (active?.label == label) {
              player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
                .setTrackTypeDisabled(text, false).build()
            }
          }
        })
        player.trackSelectionParameters = selected.buildUpon().setTrackTypeDisabled(text, true).build()
      }
      return true
    }
    return false
  }
}
