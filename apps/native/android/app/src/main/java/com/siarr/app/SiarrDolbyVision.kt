package com.siarr.app

import android.media.MediaCodec
import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.mediacodec.ForwardingMediaCodecAdapter
import androidx.media3.exoplayer.mediacodec.MediaCodecAdapter
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.ForwardingExtractor
import androidx.media3.extractor.ForwardingExtractorOutput
import androidx.media3.extractor.ForwardingExtractorsFactory
import androidx.media3.extractor.ForwardingTrackOutput
import androidx.media3.extractor.TrackOutput
import com.suyashbelekar.exoplayerhdrutils.libdovi.LibDovi
import java.io.IOException

// The progressive source selects the transforms. Carry them with its track so
// a player replacement, a seek or a concurrent live stream cannot inherit them.
@UnstableApi
internal class SiarrDolbyVision private constructor(val convert: Boolean, val mask: Boolean) {
  companion object {
    val available by lazy { runCatching { LibDovi() }.isSuccess }

    fun forSource(type: String?) = when (type) {
      "siarr-dv81" -> SiarrDolbyVision(true, false)
      "siarr-dv81-mask" -> SiarrDolbyVision(true, true)
      "siarr-dv-mask" -> SiarrDolbyVision(false, true)
      else -> null
    }

    fun adapters(delegate: MediaCodecAdapter.Factory) = MediaCodecAdapter.Factory { config ->
      val request = config.format.customData as? SiarrDolbyVision
      if (request == null || config.crypto != null) return@Factory delegate.createAdapter(config)
      if (config.codecInfo.mimeType != MimeTypes.VIDEO_DOLBY_VISION) {
        throw IOException("Dolby Vision decoder unavailable")
      }
      val frames = SiarrDolbyFrames(request.convert, request.mask)
      object : ForwardingMediaCodecAdapter(delegate.createAdapter(config)) {
        override fun queueInputBuffer(index: Int, offset: Int, size: Int, presentationTimeUs: Long, flags: Int) {
          val bytes = if (size > 0 && flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
            frames.transform(checkNotNull(getInputBuffer(index)), offset, size)
          } else size
          super.queueInputBuffer(index, offset, bytes, presentationTimeUs, flags)
        }
      }
    }
  }

  fun track(format: Format): Format {
    if (format.drmInitData != null || format.sampleMimeType != MimeTypes.VIDEO_DOLBY_VISION) return format
    val builder = format.buildUpon().setCustomData(this)
    if (convert) {
      val codecs = format.codecs.orEmpty()
      if (!codecs.startsWith("dvhe.07.") && !codecs.startsWith("dvh1.07.")) {
        throw IOException("Unexpected Dolby Vision profile")
      }
      builder.setCodecs(codecs.replaceRange(5, 7, "08"))
    }
    return builder.build()
  }

  fun extractors() = object : ForwardingExtractorsFactory(DefaultExtractorsFactory()) {
    override fun createExtractors() = wrap(super.createExtractors())

    override fun createExtractors(uri: Uri, responseHeaders: Map<String, List<String>>) =
      wrap(super.createExtractors(uri, responseHeaders))

    private fun wrap(sources: Array<Extractor>) = Array<Extractor>(sources.size) { index ->
      object : ForwardingExtractor(sources[index]) {
        override fun init(output: ExtractorOutput) {
          super.init(object : ForwardingExtractorOutput(output) {
            override fun track(id: Int, type: Int): TrackOutput {
              val target = super.track(id, type)
              if (type != C.TRACK_TYPE_VIDEO) return target
              return object : ForwardingTrackOutput(target) {
                override fun format(format: Format) = super.format(this@SiarrDolbyVision.track(format))
              }
            }
          })
        }
      }
    }
  }
}
