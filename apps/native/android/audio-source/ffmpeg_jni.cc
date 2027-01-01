/*
 * Copyright (C) 2016 The Android Open Source Project
 * Modifications for siarr (AC-3 5.1 encoding, stereo downmix, centre channel boost):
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
#include <android/log.h>
#include <jni.h>
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

extern "C" {
#ifdef __cplusplus
#define __STDC_CONSTANT_MACROS
#endif
#include <libavcodec/avcodec.h>
#include <libavutil/audio_fifo.h>
#include <libavutil/channel_layout.h>
#include <libavutil/downmix_info.h>
#include <libavutil/error.h>
#include <libavutil/opt.h>
#include <libswresample/swresample.h>
}

#define LOG_TAG "ffmpeg_jni"
#define LOGE(...) \
  ((void)__android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__))
#define LOGD(...) \
  ((void)__android_log_print(ANDROID_LOG_DEBUG, LOG_TAG, __VA_ARGS__))

#define LIBRARY_FUNC(RETURN_TYPE, NAME, ...)                               \
  extern "C" {                                                             \
  JNIEXPORT RETURN_TYPE                                                    \
  Java_androidx_media3_decoder_ffmpeg_FfmpegLibrary_##NAME(JNIEnv* env,    \
                                                           jobject thiz,   \
                                                           ##__VA_ARGS__); \
  }                                                                        \
  JNIEXPORT RETURN_TYPE                                                    \
  Java_androidx_media3_decoder_ffmpeg_FfmpegLibrary_##NAME(                \
      JNIEnv* env, jobject thiz, ##__VA_ARGS__)

#define AUDIO_DECODER_FUNC(RETURN_TYPE, NAME, ...)               \
  extern "C" {                                                   \
  JNIEXPORT RETURN_TYPE                                          \
  Java_androidx_media3_decoder_ffmpeg_FfmpegAudioDecoder_##NAME( \
      JNIEnv* env, jobject thiz, ##__VA_ARGS__);                 \
  }                                                              \
  JNIEXPORT RETURN_TYPE                                          \
  Java_androidx_media3_decoder_ffmpeg_FfmpegAudioDecoder_##NAME( \
      JNIEnv* env, jobject thiz, ##__VA_ARGS__)

#define ERROR_STRING_BUFFER_LENGTH 256

static const AVSampleFormat OUTPUT_FORMAT_PCM_16BIT = AV_SAMPLE_FMT_S16;
static const AVSampleFormat OUTPUT_FORMAT_PCM_FLOAT = AV_SAMPLE_FMT_FLT;

static const int OUTPUT_MODE_PCM = 0;
static const int OUTPUT_MODE_STEREO_DOWNMIX = 1;
static const int OUTPUT_MODE_AC3_5_1 = 2;

static const int AUDIO_DECODER_ERROR_INVALID_DATA = -1;
static const int AUDIO_DECODER_ERROR_OTHER = -2;

static const double kDefaultCenterMixLevel = 0.7071067811865476;  // -3 dB
static const float kLimiterCeiling = 0.98f;
static const float kLimiterReleaseSeconds = 0.10f;
static const int kAc3BitrateBps = 640000;

struct PeakLimiter {
  float gain;
};

struct DecoderContext {
  AVCodecContext* codec_context;
  SwrContext* resample_context;
  int output_mode;
  bool output_float;

  AVChannelLayout input_layout;
  AVChannelLayout output_layout;
  bool has_input_layout;
  bool has_output_layout;
  AVSampleFormat configured_in_fmt;
  int configured_in_rate;
  AVSampleFormat configured_swr_out_fmt;
  int configured_out_rate;
  double configured_center_mix;

  PeakLimiter limiter;

  // AC-3 encoder state (only allocated when output_mode == OUTPUT_MODE_AC3_5_1)
  AVCodecContext* encoder_context;
  AVAudioFifo* fifo;
  AVFrame* encoder_frame;
  AVPacket* encoder_packet;
  bool encoder_initialized;
};

static jmethodID growOutputBufferMethod;

static const AVCodec* getDecoderByName(JNIEnv* env, jstring codecName);
static const AVCodec* getEncoderByName(JNIEnv* env, jstring codecName);
static DecoderContext* createContext(JNIEnv* env, const AVCodec* codec,
                                     jbyteArray extraData, jboolean outputFloat,
                                     jint rawSampleRate, jint rawChannelCount,
                                     jint outputMode);
static void releaseContext(DecoderContext* ctx);
static void clearResamplerAndEncoder(DecoderContext* ctx);
static int transformError(int errorNumber);
static void logError(const char* functionName, int errorNumber);

struct GrowOutputBufferCallback {
  uint8_t* operator()(int requiredSize) const {
    jobject newOutputData = env->CallObjectMethod(
        thiz, growOutputBufferMethod, decoderOutputBuffer, requiredSize);
    if (env->ExceptionCheck()) {
      LOGE("growOutputBuffer() failed");
      env->ExceptionDescribe();
      return nullptr;
    }
    return static_cast<uint8_t*>(env->GetDirectBufferAddress(newOutputData));
  }

  JNIEnv* env;
  jobject thiz;
  jobject decoderOutputBuffer;
};

static inline void resetLimiter(PeakLimiter* limiter) {
  if (limiter) {
    limiter->gain = 1.0f;
  }
}

static inline float clampSample(float v) {
  if (v > kLimiterCeiling) return kLimiterCeiling;
  if (v < -kLimiterCeiling) return -kLimiterCeiling;
  return v;
}

static inline float computeReleaseCoeff(int sampleRate) {
  float rate = sampleRate > 0 ? static_cast<float>(sampleRate) : 48000.0f;
  return expf(-1.0f / (kLimiterReleaseSeconds * rate));
}

static void limitInterleavedFloat(PeakLimiter* limiter, float* samples,
                                  int frameCount, int channelCount,
                                  int sampleRate) {
  if (!limiter || !samples || frameCount <= 0 || channelCount <= 0) return;
  const float releaseCoeff = computeReleaseCoeff(sampleRate);
  float gain = limiter->gain;
  for (int f = 0; f < frameCount; ++f) {
    float* frame = samples + f * channelCount;
    float peak = 0.0f;
    for (int c = 0; c < channelCount; ++c) {
      float a = fabsf(frame[c]);
      if (a > peak) peak = a;
    }
    float target = (peak > kLimiterCeiling) ? (kLimiterCeiling / peak) : 1.0f;
    if (target < gain) {
      gain = target;
    } else {
      gain = 1.0f - (1.0f - gain) * releaseCoeff;
    }
    if (gain < 0.9999f) {
      for (int c = 0; c < channelCount; ++c) {
        frame[c] = clampSample(frame[c] * gain);
      }
    }
  }
  limiter->gain = gain;
}

static void limitPlanarFloat(PeakLimiter* limiter, uint8_t** planes,
                             int frameCount, int channelCount, int sampleRate) {
  if (!limiter || !planes || frameCount <= 0 || channelCount <= 0) return;
  const float releaseCoeff = computeReleaseCoeff(sampleRate);
  float gain = limiter->gain;
  for (int f = 0; f < frameCount; ++f) {
    float peak = 0.0f;
    for (int c = 0; c < channelCount; ++c) {
      float a = fabsf(reinterpret_cast<float*>(planes[c])[f]);
      if (a > peak) peak = a;
    }
    float target = (peak > kLimiterCeiling) ? (kLimiterCeiling / peak) : 1.0f;
    if (target < gain) {
      gain = target;
    } else {
      gain = 1.0f - (1.0f - gain) * releaseCoeff;
    }
    if (gain < 0.9999f) {
      for (int c = 0; c < channelCount; ++c) {
        float* ch = reinterpret_cast<float*>(planes[c]);
        ch[f] = clampSample(ch[f] * gain);
      }
    }
  }
  limiter->gain = gain;
}

static void convertFloatToS16(const float* src, int16_t* dst, int sampleCount) {
  for (int i = 0; i < sampleCount; ++i) {
    float v = src[i];
    if (v > 1.0f) v = 1.0f;
    if (v < -1.0f) v = -1.0f;
    long scaled = lrintf(v * 32767.0f);
    if (scaled > 32767L) scaled = 32767L;
    if (scaled < -32768L) scaled = -32768L;
    dst[i] = static_cast<int16_t>(scaled);
  }
}

static inline int selectAc3SampleRate(int inputSampleRate) {
  if (inputSampleRate == 48000 || inputSampleRate == 44100 ||
      inputSampleRate == 32000) {
    return inputSampleRate;
  }
  return 48000;
}

static bool resolveInputChannelLayout(AVCodecContext* codecCtx, AVFrame* frame,
                                      AVChannelLayout* outLayout) {
  if (frame->ch_layout.nb_channels > 0) {
    return av_channel_layout_copy(outLayout, &frame->ch_layout) >= 0;
  }
  if (codecCtx->ch_layout.nb_channels > 0) {
    return av_channel_layout_copy(outLayout, &codecCtx->ch_layout) >= 0;
  }
  return false;
}

static bool hasFrontCenterChannel(const AVChannelLayout* layout) {
  return layout &&
         av_channel_layout_index_from_channel(layout, AV_CHAN_FRONT_CENTER) >=
             0;
}

static double computeDownmixCenterMixLevel(AVFrame* frame, int centreBoostDb) {
  double base = kDefaultCenterMixLevel;
  AVFrameSideData* sideData =
      av_frame_get_side_data(frame, AV_FRAME_DATA_DOWNMIX_INFO);
  if (sideData && sideData->size >= sizeof(AVDownmixInfo)) {
    const AVDownmixInfo* info =
        reinterpret_cast<const AVDownmixInfo*>(sideData->data);
    if (info->center_mix_level > 0.0) {
      base = info->center_mix_level;
    }
  }
  if (centreBoostDb <= 0) {
    return base;
  }
  return base * pow(10.0, static_cast<double>(centreBoostDb) / 20.0);
}

static int configurePipeline(DecoderContext* ctx, AVFrame* frame,
                             int centreBoostDb) {
  AVCodecContext* codecCtx = ctx->codec_context;
  AVChannelLayout inputLayout = {};
  if (!resolveInputChannelLayout(codecCtx, frame, &inputLayout)) {
    LOGE("Unable to resolve input channel layout.");
    return AUDIO_DECODER_ERROR_OTHER;
  }

  int inputRate =
      frame->sample_rate > 0 ? frame->sample_rate : codecCtx->sample_rate;
  if (inputRate <= 0) {
    inputRate = 48000;
  }
  AVSampleFormat inputFmt = static_cast<AVSampleFormat>(frame->format);

  AVChannelLayout outputLayout = {};
  AVSampleFormat swrOutFmt = AV_SAMPLE_FMT_S16;
  int outputRate = inputRate;
  double centerMixLevel = -1.0;

  if (ctx->output_mode == OUTPUT_MODE_AC3_5_1) {
    AVChannelLayout fiveOne = AV_CHANNEL_LAYOUT_5POINT1;
    av_channel_layout_copy(&outputLayout, &fiveOne);
    swrOutFmt = AV_SAMPLE_FMT_FLTP;
    outputRate = selectAc3SampleRate(inputRate);
  } else if (ctx->output_mode == OUTPUT_MODE_STEREO_DOWNMIX &&
             inputLayout.nb_channels > 2) {
    AVChannelLayout stereo = AV_CHANNEL_LAYOUT_STEREO;
    av_channel_layout_copy(&outputLayout, &stereo);
    swrOutFmt = AV_SAMPLE_FMT_FLT;  // Limit in float before optional S16
    centerMixLevel = computeDownmixCenterMixLevel(frame, centreBoostDb);
  } else {
    av_channel_layout_copy(&outputLayout, &inputLayout);
    bool willBoostPcm = centreBoostDb > 0 && outputLayout.nb_channels >= 3 &&
                        hasFrontCenterChannel(&outputLayout);
    swrOutFmt = (ctx->output_float || willBoostPcm) ? OUTPUT_FORMAT_PCM_FLOAT
                                                    : OUTPUT_FORMAT_PCM_16BIT;
  }

  bool needsReconfigure =
      !ctx->resample_context || !ctx->has_input_layout ||
      !ctx->has_output_layout ||
      av_channel_layout_compare(&ctx->input_layout, &inputLayout) != 0 ||
      av_channel_layout_compare(&ctx->output_layout, &outputLayout) != 0 ||
      ctx->configured_in_fmt != inputFmt ||
      ctx->configured_in_rate != inputRate ||
      ctx->configured_swr_out_fmt != swrOutFmt ||
      ctx->configured_out_rate != outputRate ||
      fabs(ctx->configured_center_mix - centerMixLevel) > 1e-6;

  if (!needsReconfigure) {
    av_channel_layout_uninit(&inputLayout);
    av_channel_layout_uninit(&outputLayout);
    return 0;
  }

  clearResamplerAndEncoder(ctx);

  SwrContext* swr = nullptr;
  int res = swr_alloc_set_opts2(&swr, &outputLayout, swrOutFmt, outputRate,
                                &inputLayout, inputFmt, inputRate, 0, nullptr);
  if (res < 0) {
    logError("swr_alloc_set_opts2", res);
    av_channel_layout_uninit(&inputLayout);
    av_channel_layout_uninit(&outputLayout);
    return transformError(res);
  }

  if (centerMixLevel > 0.0) {
    av_opt_set_double(swr, "center_mix_level", centerMixLevel, 0);
  }

  res = swr_init(swr);
  if (res < 0) {
    logError("swr_init", res);
    swr_free(&swr);
    av_channel_layout_uninit(&inputLayout);
    av_channel_layout_uninit(&outputLayout);
    return transformError(res);
  }

  ctx->resample_context = swr;
  av_channel_layout_copy(&ctx->input_layout, &inputLayout);
  av_channel_layout_copy(&ctx->output_layout, &outputLayout);
  ctx->has_input_layout = true;
  ctx->has_output_layout = true;
  ctx->configured_in_fmt = inputFmt;
  ctx->configured_in_rate = inputRate;
  ctx->configured_swr_out_fmt = swrOutFmt;
  ctx->configured_out_rate = outputRate;
  ctx->configured_center_mix = centerMixLevel;

  if (ctx->output_mode == OUTPUT_MODE_AC3_5_1) {
    const AVCodec* encoder = avcodec_find_encoder_by_name("ac3");
    if (!encoder) {
      encoder = avcodec_find_encoder(AV_CODEC_ID_AC3);
    }
    if (!encoder) {
      LOGE("AC-3 encoder not found. Check FFmpeg build options.");
      clearResamplerAndEncoder(ctx);
      av_channel_layout_uninit(&inputLayout);
      av_channel_layout_uninit(&outputLayout);
      return AUDIO_DECODER_ERROR_OTHER;
    }

    AVCodecContext* encCtx = avcodec_alloc_context3(encoder);
    if (!encCtx) {
      LOGE("Failed to allocate AC-3 encoder context.");
      clearResamplerAndEncoder(ctx);
      av_channel_layout_uninit(&inputLayout);
      av_channel_layout_uninit(&outputLayout);
      return AUDIO_DECODER_ERROR_OTHER;
    }
    encCtx->sample_fmt = AV_SAMPLE_FMT_FLTP;
    encCtx->sample_rate = outputRate;
    av_channel_layout_copy(&encCtx->ch_layout, &outputLayout);
    encCtx->bit_rate = kAc3BitrateBps;

    res = avcodec_open2(encCtx, encoder, nullptr);
    if (res < 0) {
      logError("avcodec_open2 (ac3 encoder)", res);
      avcodec_free_context(&encCtx);
      clearResamplerAndEncoder(ctx);
      av_channel_layout_uninit(&inputLayout);
      av_channel_layout_uninit(&outputLayout);
      return AUDIO_DECODER_ERROR_OTHER;
    }

    ctx->encoder_context = encCtx;
    ctx->fifo = av_audio_fifo_alloc(encCtx->sample_fmt,
                                    encCtx->ch_layout.nb_channels,
                                    encCtx->frame_size * 2);
    ctx->encoder_frame = av_frame_alloc();
    ctx->encoder_packet = av_packet_alloc();
    if (!ctx->fifo || !ctx->encoder_frame || !ctx->encoder_packet) {
      LOGE("Failed to allocate AC-3 encoder buffers.");
      clearResamplerAndEncoder(ctx);
      av_channel_layout_uninit(&inputLayout);
      av_channel_layout_uninit(&outputLayout);
      return AUDIO_DECODER_ERROR_OTHER;
    }
    ctx->encoder_frame->nb_samples = encCtx->frame_size;
    ctx->encoder_frame->format = encCtx->sample_fmt;
    av_channel_layout_copy(&ctx->encoder_frame->ch_layout, &encCtx->ch_layout);
    res = av_frame_get_buffer(ctx->encoder_frame, 0);
    if (res < 0) {
      logError("av_frame_get_buffer (ac3 encoder)", res);
      clearResamplerAndEncoder(ctx);
      av_channel_layout_uninit(&inputLayout);
      av_channel_layout_uninit(&outputLayout);
      return AUDIO_DECODER_ERROR_OTHER;
    }
    ctx->encoder_initialized = true;
  }

  av_channel_layout_uninit(&inputLayout);
  av_channel_layout_uninit(&outputLayout);
  return 0;
}

static int decodePacket(DecoderContext* ctx, AVPacket* packet,
                        uint8_t* outputBuffer, int outputSize,
                        int centreBoostDb,
                        GrowOutputBufferCallback growBuffer) {
  AVCodecContext* codecCtx = ctx->codec_context;
  int clampedBoostDb = centreBoostDb < 0 ? 0 : (centreBoostDb > 12 ? 12 : centreBoostDb);

  int result = avcodec_send_packet(codecCtx, packet);
  if (result) {
    logError("avcodec_send_packet", result);
    return transformError(result);
  }

  int outSize = 0;
  while (true) {
    AVFrame* frame = av_frame_alloc();
    if (!frame) {
      LOGE("Failed to allocate output frame.");
      return AUDIO_DECODER_ERROR_INVALID_DATA;
    }
    result = avcodec_receive_frame(codecCtx, frame);
    if (result) {
      av_frame_free(&frame);
      if (result == AVERROR(EAGAIN)) {
        break;
      }
      logError("avcodec_receive_frame", result);
      return transformError(result);
    }

    result = configurePipeline(ctx, frame, clampedBoostDb);
    if (result < 0) {
      av_frame_free(&frame);
      return result;
    }

    const int outChannels = ctx->output_layout.nb_channels;
    const int outRate = ctx->configured_out_rate;
    const int maxOutSamples =
        swr_get_out_samples(ctx->resample_context, frame->nb_samples);
    if (maxOutSamples <= 0) {
      av_frame_free(&frame);
      continue;
    }

    if (ctx->output_mode == OUTPUT_MODE_AC3_5_1) {
      uint8_t** planes =
          static_cast<uint8_t**>(calloc(outChannels, sizeof(uint8_t*)));
      if (!planes) {
        av_frame_free(&frame);
        return AUDIO_DECODER_ERROR_OTHER;
      }
      bool allocOk = true;
      for (int c = 0; c < outChannels; ++c) {
        planes[c] =
            static_cast<uint8_t*>(malloc(maxOutSamples * sizeof(float)));
        if (!planes[c]) allocOk = false;
      }
      if (!allocOk) {
        for (int c = 0; c < outChannels; ++c) free(planes[c]);
        free(planes);
        av_frame_free(&frame);
        return AUDIO_DECODER_ERROR_OTHER;
      }

      int converted =
          swr_convert(ctx->resample_context, planes, maxOutSamples,
                      const_cast<const uint8_t**>(frame->data),
                      frame->nb_samples);
      av_frame_free(&frame);
      if (converted < 0) {
        logError("swr_convert (ac3)", converted);
        for (int c = 0; c < outChannels; ++c) free(planes[c]);
        free(planes);
        return AUDIO_DECODER_ERROR_INVALID_DATA;
      }

      bool appliedBoost = false;
      if (clampedBoostDb > 0 && hasFrontCenterChannel(&ctx->input_layout)) {
        int fcIdx = av_channel_layout_index_from_channel(&ctx->output_layout,
                                                         AV_CHAN_FRONT_CENTER);
        if (fcIdx >= 0 && fcIdx < outChannels) {
          float gain = powf(10.0f, static_cast<float>(clampedBoostDb) / 20.0f);
          float* fc = reinterpret_cast<float*>(planes[fcIdx]);
          for (int s = 0; s < converted; ++s) {
            fc[s] *= gain;
          }
          appliedBoost = true;
        }
      }
      if (appliedBoost || ctx->input_layout.nb_channels > outChannels) {
        limitPlanarFloat(&ctx->limiter, planes, converted, outChannels,
                         outRate);
      }

      int writtenFifo = av_audio_fifo_write(
          ctx->fifo, reinterpret_cast<void**>(planes), converted);
      for (int c = 0; c < outChannels; ++c) free(planes[c]);
      free(planes);
      if (writtenFifo < converted) {
        LOGE("av_audio_fifo_write short write (%d < %d)", writtenFifo,
             converted);
        return AUDIO_DECODER_ERROR_OTHER;
      }

      while (av_audio_fifo_size(ctx->fifo) >=
             ctx->encoder_context->frame_size) {
        int ret = av_frame_make_writable(ctx->encoder_frame);
        if (ret < 0) {
          logError("av_frame_make_writable", ret);
          return AUDIO_DECODER_ERROR_OTHER;
        }
        int readSamples = av_audio_fifo_read(
            ctx->fifo, reinterpret_cast<void**>(ctx->encoder_frame->data),
            ctx->encoder_context->frame_size);
        if (readSamples < ctx->encoder_context->frame_size) {
          break;
        }
        ret = avcodec_send_frame(ctx->encoder_context, ctx->encoder_frame);
        if (ret < 0) {
          logError("avcodec_send_frame (ac3)", ret);
          return AUDIO_DECODER_ERROR_OTHER;
        }
        while (true) {
          ret = avcodec_receive_packet(ctx->encoder_context,
                                       ctx->encoder_packet);
          if (ret == AVERROR(EAGAIN) || ret == AVERROR_EOF) {
            break;
          } else if (ret < 0) {
            logError("avcodec_receive_packet (ac3)", ret);
            return AUDIO_DECODER_ERROR_OTHER;
          }
          int packetSize = ctx->encoder_packet->size;
          if (outSize + packetSize > outputSize) {
            outputSize = outSize + packetSize;
            uint8_t* newBase = growBuffer(outputSize);
            if (!newBase) {
              LOGE("Failed to grow output buffer during AC-3 encoding.");
              av_packet_unref(ctx->encoder_packet);
              return AUDIO_DECODER_ERROR_OTHER;
            }
            outputBuffer = newBase + outSize;
          }
          memcpy(outputBuffer, ctx->encoder_packet->data, packetSize);
          outputBuffer += packetSize;
          outSize += packetSize;
          av_packet_unref(ctx->encoder_packet);
        }
      }
    } else {
      const bool needsFloatDsp =
          (ctx->output_mode == OUTPUT_MODE_STEREO_DOWNMIX &&
           ctx->input_layout.nb_channels > 2) ||
          (clampedBoostDb > 0 && outChannels >= 3 &&
           hasFrontCenterChannel(&ctx->output_layout));
      const AVSampleFormat finalFmt =
          ctx->output_float ? OUTPUT_FORMAT_PCM_FLOAT : OUTPUT_FORMAT_PCM_16BIT;
      const int finalSampleSize = av_get_bytes_per_sample(finalFmt);
      const int maxFinalBytes = finalSampleSize * outChannels * maxOutSamples;

      if (outSize + maxFinalBytes > outputSize) {
        outputSize = outSize + maxFinalBytes;
        uint8_t* newBase = growBuffer(outputSize);
        if (!newBase) {
          LOGE("Failed to reallocate output buffer.");
          av_frame_free(&frame);
          return AUDIO_DECODER_ERROR_OTHER;
        }
        outputBuffer = newBase + outSize;
      }

      if (needsFloatDsp && !ctx->output_float) {
        // Convert to temp float buffer, apply boost + limiter, then pack to S16.
        float* tmpFloat = static_cast<float*>(
            malloc(maxOutSamples * outChannels * sizeof(float)));
        if (!tmpFloat) {
          av_frame_free(&frame);
          return AUDIO_DECODER_ERROR_OTHER;
        }
        uint8_t* tmpPtr = reinterpret_cast<uint8_t*>(tmpFloat);
        int converted =
            swr_convert(ctx->resample_context, &tmpPtr, maxOutSamples,
                        const_cast<const uint8_t**>(frame->data),
                        frame->nb_samples);
        av_frame_free(&frame);
        if (converted < 0) {
          logError("swr_convert (dsp->s16)", converted);
          free(tmpFloat);
          return AUDIO_DECODER_ERROR_INVALID_DATA;
        }
        if (ctx->output_mode == OUTPUT_MODE_PCM && clampedBoostDb > 0) {
          int fcIdx = av_channel_layout_index_from_channel(&ctx->output_layout,
                                                           AV_CHAN_FRONT_CENTER);
          if (fcIdx >= 0 && fcIdx < outChannels) {
            float gain =
                powf(10.0f, static_cast<float>(clampedBoostDb) / 20.0f);
            for (int f = 0; f < converted; ++f) {
              tmpFloat[f * outChannels + fcIdx] *= gain;
            }
          }
        }
        limitInterleavedFloat(&ctx->limiter, tmpFloat, converted, outChannels,
                              outRate);
        convertFloatToS16(tmpFloat, reinterpret_cast<int16_t*>(outputBuffer),
                          converted * outChannels);
        free(tmpFloat);
        int writtenBytes = finalSampleSize * outChannels * converted;
        outputBuffer += writtenBytes;
        outSize += writtenBytes;
      } else {
        int converted =
            swr_convert(ctx->resample_context, &outputBuffer, maxOutSamples,
                        const_cast<const uint8_t**>(frame->data),
                        frame->nb_samples);
        av_frame_free(&frame);
        if (converted < 0) {
          logError("swr_convert", converted);
          return AUDIO_DECODER_ERROR_INVALID_DATA;
        }
        if (needsFloatDsp) {
          float* floatOut = reinterpret_cast<float*>(outputBuffer);
          if (ctx->output_mode == OUTPUT_MODE_PCM && clampedBoostDb > 0) {
            int fcIdx = av_channel_layout_index_from_channel(
                &ctx->output_layout, AV_CHAN_FRONT_CENTER);
            if (fcIdx >= 0 && fcIdx < outChannels) {
              float gain =
                  powf(10.0f, static_cast<float>(clampedBoostDb) / 20.0f);
              for (int f = 0; f < converted; ++f) {
                floatOut[f * outChannels + fcIdx] *= gain;
              }
            }
          }
          limitInterleavedFloat(&ctx->limiter, floatOut, converted, outChannels,
                                outRate);
        }
        int writtenBytes = finalSampleSize * outChannels * converted;
        outputBuffer += writtenBytes;
        outSize += writtenBytes;
      }
    }
  }
  return outSize;
}

jint JNI_OnLoad(JavaVM* vm, void* reserved) {
  JNIEnv* env;
  if (vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) != JNI_OK) {
    LOGE("JNI_OnLoad: GetEnv failed");
    return -1;
  }
  jclass clazz =
      env->FindClass("androidx/media3/decoder/ffmpeg/FfmpegAudioDecoder");
  if (!clazz) {
    LOGE("JNI_OnLoad: FindClass failed");
    return -1;
  }
  growOutputBufferMethod =
      env->GetMethodID(clazz, "growOutputBuffer",
                       "(Landroidx/media3/decoder/"
                       "SimpleDecoderOutputBuffer;I)Ljava/nio/ByteBuffer;");
  if (!growOutputBufferMethod) {
    LOGE("JNI_OnLoad: GetMethodID failed");
    return -1;
  }
  return JNI_VERSION_1_6;
}

LIBRARY_FUNC(jstring, ffmpegGetVersion) {
  return env->NewStringUTF(LIBAVCODEC_IDENT);
}

LIBRARY_FUNC(jint, ffmpegGetInputBufferPaddingSize) {
  return static_cast<jint>(AV_INPUT_BUFFER_PADDING_SIZE);
}

LIBRARY_FUNC(jboolean, ffmpegHasDecoder, jstring codecName) {
  return getDecoderByName(env, codecName) != nullptr ? JNI_TRUE : JNI_FALSE;
}

LIBRARY_FUNC(jboolean, ffmpegHasEncoder, jstring codecName) {
  return getEncoderByName(env, codecName) != nullptr ? JNI_TRUE : JNI_FALSE;
}

AUDIO_DECODER_FUNC(jlong, ffmpegInitialize, jstring codecName,
                   jbyteArray extraData, jboolean outputFloat,
                   jint rawSampleRate, jint rawChannelCount, jint outputMode) {
  const AVCodec* codec = getDecoderByName(env, codecName);
  if (!codec) {
    LOGE("Codec not found.");
    return 0L;
  }
  return reinterpret_cast<jlong>(createContext(env, codec, extraData,
                                               outputFloat, rawSampleRate,
                                               rawChannelCount, outputMode));
}

AUDIO_DECODER_FUNC(jint, ffmpegDecode, jlong context, jobject inputData,
                   jint inputSize, jobject decoderOutputBuffer,
                   jobject outputData, jint outputSize, jint centreBoostDb) {
  if (!context) {
    LOGE("Context must be non-NULL.");
    return -1;
  }
  if (!inputData || !decoderOutputBuffer || !outputData) {
    LOGE("Input and output buffers must be non-NULL.");
    return -1;
  }
  if (inputSize < 0 || outputSize < 0) {
    LOGE("Invalid buffer size: in=%d out=%d.", inputSize, outputSize);
    return -1;
  }
  uint8_t* inputBuffer =
      static_cast<uint8_t*>(env->GetDirectBufferAddress(inputData));
  uint8_t* outputBuffer =
      static_cast<uint8_t*>(env->GetDirectBufferAddress(outputData));
  AVPacket* packet = av_packet_alloc();
  if (!packet) {
    LOGE("Failed to allocate packet.");
    return -1;
  }
  packet->data = inputBuffer;
  packet->size = inputSize;
  const int ret = decodePacket(
      reinterpret_cast<DecoderContext*>(context), packet, outputBuffer,
      outputSize, centreBoostDb,
      GrowOutputBufferCallback{env, thiz, decoderOutputBuffer});
  av_packet_free(&packet);
  return ret;
}

AUDIO_DECODER_FUNC(jint, ffmpegGetChannelCount, jlong context) {
  if (!context) {
    LOGE("Context must be non-NULL.");
    return -1;
  }
  DecoderContext* ctx = reinterpret_cast<DecoderContext*>(context);
  if (ctx->has_output_layout) {
    return ctx->output_layout.nb_channels;
  }
  if (ctx->output_mode == OUTPUT_MODE_AC3_5_1) {
    return 6;
  }
  if (ctx->output_mode == OUTPUT_MODE_STEREO_DOWNMIX) {
    int inCh = ctx->codec_context->ch_layout.nb_channels;
    return inCh > 2 ? 2 : inCh;
  }
  return ctx->codec_context->ch_layout.nb_channels;
}

AUDIO_DECODER_FUNC(jint, ffmpegGetSampleRate, jlong context) {
  if (!context) {
    LOGE("Context must be non-NULL.");
    return -1;
  }
  DecoderContext* ctx = reinterpret_cast<DecoderContext*>(context);
  if (ctx->configured_out_rate > 0) {
    return ctx->configured_out_rate;
  }
  int rate = ctx->codec_context->sample_rate;
  if (ctx->output_mode == OUTPUT_MODE_AC3_5_1 && rate > 0) {
    return selectAc3SampleRate(rate);
  }
  return rate;
}

AUDIO_DECODER_FUNC(jlong, ffmpegReset, jlong jContext, jbyteArray extraData) {
  DecoderContext* ctx = reinterpret_cast<DecoderContext*>(jContext);
  if (!ctx || !ctx->codec_context) {
    LOGE("Tried to reset without a context.");
    return 0L;
  }
  AVCodecContext* codecCtx = ctx->codec_context;
  AVCodecID codecId = codecCtx->codec_id;
  if (codecId == AV_CODEC_ID_TRUEHD) {
    jboolean outputFloat = ctx->output_float ? JNI_TRUE : JNI_FALSE;
    jint outputMode = ctx->output_mode;
    releaseContext(ctx);
    const AVCodec* codec = avcodec_find_decoder(codecId);
    if (!codec) {
      LOGE("Unexpected error finding codec %d.", codecId);
      return 0L;
    }
    return reinterpret_cast<jlong>(
        createContext(env, codec, extraData, outputFloat, -1, -1, outputMode));
  }
  avcodec_flush_buffers(codecCtx);
  if (ctx->encoder_context) {
    avcodec_flush_buffers(ctx->encoder_context);
  }
  if (ctx->fifo) {
    av_audio_fifo_reset(ctx->fifo);
  }
  resetLimiter(&ctx->limiter);
  return reinterpret_cast<jlong>(ctx);
}

AUDIO_DECODER_FUNC(void, ffmpegRelease, jlong context) {
  if (context) {
    releaseContext(reinterpret_cast<DecoderContext*>(context));
  }
}

static const AVCodec* getDecoderByName(JNIEnv* env, jstring codecName) {
  if (!codecName) return nullptr;
  const char* chars = env->GetStringUTFChars(codecName, nullptr);
  const AVCodec* codec = avcodec_find_decoder_by_name(chars);
  env->ReleaseStringUTFChars(codecName, chars);
  return codec;
}

static const AVCodec* getEncoderByName(JNIEnv* env, jstring codecName) {
  if (!codecName) return nullptr;
  const char* chars = env->GetStringUTFChars(codecName, nullptr);
  const AVCodec* codec = avcodec_find_encoder_by_name(chars);
  env->ReleaseStringUTFChars(codecName, chars);
  return codec;
}

static DecoderContext* createContext(JNIEnv* env, const AVCodec* codec,
                                     jbyteArray extraData, jboolean outputFloat,
                                     jint rawSampleRate, jint rawChannelCount,
                                     jint outputMode) {
  DecoderContext* ctx =
      static_cast<DecoderContext*>(calloc(1, sizeof(DecoderContext)));
  if (!ctx) {
    LOGE("Failed to allocate DecoderContext.");
    return nullptr;
  }
  ctx->output_mode = outputMode;
  ctx->output_float = outputFloat != JNI_FALSE;
  ctx->configured_center_mix = -1.0;
  resetLimiter(&ctx->limiter);

  AVCodecContext* codecCtx = avcodec_alloc_context3(codec);
  if (!codecCtx) {
    LOGE("Failed to allocate AVCodecContext.");
    free(ctx);
    return nullptr;
  }
  ctx->codec_context = codecCtx;
  codecCtx->request_sample_fmt =
      (ctx->output_float || outputMode != OUTPUT_MODE_PCM)
          ? OUTPUT_FORMAT_PCM_FLOAT
          : OUTPUT_FORMAT_PCM_16BIT;
  if (extraData) {
    jsize size = env->GetArrayLength(extraData);
    codecCtx->extradata_size = size;
    codecCtx->extradata =
        static_cast<uint8_t*>(av_malloc(size + AV_INPUT_BUFFER_PADDING_SIZE));
    if (!codecCtx->extradata) {
      LOGE("Failed to allocate extradata.");
      releaseContext(ctx);
      return nullptr;
    }
    env->GetByteArrayRegion(extraData, 0, size,
                            reinterpret_cast<jbyte*>(codecCtx->extradata));
  }
  if (codecCtx->codec_id == AV_CODEC_ID_PCM_MULAW ||
      codecCtx->codec_id == AV_CODEC_ID_PCM_ALAW) {
    codecCtx->sample_rate = rawSampleRate;
    av_channel_layout_default(&codecCtx->ch_layout, rawChannelCount);
  }
  codecCtx->err_recognition = AV_EF_IGNORE_ERR;
  int result = avcodec_open2(codecCtx, codec, nullptr);
  if (result < 0) {
    logError("avcodec_open2", result);
    releaseContext(ctx);
    return nullptr;
  }
  return ctx;
}

static void clearResamplerAndEncoder(DecoderContext* ctx) {
  if (!ctx) return;
  if (ctx->resample_context) {
    swr_free(&ctx->resample_context);
  }
  if (ctx->has_input_layout) {
    av_channel_layout_uninit(&ctx->input_layout);
    ctx->has_input_layout = false;
  }
  if (ctx->has_output_layout) {
    av_channel_layout_uninit(&ctx->output_layout);
    ctx->has_output_layout = false;
  }
  ctx->configured_in_fmt = AV_SAMPLE_FMT_NONE;
  ctx->configured_in_rate = 0;
  ctx->configured_swr_out_fmt = AV_SAMPLE_FMT_NONE;
  ctx->configured_out_rate = 0;
  ctx->configured_center_mix = -1.0;

  if (ctx->encoder_context) {
    avcodec_free_context(&ctx->encoder_context);
  }
  if (ctx->fifo) {
    av_audio_fifo_free(ctx->fifo);
    ctx->fifo = nullptr;
  }
  if (ctx->encoder_frame) {
    av_frame_free(&ctx->encoder_frame);
  }
  if (ctx->encoder_packet) {
    av_packet_free(&ctx->encoder_packet);
  }
  ctx->encoder_initialized = false;
}

static void releaseContext(DecoderContext* ctx) {
  if (!ctx) return;
  clearResamplerAndEncoder(ctx);
  if (ctx->codec_context) {
    avcodec_free_context(&ctx->codec_context);
  }
  free(ctx);
}

static int transformError(int errorNumber) {
  return errorNumber == AVERROR_INVALIDDATA ? AUDIO_DECODER_ERROR_INVALID_DATA
                                            : AUDIO_DECODER_ERROR_OTHER;
}

static void logError(const char* functionName, int errorNumber) {
  char buffer[ERROR_STRING_BUFFER_LENGTH];
  av_strerror(errorNumber, buffer, sizeof(buffer));
  LOGE("Error in %s: %s", functionName, buffer);
}
