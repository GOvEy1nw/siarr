package com.siarr.app

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.DefaultSubtitleParserFactory
import androidx.media3.extractor.text.SubtitleParser
import java.util.function.Consumer

class SiarrSubtitleParsers(
  private val parsers: SubtitleParser.Factory = DefaultSubtitleParserFactory(),
) : SubtitleParser.Factory by parsers {
  override fun create(format: Format): SubtitleParser {
    val parser = parsers.create(format)
    if (format.sampleMimeType != MimeTypes.TEXT_VTT) return parser

    return object : SubtitleParser {
      override fun getCueReplacementBehavior() = parser.cueReplacementBehavior
      override fun reset() = parser.reset()

      override fun parse(
        data: ByteArray,
        offset: Int,
        length: Int,
        outputOptions: SubtitleParser.OutputOptions,
        output: Consumer<CuesWithTiming>,
      ) {
        var endUs = C.TIME_UNSET
        parser.parse(data, offset, length, outputOptions) { sample ->
          output.accept(sample)
          endUs = maxOf(endUs, sample.endTimeUs)
        }
        // Media3 estimates an unknown track duration from the last sample's
        // start. Mark its end so a seek into the final WebVTT cue still renders it.
        if (endUs != C.TIME_UNSET) output.accept(CuesWithTiming(emptyList(), endUs, 1))
      }
    }
  }
}
