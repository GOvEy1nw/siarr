/*
 * Copyright (C) 2016 The Android Open Source Project
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package androidx.media3.decoder.ffmpeg;

import static androidx.media3.exoplayer.audio.AudioSink.SINK_FORMAT_SUPPORTED_DIRECTLY;
import static androidx.media3.exoplayer.audio.AudioSink.SINK_FORMAT_SUPPORTED_WITH_TRANSCODING;
import static androidx.media3.exoplayer.audio.AudioSink.SINK_FORMAT_UNSUPPORTED;
import static com.google.common.base.Preconditions.checkNotNull;

import android.content.Context;
import android.os.Handler;
import androidx.annotation.Nullable;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.util.TraceUtil;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.common.util.Util;
import androidx.media3.decoder.CryptoConfig;
import androidx.media3.exoplayer.audio.AudioRendererEventListener;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.AudioSink.SinkFormatSupport;
import androidx.media3.exoplayer.audio.DecoderAudioRenderer;
import androidx.media3.exoplayer.audio.DefaultAudioSink;
import androidx.media3.exoplayer.audio.ForwardingAudioSink;
import java.nio.ByteBuffer;

/**
 * Decodes and renders audio using FFmpeg, with optional on-device AC-3 5.1 encoding, stereo
 * downmix, and centre-channel dialogue boost.
 */
@UnstableApi
public final class FfmpegAudioRenderer extends DecoderAudioRenderer<FfmpegAudioDecoder> {

  private static final String TAG = "FfmpegAudioRenderer";

  private static final int NUM_BUFFERS = 16;
  private static final int DEFAULT_INPUT_BUFFER_SIZE = 960 * 6;

  private volatile boolean ac3TranscodeEnabled;
  private volatile boolean stereoDownmixEnabled;
  private volatile int centreBoostDb;
  private volatile boolean processingOnly;
  @Nullable private volatile FfmpegAudioDecoder activeDecoder;

  @SuppressWarnings("deprecation")
  @Deprecated
  public FfmpegAudioRenderer() {
    this(/* eventHandler= */ null, /* eventListener= */ null);
  }

  public FfmpegAudioRenderer(Context context) {
    this(context, /* eventHandler= */ null, /* eventListener= */ null);
  }

  @SuppressWarnings("deprecation")
  @Deprecated
  public FfmpegAudioRenderer(
      @Nullable Handler eventHandler,
      @Nullable AudioRendererEventListener eventListener,
      AudioProcessor... audioProcessors) {
    this(
        eventHandler,
        eventListener,
        new DefaultAudioSink.Builder().setAudioProcessors(audioProcessors).build());
  }

  public FfmpegAudioRenderer(
      Context context,
      @Nullable Handler eventHandler,
      @Nullable AudioRendererEventListener eventListener,
      AudioProcessor... audioProcessors) {
    this(
        eventHandler,
        eventListener,
        new DefaultAudioSink.Builder(context).setAudioProcessors(audioProcessors).build());
  }

  public FfmpegAudioRenderer(
      @Nullable Handler eventHandler,
      @Nullable AudioRendererEventListener eventListener,
      AudioSink audioSink) {
    super(eventHandler, eventListener, new Ac3FrameCountingAudioSink(audioSink));
  }

  public void setAc3TranscodeEnabled(boolean enabled) {
    this.ac3TranscodeEnabled = enabled;
  }

  public void setStereoDownmixEnabled(boolean enabled) {
    this.stereoDownmixEnabled = enabled;
  }

  public void setCentreBoostDb(int boostDb) {
    int clamped = Math.max(0, Math.min(12, boostDb));
    this.centreBoostDb = clamped;
    FfmpegAudioDecoder decoder = activeDecoder;
    if (decoder != null) {
      decoder.setCentreBoostDb(clamped);
    }
  }

  /**
   * When enabled, this renderer only accepts tracks that actively need FFmpeg processing (AC-3 5.1
   * encoding, stereo downmix, or centre boost), declining all other tracks so MediaCodec handles
   * native passthrough and hardware decoding.
   */
  public void setProcessingOnly(boolean processingOnly) {
    this.processingOnly = processingOnly;
  }

  @Override
  public String getName() {
    return TAG;
  }

  @Override
  protected void onDisabled() {
    try {
      super.onDisabled();
    } finally {
      activeDecoder = null;
    }
  }

  @Override
  protected @C.FormatSupport int supportsFormatInternal(Format format) {
    String mimeType = checkNotNull(format.sampleMimeType);
    if (!FfmpegLibrary.isAvailable() || !MimeTypes.isAudio(mimeType)) {
      return C.FORMAT_UNSUPPORTED_TYPE;
    }
    if (!FfmpegLibrary.supportsFormat(mimeType)) {
      return C.FORMAT_UNSUPPORTED_SUBTYPE;
    }

    int outputMode = resolveOutputMode(format);
    boolean activeProcessing =
        outputMode == FfmpegAudioDecoder.OUTPUT_MODE_AC3_5_1
            || outputMode == FfmpegAudioDecoder.OUTPUT_MODE_STEREO_DOWNMIX
            || shouldApplyCentreBoost(format);

    if (processingOnly && !activeProcessing) {
      return C.FORMAT_UNSUPPORTED_SUBTYPE;
    }

    // Never hijack native AC-3 / E-AC-3 when we aren't boosting or downmixing them.
    if (!activeProcessing && isNativeDolbyDigital(mimeType)) {
      return C.FORMAT_UNSUPPORTED_SUBTYPE;
    }

    boolean sinkSupported;
    if (outputMode == FfmpegAudioDecoder.OUTPUT_MODE_AC3_5_1) {
      if (!FfmpegLibrary.supportsAc3Encoding()) {
        return C.FORMAT_UNSUPPORTED_SUBTYPE;
      }
      int ac3Rate = selectAc3SampleRate(format.sampleRate);
      sinkSupported =
          sinkSupportsFormat(
              new Format.Builder()
                  .setSampleMimeType(MimeTypes.AUDIO_AC3)
                  .setChannelCount(6)
                  .setSampleRate(ac3Rate)
                  .build());
    } else if (outputMode == FfmpegAudioDecoder.OUTPUT_MODE_STEREO_DOWNMIX) {
      int outChannels = format.channelCount > 2 ? 2 : Math.max(1, format.channelCount);
      int sampleRate = format.sampleRate > 0 ? format.sampleRate : 48000;
      sinkSupported =
          sinkSupportsFormat(Util.getPcmFormat(C.ENCODING_PCM_16BIT, outChannels, sampleRate))
              || sinkSupportsFormat(
                  Util.getPcmFormat(C.ENCODING_PCM_FLOAT, outChannels, sampleRate));
    } else {
      sinkSupported =
          sinkSupportsFormat(format, C.ENCODING_PCM_16BIT)
              || sinkSupportsFormat(format, C.ENCODING_PCM_FLOAT);
    }

    if (!sinkSupported) {
      return C.FORMAT_UNSUPPORTED_SUBTYPE;
    }
    if (format.cryptoType != C.CRYPTO_TYPE_NONE) {
      return C.FORMAT_UNSUPPORTED_DRM;
    }
    return C.FORMAT_HANDLED;
  }

  @Override
  public @AdaptiveSupport int supportsMixedMimeTypeAdaptation() {
    return ADAPTIVE_NOT_SEAMLESS;
  }

  @Override
  protected FfmpegAudioDecoder createDecoder(Format format, @Nullable CryptoConfig cryptoConfig)
      throws FfmpegDecoderException {
    TraceUtil.beginSection("createFfmpegAudioDecoder");
    int initialInputBufferSize =
        format.maxInputSize != Format.NO_VALUE ? format.maxInputSize : DEFAULT_INPUT_BUFFER_SIZE;
    int outputMode = resolveOutputMode(format);
    boolean outputFloat =
        outputMode != FfmpegAudioDecoder.OUTPUT_MODE_AC3_5_1
            && shouldOutputFloat(format, outputMode);
    FfmpegAudioDecoder decoder =
        new FfmpegAudioDecoder(
            format,
            NUM_BUFFERS,
            NUM_BUFFERS,
            initialInputBufferSize,
            outputFloat,
            outputMode,
            centreBoostDb);
    activeDecoder = decoder;
    TraceUtil.endSection();
    return decoder;
  }

  @Override
  protected Format getOutputFormat(FfmpegAudioDecoder decoder) {
    checkNotNull(decoder);
    if (decoder.isAc3Output()) {
      return new Format.Builder()
          .setSampleMimeType(MimeTypes.AUDIO_AC3)
          .setChannelCount(decoder.getChannelCount())
          .setSampleRate(decoder.getSampleRate())
          .build();
    }
    return new Format.Builder()
        .setSampleMimeType(MimeTypes.AUDIO_RAW)
        .setChannelCount(decoder.getChannelCount())
        .setSampleRate(decoder.getSampleRate())
        .setPcmEncoding(decoder.getEncoding())
        .build();
  }

  private int resolveOutputMode(Format format) {
    String mimeType = checkNotNull(format.sampleMimeType);
    boolean multichannel = isMultichannelOrSurroundCodec(format, mimeType);
    if (stereoDownmixEnabled) {
      return multichannel
          ? FfmpegAudioDecoder.OUTPUT_MODE_STEREO_DOWNMIX
          : FfmpegAudioDecoder.OUTPUT_MODE_PCM;
    }
    if (ac3TranscodeEnabled && multichannel && FfmpegLibrary.supportsAc3Encoding()) {
      if (!isNativeDolbyDigital(mimeType) || shouldApplyCentreBoost(format)) {
        return FfmpegAudioDecoder.OUTPUT_MODE_AC3_5_1;
      }
    }
    return FfmpegAudioDecoder.OUTPUT_MODE_PCM;
  }

  private boolean shouldApplyCentreBoost(Format format) {
    return centreBoostDb > 0 && format.channelCount >= 6;
  }

  private static boolean isNativeDolbyDigital(String mimeType) {
    return MimeTypes.AUDIO_AC3.equals(mimeType)
        || MimeTypes.AUDIO_E_AC3.equals(mimeType)
        || MimeTypes.AUDIO_E_AC3_JOC.equals(mimeType);
  }

  private static boolean isMultichannelOrSurroundCodec(Format format, String mimeType) {
    if (format.channelCount > 2) {
      return true;
    }
    if (format.channelCount <= 0) {
      return MimeTypes.AUDIO_DTS.equals(mimeType)
          || MimeTypes.AUDIO_DTS_HD.equals(mimeType)
          || MimeTypes.AUDIO_DTS_EXPRESS.equals(mimeType)
          || MimeTypes.AUDIO_DTS_X.equals(mimeType)
          || MimeTypes.AUDIO_TRUEHD.equals(mimeType)
          || "audio/mlp".equals(mimeType);
    }
    return false;
  }

  private static int selectAc3SampleRate(int inputSampleRate) {
    if (inputSampleRate == 48000 || inputSampleRate == 44100 || inputSampleRate == 32000) {
      return inputSampleRate;
    }
    return 48000;
  }

  private boolean sinkSupportsFormat(Format inputFormat, @C.PcmEncoding int pcmEncoding) {
    return sinkSupportsFormat(
        Util.getPcmFormat(pcmEncoding, inputFormat.channelCount, inputFormat.sampleRate));
  }

  private boolean shouldOutputFloat(Format inputFormat, int outputMode) {
    int outChannels =
        (outputMode == FfmpegAudioDecoder.OUTPUT_MODE_STEREO_DOWNMIX
                && inputFormat.channelCount > 2)
            ? 2
            : inputFormat.channelCount;
    int sampleRate = inputFormat.sampleRate > 0 ? inputFormat.sampleRate : 48000;
    if (!sinkSupportsFormat(Util.getPcmFormat(C.ENCODING_PCM_16BIT, outChannels, sampleRate))) {
      return true;
    }

    @SinkFormatSupport
    int formatSupport =
        getSinkFormatSupport(Util.getPcmFormat(C.ENCODING_PCM_FLOAT, outChannels, sampleRate));
    switch (formatSupport) {
      case SINK_FORMAT_SUPPORTED_DIRECTLY:
        return !MimeTypes.AUDIO_AC3.equals(inputFormat.sampleMimeType) || centreBoostDb > 0;
      case SINK_FORMAT_UNSUPPORTED:
      case SINK_FORMAT_SUPPORTED_WITH_TRANSCODING:
      default:
        return false;
    }
  }

  /**
   * Counts AC-3 syncframes in multi-frame output buffers (e.g. from large FLAC/TrueHD packets) so
   * DefaultAudioSink tracks submitted/written encoded frames accurately instead of assuming 1.
   */
  private static final class Ac3FrameCountingAudioSink extends ForwardingAudioSink {
    private boolean isAc3Configured;

    // ATSC A/52 Table 5.18 frame sizes in 16-bit words for 48/44.1/32 kHz (bitrates 32..640 kbps).
    private static final int[] AC3_WORDS_48K = {
      64, 64, 80, 80, 96, 96, 112, 112, 128, 128, 160, 160, 192, 192, 224, 224, 256, 256, 320, 320,
      384, 384, 448, 448, 512, 512, 640, 640, 768, 768, 896, 896, 1024, 1024, 1152, 1152, 1280, 1280
    };
    private static final int[] AC3_WORDS_44K = {
      69, 70, 87, 88, 104, 105, 121, 122, 139, 140, 174, 175, 208, 209, 243, 244, 278, 279, 348,
      349, 417, 418, 487, 488, 557, 558, 696, 697, 835, 836, 975, 976, 1114, 1115, 1253, 1254, 1393,
      1394
    };
    private static final int[] AC3_WORDS_32K = {
      96, 96, 120, 120, 144, 144, 168, 168, 192, 192, 240, 240, 288, 288, 336, 336, 384, 384, 480,
      480, 576, 576, 672, 672, 768, 768, 960, 960, 1152, 1152, 1344, 1344, 1536, 1536, 1728, 1728,
      1920, 1920
    };

    Ac3FrameCountingAudioSink(AudioSink audioSink) {
      super(audioSink);
    }

    @Override
    public void configure(AudioSinkConfig audioSinkConfig) throws ConfigurationException {
      isAc3Configured = MimeTypes.AUDIO_AC3.equals(audioSinkConfig.format.sampleMimeType);
      super.configure(audioSinkConfig);
    }

    @Override
    public boolean handleBuffer(
        ByteBuffer buffer, long presentationTimeUs, int encodedAccessUnitCount)
        throws InitializationException, WriteException {
      int unitCount = encodedAccessUnitCount;
      if (isAc3Configured && encodedAccessUnitCount == 1) {
        int counted = countAc3Syncframes(buffer);
        if (counted > 1) {
          unitCount = counted;
        }
      }
      return super.handleBuffer(buffer, presentationTimeUs, unitCount);
    }

    private static int countAc3Syncframes(ByteBuffer buffer) {
      int pos = buffer.position();
      int limit = buffer.limit();
      int count = 0;
      while (pos + 5 <= limit) {
        if ((buffer.get(pos) & 0xFF) != 0x0B || (buffer.get(pos + 1) & 0xFF) != 0x77) {
          break;
        }
        int fscodFrmsize = buffer.get(pos + 4) & 0xFF;
        int fscod = (fscodFrmsize >> 6) & 0x03;
        int frmsizecod = fscodFrmsize & 0x3F;
        if (fscod > 2 || frmsizecod >= AC3_WORDS_48K.length) {
          break;
        }
        int words =
            fscod == 0
                ? AC3_WORDS_48K[frmsizecod]
                : (fscod == 1 ? AC3_WORDS_44K[frmsizecod] : AC3_WORDS_32K[frmsizecod]);
        int frameBytes = words * 2;
        if (frameBytes <= 0 || pos + frameBytes > limit) {
          break;
        }
        pos += frameBytes;
        count++;
      }
      return count;
    }
  }
}
