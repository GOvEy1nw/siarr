package com.siarr.app

import io.github.peerless2012.ass.Ass
import io.github.peerless2012.ass.AssFrame
import io.github.peerless2012.ass.AssRender
import io.github.peerless2012.ass.AssTrack
import io.github.peerless2012.ass.AssTexType

/** All access, including release, is confined to the module's native worker. */
internal class SiarrAssEngine private constructor(private val ass: Ass, private val track: AssTrack, private val render: AssRender) {
  private var frameWidth = 0
  private var frameHeight = 0
  private var storageWidth = 0
  private var storageHeight = 0

  fun frame(timeMs: Long, width: Int, height: Int, videoWidth: Int, videoHeight: Int): AssFrame? {
    if (frameWidth != width || frameHeight != height) {
      render.setFrameSize(width, height)
      frameWidth = width
      frameHeight = height
    }
    val sw = videoWidth.takeIf { it > 0 } ?: track.getWidth().takeIf { it > 0 } ?: width
    val sh = videoHeight.takeIf { it > 0 } ?: track.getHeight().takeIf { it > 0 } ?: height
    if (storageWidth != sw || storageHeight != sh) {
      render.setStorageSize(sw, sh)
      storageWidth = sw
      storageHeight = sh
    }
    return render.renderFrame(timeMs, AssTexType.BITMAP_ALPHA)
  }

  fun close() {
    runCatching { render.release() }
    runCatching { track.release() }
    runCatching { ass.release() }
  }

  companion object {
    const val MAX_SCRIPT_BYTES = 4 * 1024 * 1024
    fun open(script: String): SiarrAssEngine {
      val data = script.toByteArray(Charsets.UTF_8)
      require(data.size <= MAX_SCRIPT_BYTES && '\u0000' !in script &&
        script.contains("[Script Info]", ignoreCase = true) && script.contains("[Events]", ignoreCase = true))
      val ass = Ass()
      var track: AssTrack? = null
      var render: AssRender? = null
      try {
        track = ass.createTrack()
        track.readBuffer(data, 0, data.size) // Memory only. No file path, font directory, or network API.
        render = ass.createRender()
        render.setCacheLimit(1000, 64)
        render.setTrack(track)
        return SiarrAssEngine(ass, track, render)
      } catch (error: Throwable) {
        runCatching { render?.release() }
        runCatching { track?.release() }
        runCatching { ass.release() }
        throw error
      }
    }
  }
}

/** Positive delay displays cues later; use media time, including while paused or after a seek. */
internal fun assTime(positionMs: Long, delayMs: Long): Long = try {
  Math.subtractExact(positionMs.coerceAtLeast(0), delayMs).coerceAtLeast(0)
} catch (_: ArithmeticException) {
  if (delayMs < 0) Long.MAX_VALUE else 0
}

internal fun assColour(rgba: Int): Int = ((255 - (rgba and 255)) shl 24) or (rgba ushr 8)
