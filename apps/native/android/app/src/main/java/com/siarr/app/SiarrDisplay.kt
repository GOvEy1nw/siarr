package com.siarr.app

import android.os.Build
import android.view.Display
import androidx.media3.common.C
import android.view.Window
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.exoplayer.ExoPlayer
import java.lang.ref.WeakReference
import kotlin.math.abs
import kotlin.math.roundToInt

// All callbacks run on the UI thread. Only the latest player owns the window preference.
internal object SiarrDisplay {
  private var window = WeakReference<Window>(null)
  private var owner: ExoPlayer? = null
  private var previous = 0
  private var enabled = false
  private var resolution = false

  fun configure(target: Window?, rate: Boolean, size: Boolean) {
    window = WeakReference(target)
    enabled = rate
    resolution = size
  }

  @Suppress("DEPRECATION")
  fun supportsHdr(display: Display, range: String): Boolean {
    val required = when (range) {
      "HDR10" -> Display.HdrCapabilities.HDR_TYPE_HDR10
      "HDR10Plus" -> Display.HdrCapabilities.HDR_TYPE_HDR10_PLUS
      "HLG" -> Display.HdrCapabilities.HDR_TYPE_HLG
      "DV5", "DV7", "DV8", "DV10" -> Display.HdrCapabilities.HDR_TYPE_DOLBY_VISION
      else -> return false
    }
    val types = if (Build.VERSION.SDK_INT >= 34) display.mode.supportedHdrTypes
      else display.hdrCapabilities?.supportedHdrTypes ?: return false
    return required in types
  }

  fun attach(player: ExoPlayer) {
    if (!enabled) return
    val target = window.get() ?: return
    val display = target.decorView.display ?: return
    val original = display.mode
    if (owner == null) previous = target.attributes.preferredDisplayModeId
    owner = player
    player.addListener(object : Player.Listener {
      override fun onVideoSizeChanged(videoSize: VideoSize) {
        if (owner !== player) return
        val format = player.videoFormat ?: return
        val fps = format.frameRate
        val transfer = format.colorInfo?.colorTransfer
        val hdr = transfer == C.COLOR_TRANSFER_ST2084 || transfer == C.COLOR_TRANSFER_HLG
        // Older TVs expose HDR support for the current mode only.
        if (hdr && Build.VERSION.SDK_INT < 34) return
        if (!fps.isFinite() || fps < 10 || fps > 120 || videoSize.width <= 0) return
        fun fits(mode: Display.Mode) = mode.physicalWidth >= videoSize.width && mode.physicalHeight >= videoSize.height
        fun sameSize(mode: Display.Mode) = mode.physicalWidth == original.physicalWidth &&
          mode.physicalHeight == original.physicalHeight
        val candidates = display.supportedModes.filter {
          (!hdr || Build.VERSION.SDK_INT >= 34 && original.supportedHdrTypes.all { type -> type in it.supportedHdrTypes }) &&
            (sameSize(it) || resolution && fits(it)) && it.refreshRate >= fps - .1 &&
            abs(it.refreshRate - fps * (it.refreshRate / fps).roundToInt()) < .1
        }
        val best = candidates.minWithOrNull(compareBy<Display.Mode>(
          { if (resolution && !fits(it)) 1 else 0 }, { it.physicalWidth }, { it.refreshRate }
        ))
        prefer(target, best?.modeId ?: previous)
      }
    })
  }

  fun detach(player: ExoPlayer) {
    if (owner !== player) return
    owner = null
    window.get()?.let { prefer(it, previous) }
  }

  private fun prefer(target: Window, id: Int) {
    val attrs = target.attributes
    if (attrs.preferredDisplayModeId == id || !target.decorView.isAttachedToWindow) return
    attrs.preferredDisplayModeId = id
    target.attributes = attrs
  }
}
