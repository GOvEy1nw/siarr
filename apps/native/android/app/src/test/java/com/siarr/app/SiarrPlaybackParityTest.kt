package com.siarr.app

import android.media.MediaCodecInfo.CodecProfileLevel
import android.media.MediaFormat
import androidx.media3.common.Flags
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SiarrPlaybackParityTest {
  private val hevcIdr = byteArrayOf(0, 0, 1, 38, 1, 0x50, 0x59)
  private val doviRpu = byteArrayOf(0, 0, 1, 124, 1, 0x07, 0x08)
  private val hdr10PlusMsg = byteArrayOf(4, 7, 0xb5.toByte(), 0x00, 0x3c, 0x00, 0x01, 0x04, 0x08)
  private val captionsMsg = byteArrayOf(4, 5, 0xb5.toByte(), 0x00, 0x31, 0x07, 0x08)
  private val prefixSei = byteArrayOf(0, 0, 1, 78, 1)

  @Test fun hevcStripperDropsStandaloneHdr10PlusSeiAndPreservesDoviRpu() {
    val frame = prefixSei + hdr10PlusMsg + byteArrayOf(0x80.toByte()) + hevcIdr + doviRpu
    val stripper = HevcDynamicMetadataStripper()
    val result = stripper.strip(frame, frame.size)
    assertTrue(result.strippedHdr10Plus)
    assertArrayEquals(hevcIdr + doviRpu, stripper.output.copyOf(result.newSize))
  }

  @Test fun hevcStripperRebuildsMixedSeiPreservingClosedCaptions() {
    val frame = prefixSei + captionsMsg + hdr10PlusMsg + byteArrayOf(0x80.toByte()) + hevcIdr
    val stripper = HevcDynamicMetadataStripper()
    val result = stripper.strip(frame, frame.size)
    assertTrue(result.strippedHdr10Plus)
    val expected = prefixSei + captionsMsg + byteArrayOf(0x80.toByte()) + hevcIdr
    assertArrayEquals(expected, stripper.output.copyOf(result.newSize))
  }

  @Test fun hevcStripperDecisionOnlyTargetsHevcWithoutHdr10Plus() {
    val hdr10Only = arrayOf(CodecProfileLevel().apply { profile = CodecProfileLevel.HEVCProfileMain10HDR10 })
    val hdr10Plus = arrayOf(CodecProfileLevel().apply { profile = CodecProfileLevel.HEVCProfileMain10HDR10Plus })
    assertTrue(shouldStripHevcDynamicMetadata(MimeTypes.VIDEO_H265, hdr10Only, sdkInt = 34))
    assertFalse(shouldStripHevcDynamicMetadata(MimeTypes.VIDEO_H265, hdr10Plus, sdkInt = 34))
    assertTrue(shouldStripHevcDynamicMetadata(MimeTypes.VIDEO_H265, hdr10Plus, sdkInt = 28))
    assertFalse(shouldStripHevcDynamicMetadata(MimeTypes.VIDEO_DOLBY_VISION, hdr10Only, sdkInt = 34))
  }

  @Test fun codecAndSubtitleMappingsCoverPrivateParitySet() {
    assertEquals(MediaFormat.MIMETYPE_VIDEO_VP9, videoMimeFor("vp9"))
    assertEquals(MediaFormat.MIMETYPE_VIDEO_VP8, videoMimeFor("vp8"))
    assertEquals(MediaFormat.MIMETYPE_VIDEO_MPEG2, videoMimeFor("mpeg2video"))
    assertEquals(MediaFormat.MIMETYPE_VIDEO_MPEG4, videoMimeFor("xvid"))
    assertEquals(MimeTypes.VIDEO_VC1, videoMimeFor("vc1"))
    assertEquals(MediaFormat.MIMETYPE_VIDEO_DOLBY_VISION, videoMimeFor("av1", dolbyVision = true))
    assertEquals(CodecProfileLevel.DolbyVisionProfileDvav110, dolbyVisionProfileFor("DV10", sdkInt = 34))
    assertEquals(0x400, dolbyVisionProfileFor("DV10", sdkInt = 28))

    assertTrue(supportsVideoProfile(MediaFormat.MIMETYPE_VIDEO_AVC, CodecProfileLevel.AVCProfileMain, 8, null))
    assertTrue(supportsVideoProfile(MediaFormat.MIMETYPE_VIDEO_AVC, CodecProfileLevel.AVCProfileHigh10, 10, null))
    assertFalse(supportsVideoProfile(MediaFormat.MIMETYPE_VIDEO_AVC, CodecProfileLevel.AVCProfileHigh, 10, null))
    assertTrue(supportsVideoProfile(MediaFormat.MIMETYPE_VIDEO_VP9, CodecProfileLevel.VP9Profile0, 8, null))
    assertTrue(supportsVideoProfile(MediaFormat.MIMETYPE_VIDEO_VP9, CodecProfileLevel.VP9Profile2HDR, 10, "HDR10"))
    assertFalse(supportsVideoProfile(MediaFormat.MIMETYPE_VIDEO_VP9, CodecProfileLevel.VP9Profile2HDR, 10, "HDR10Plus"))
    assertTrue(supportsVideoProfile(MediaFormat.MIMETYPE_VIDEO_VP9, CodecProfileLevel.VP9Profile2HDR10Plus, 10, "HDR10Plus"))
    assertTrue(supportsVideoProfile(MediaFormat.MIMETYPE_VIDEO_VP9, CodecProfileLevel.VP9Profile2, 10, "HLG"))
    assertTrue(supportsVideoProfile(MimeTypes.VIDEO_VC1, 0, 8, null))

    assertTrue(MimeTypes.AUDIO_E_AC3_JOC in audioMimesFor("eac3"))
    assertTrue(MimeTypes.AUDIO_DTS_X in audioMimesFor("dts"))
    assertTrue(MimeTypes.AUDIO_TRUEHD in audioMimesFor("truehd"))
    assertTrue("audio/mlp" in audioMimesFor("mlp"))
    assertTrue(MimeTypes.AUDIO_FLAC in audioMimesFor("flac"))
    assertTrue(MimeTypes.AUDIO_RAW in audioMimesFor("pcm_s24le"))

    assertEquals(MimeTypes.APPLICATION_PGS, imageSubtitleMimeFor("pgs"))
    assertEquals(MimeTypes.APPLICATION_VOBSUB, imageSubtitleMimeFor("vobsub"))
    assertEquals(MimeTypes.APPLICATION_DVBSUBS, imageSubtitleMimeFor("dvbsub"))
    assertNull(imageSubtitleMimeFor("unknown"))
  }

  @Test fun mpvAudioPlanSupports51And71Ac3EncodingPassthroughAndBoost() {
    val ac3Route = AudioRoute(ac3 = true, stereo = false, pinAc3 = false, eac3 = true)
    // 7.1 TrueHD encodes to AC-3 5.1 with centre boost
    assertEquals(MpvAudio(stereo = false, encoded = true, passthrough = 0, boost = 6),
      mpvAudioPlan(ac3Route, 8, "truehd", 6))
    // 7.1 E-AC-3 passes through when boost is 0, encodes when boost > 0
    assertEquals(MpvAudio(stereo = false, encoded = true, passthrough = 2, boost = 0),
      mpvAudioPlan(ac3Route, 8, "eac3", 0))
    assertEquals(MpvAudio(stereo = false, encoded = true, passthrough = 0, boost = 4),
      mpvAudioPlan(ac3Route, 8, "eac3", 4))
    // Stereo never triggers surround encode or boost
    assertEquals(MpvAudio(stereo = true, encoded = false, passthrough = 0, boost = 0),
      mpvAudioPlan(ac3Route, 2, "aac", 6))
    // Forced stereo route keeps boost for >=6ch downmix without encoding
    val stereoRoute = AudioRoute(ac3 = false, stereo = true, pinAc3 = false, eac3 = false)
    assertEquals(MpvAudio(stereo = true, encoded = false, passthrough = 0, boost = 5),
      mpvAudioPlan(stereoRoute, 8, "dts", 5))
  }

  @UnstableApi
  @Test fun media3FlagsDisableCanaryAudioSkipFlush() {
    var canary: Boolean? = null
    val disabled = mutableListOf<Int>()
    configureMedia3Flags(
      setCanaryMode = { canary = it },
      disableFlag = { disabled.add(it) },
    )
    assertEquals(false, canary)
    assertTrue(Flags.FLAG_SKIP_AUDIO_TRACK_FLUSH_BEFORE_RELEASE in disabled)
  }
}
