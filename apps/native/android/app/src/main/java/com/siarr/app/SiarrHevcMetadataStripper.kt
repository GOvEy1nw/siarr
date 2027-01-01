package com.siarr.app

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.os.Build
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.mediacodec.ForwardingMediaCodecAdapter
import androidx.media3.exoplayer.mediacodec.MediaCodecAdapter
import java.nio.ByteBuffer

private const val HEVC_NAL_TYPE_PREFIX_SEI = 39
private const val HEVC_NAL_TYPE_SUFFIX_SEI = 40
private const val SEI_PAYLOAD_TYPE_ITU_T_T35 = 4
private const val ITU_T_T35_COUNTRY_US = 0xB5
private const val HDR10_PLUS_PROVIDER_MSB = 0x00
private const val HDR10_PLUS_PROVIDER_LSB = 0x3C
private const val HDR10_PLUS_ORIENTED_MSB = 0x00
private const val HDR10_PLUS_ORIENTED_LSB = 0x01

/**
 * Returns true when a plain `video/hevc` decoder lacks `HEVCProfileMain10HDR10Plus` and should
 * have in-band SMPTE ST 2094-40 HDR10+ SEI payloads stripped before queuing input buffers.
 *
 * Devices such as Google TV Streamer (`c2.mtk.hevc.decoder`) advertise `Main10HDR10` without
 * `Main10HDR10Plus` yet still forward in-band HDR10+ SEI metadata to SurfaceFlinger, triggering
 * HWC composition failures (black frames on scene cuts and fades). Dolby Vision RPU (`UNSPEC62`),
 * static HDR10 SEIs (137/144), and closed captions (`0xB5 0x0031`) are preserved.
 */
internal fun shouldStripHevcDynamicMetadata(
  mimeType: String,
  profileLevels: Array<MediaCodecInfo.CodecProfileLevel>,
  sdkInt: Int = Build.VERSION.SDK_INT,
): Boolean {
  if (!MimeTypes.VIDEO_H265.equals(mimeType, ignoreCase = true)) return false
  if (sdkInt < Build.VERSION_CODES.Q) return true
  return profileLevels.none { it.profile == MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10HDR10Plus }
}

internal data class HevcStripResult(
  val newSize: Int,
  val strippedHdr10Plus: Boolean,
) {
  val modified: Boolean get() = strippedHdr10Plus
}

/** Single-threaded Annex-B HEVC NAL filter stripping only SMPTE ST 2094-40 HDR10+ SEI messages. */
internal class HevcDynamicMetadataStripper {
  private var outputBuffer = ByteArray(0)
  val output: ByteArray get() = outputBuffer

  fun strip(input: ByteArray, size: Int): HevcStripResult {
    if (size < 5) return HevcStripResult(size, false)
    val firstSc = findStartCode(input, 0, size)
    if (firstSc < 0) return HevcStripResult(size, false)

    var outPos = 0
    var modified = false
    var strippedHdr10Plus = false
    var copiedUpTo = 0

    var scStart = firstSc
    while (scStart in 0 until size) {
      val scLen = startCodeLength(input, scStart, size)
      val headerStart = scStart + scLen
      val nextSc = findStartCode(input, minOf(headerStart + 2, size), size)
      val nalEnd = if (nextSc >= 0) nextSc else size

      var action: NalAction = NalAction.Keep
      if (headerStart + 2 <= nalEnd) {
        val nalType = (input[headerStart].toInt() ushr 1) and 0x3F
        if (nalType == HEVC_NAL_TYPE_PREFIX_SEI || nalType == HEVC_NAL_TYPE_SUFFIX_SEI) {
          when (val seiResult = filterSeiPayload(input, headerStart + 2, nalEnd)) {
            SeiFilterResult.KeepOriginal -> {}
            SeiFilterResult.DropNal -> {
              action = NalAction.Drop
              strippedHdr10Plus = true
            }
            is SeiFilterResult.ReplacePayload -> {
              action = NalAction.ReplacePayload(seiResult.escapedPayload)
              strippedHdr10Plus = true
            }
          }
        }
      }

      if (action !== NalAction.Keep) {
        if (!modified) {
          ensureOutputCapacity(size + 16)
          if (scStart > 0) {
            System.arraycopy(input, 0, outputBuffer, 0, scStart)
            outPos = scStart
          }
          modified = true
        } else if (scStart > copiedUpTo) {
          val copyLen = scStart - copiedUpTo
          ensureOutputCapacity(outPos + copyLen)
          System.arraycopy(input, copiedUpTo, outputBuffer, outPos, copyLen)
          outPos += copyLen
        }

        if (action is NalAction.ReplacePayload) {
          val headerAndScLen = (headerStart + 2) - scStart
          val newPayload = action.escapedPayload
          ensureOutputCapacity(outPos + headerAndScLen + newPayload.size)
          System.arraycopy(input, scStart, outputBuffer, outPos, headerAndScLen)
          outPos += headerAndScLen
          System.arraycopy(newPayload, 0, outputBuffer, outPos, newPayload.size)
          outPos += newPayload.size
        }
        copiedUpTo = nalEnd
      }
      scStart = nextSc
    }

    if (!modified) return HevcStripResult(size, false)
    if (copiedUpTo < size) {
      val tailLen = size - copiedUpTo
      ensureOutputCapacity(outPos + tailLen)
      System.arraycopy(input, copiedUpTo, outputBuffer, outPos, tailLen)
      outPos += tailLen
    }
    return HevcStripResult(outPos, strippedHdr10Plus)
  }

  private fun ensureOutputCapacity(required: Int) {
    if (outputBuffer.size < required) {
      outputBuffer = outputBuffer.copyOf(maxOf(required, outputBuffer.size * 2, 4096))
    }
  }

  private sealed interface NalAction {
    data object Keep : NalAction
    data object Drop : NalAction
    data class ReplacePayload(val escapedPayload: ByteArray) : NalAction
  }

  private sealed interface SeiFilterResult {
    data object KeepOriginal : SeiFilterResult
    data object DropNal : SeiFilterResult
    data class ReplacePayload(val escapedPayload: ByteArray) : SeiFilterResult
  }

  private fun filterSeiPayload(data: ByteArray, payloadStart: Int, payloadEnd: Int): SeiFilterResult {
    if (payloadEnd - payloadStart <= 0) return SeiFilterResult.KeepOriginal
    val rbsp = unescapeEbspToRbsp(data, payloadStart, payloadEnd)
    val rbspLen = rbsp.size
    var pos = 0
    var foundHdr10Plus = false
    val keptStarts = IntArray(8)
    val keptEnds = IntArray(8)
    var keptCount = 0

    while (pos < rbspLen) {
      if (isRbspTrailingBits(rbsp, pos, rbspLen)) break
      val msgStart = pos
      var payloadType = 0
      while (pos < rbspLen && (rbsp[pos].toInt() and 0xFF) == 0xFF) {
        payloadType += 255
        pos++
      }
      if (pos >= rbspLen) return SeiFilterResult.KeepOriginal
      payloadType += rbsp[pos].toInt() and 0xFF
      pos++

      var payloadSize = 0
      while (pos < rbspLen && (rbsp[pos].toInt() and 0xFF) == 0xFF) {
        payloadSize += 255
        pos++
      }
      if (pos >= rbspLen) return SeiFilterResult.KeepOriginal
      payloadSize += rbsp[pos].toInt() and 0xFF
      pos++

      val contentStart = pos
      val contentEnd = contentStart + payloadSize
      if (contentEnd > rbspLen) return SeiFilterResult.KeepOriginal
      pos = contentEnd

      val isHdr10Plus =
        payloadType == SEI_PAYLOAD_TYPE_ITU_T_T35 &&
          payloadSize >= 5 &&
          (rbsp[contentStart].toInt() and 0xFF) == ITU_T_T35_COUNTRY_US &&
          (rbsp[contentStart + 1].toInt() and 0xFF) == HDR10_PLUS_PROVIDER_MSB &&
          (rbsp[contentStart + 2].toInt() and 0xFF) == HDR10_PLUS_PROVIDER_LSB &&
          (rbsp[contentStart + 3].toInt() and 0xFF) == HDR10_PLUS_ORIENTED_MSB &&
          (rbsp[contentStart + 4].toInt() and 0xFF) == HDR10_PLUS_ORIENTED_LSB

      if (isHdr10Plus) {
        foundHdr10Plus = true
      } else {
        if (keptCount == keptStarts.size) {
          // ponytail: >8 SEI messages in one NAL is rare -> fall back to KeepOriginal if exceeded
          return SeiFilterResult.KeepOriginal
        }
        keptStarts[keptCount] = msgStart
        keptEnds[keptCount] = contentEnd
        keptCount++
      }
    }

    if (!foundHdr10Plus) return SeiFilterResult.KeepOriginal
    if (keptCount == 0) return SeiFilterResult.DropNal

    var rebuiltLen = 1 // trailing 0x80 stop bit
    for (i in 0 until keptCount) rebuiltLen += keptEnds[i] - keptStarts[i]
    val rebuiltRbsp = ByteArray(rebuiltLen)
    var dst = 0
    for (i in 0 until keptCount) {
      val len = keptEnds[i] - keptStarts[i]
      System.arraycopy(rbsp, keptStarts[i], rebuiltRbsp, dst, len)
      dst += len
    }
    rebuiltRbsp[dst] = 0x80.toByte()
    return SeiFilterResult.ReplacePayload(escapeRbspToEbsp(rebuiltRbsp))
  }

  private fun isRbspTrailingBits(rbsp: ByteArray, pos: Int, len: Int): Boolean {
    if (rbsp[pos] != 0x80.toByte()) return false
    for (i in (pos + 1) until len) if (rbsp[i] != 0.toByte()) return false
    return true
  }

  private fun unescapeEbspToRbsp(data: ByteArray, start: Int, end: Int): ByteArray {
    val out = ByteArray(end - start)
    var outLen = 0
    var zeroCount = 0
    for (i in start until end) {
      val b = data[i]
      if (zeroCount == 2 && b == 0x03.toByte()) {
        zeroCount = 0
        continue
      }
      out[outLen++] = b
      zeroCount = if (b == 0.toByte()) zeroCount + 1 else 0
    }
    return if (outLen == out.size) out else out.copyOf(outLen)
  }

  private fun escapeRbspToEbsp(rbsp: ByteArray): ByteArray {
    val out = ByteArray(rbsp.size + (rbsp.size ushr 1) + 4)
    var outLen = 0
    var zeroCount = 0
    for (b in rbsp) {
      val unsigned = b.toInt() and 0xFF
      if (zeroCount == 2 && unsigned <= 0x03) {
        out[outLen++] = 0x03.toByte()
        zeroCount = 0
      }
      out[outLen++] = b
      zeroCount = if (unsigned == 0) zeroCount + 1 else 0
    }
    return out.copyOf(outLen)
  }

  private fun findStartCode(data: ByteArray, fromIndex: Int, endIndex: Int): Int {
    var i = fromIndex
    val limit = endIndex - 2
    while (i < limit) {
      if (data[i] == 0.toByte() && data[i + 1] == 0.toByte() && data[i + 2] == 1.toByte()) {
        return if (i > fromIndex && data[i - 1] == 0.toByte()) i - 1 else i
      }
      i++
    }
    return -1
  }

  private fun startCodeLength(data: ByteArray, scStart: Int, endIndex: Int): Int =
    if (scStart + 3 < endIndex &&
      data[scStart] == 0.toByte() && data[scStart + 1] == 0.toByte() &&
      data[scStart + 2] == 0.toByte() && data[scStart + 3] == 1.toByte()
    ) 4 else 3
}

@UnstableApi
internal object SiarrHevcMetadataStripper {
  fun adapters(delegate: MediaCodecAdapter.Factory): MediaCodecAdapter.Factory = MediaCodecAdapter.Factory { config ->
    val adapter = delegate.createAdapter(config)
    if (config.crypto != null || !shouldStripHevcDynamicMetadata(config.codecInfo.mimeType, config.codecInfo.profileLevels)) {
      return@Factory adapter
    }
    val stripper = HevcDynamicMetadataStripper()
    var scratchInput = ByteArray(0)
    object : ForwardingMediaCodecAdapter(adapter) {
      override fun queueInputBuffer(index: Int, offset: Int, size: Int, presentationTimeUs: Long, flags: Int) {
        val isCodecConfig = (flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0
        val isEos = (flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0
        var queuedSize = size
        if (size > 0 && !isCodecConfig && !isEos) {
          val buffer = getInputBuffer(index)
          if (buffer != null) {
            if (scratchInput.size < size) scratchInput = ByteArray(maxOf(size, scratchInput.size * 2, 4096))
            val readView = buffer.duplicate()
            readView.limit(offset + size)
            readView.position(offset)
            readView.get(scratchInput, 0, size)
            val result = stripper.strip(scratchInput, size)
            if (result.modified && result.newSize in 1..(buffer.capacity() - offset)) {
              val writeView = buffer.duplicate()
              writeView.limit(offset + result.newSize)
              writeView.position(offset)
              writeView.put(stripper.output, 0, result.newSize)
              buffer.position(offset)
              buffer.limit(offset + result.newSize)
              queuedSize = result.newSize
            }
          }
        }
        super.queueInputBuffer(index, offset, queuedSize, presentationTimeUs, flags)
      }
    }
  }
}
