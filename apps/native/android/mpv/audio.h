#pragma once
#include <math.h>
#include <stdio.h>
#include <string.h>
#include "client.h"

extern const void *avcodec_find_encoder_by_name(const char *name);
extern const void *av_guess_format(const char *short_name, const char *filename, const char *mime_type);

typedef struct {
    int track;          // 1-based audio ordinal within this file
    int channels;
    int boost;
    int stereo;
    int encoded;
    int dolby;          // 0 AAC, 1 AC-3, 2 E-AC-3
    int side;
} SiarrAudio;

static int passthrough(SiarrAudio a) {
    return a.encoded && a.dolby && !a.boost;
}

static int set_filters(mpv_handle *m, SiarrAudio a, int live);

// Configure only the session's chosen track. Filters run on decoded samples
// before the final channel conversion, including when the sink needs stereo.
static int configure_audio(mpv_handle *m, SiarrAudio a) {
    if (a.track < 1 || a.boost < 0 || a.boost > 12 || a.channels < 1 || a.channels > 8 ||
        (a.channels <= 2 && a.encoded) || (a.channels < 6 && a.boost) ||
        (a.encoded && a.stereo)) return -1;
    char aid[16];
    snprintf(aid, sizeof aid, "%d", a.track);
    if (mpv_set_option_string(m, "aid", aid) < 0 ||
        mpv_set_option_string(m, "stop-playback-on-init-failure", "yes") < 0 ||
        mpv_set_option_string(m, "audio-channels", a.stereo ? "stereo" : "auto-safe") < 0 ||
        mpv_set_option_string(m, "audio-spdif", passthrough(a) ? "ac3,eac3" : "") < 0) return -1;
    return set_filters(m, a, 0);
}

static int set_filters(mpv_handle *m, SiarrAudio a, int live) {
    char filters[384] = {0};
    if (a.boost && a.channels >= 6) {
        double gain = pow(10.0, a.boost / 20.0);
        if (a.channels == 8) {
            snprintf(filters, sizeof filters,
                "lavfi=[pan=7.1|c0=c0|c1=c1|c2=%.8f*c2|c3=c3|c4=c4|c5=c5|c6=c6|c7=c7,alimiter=limit=0.98:level=false]",
                gain);
        } else if (a.channels == 7) {
            snprintf(filters, sizeof filters,
                "lavfi=[pan=6.1|c0=c0|c1=c1|c2=%.8f*c2|c3=c3|c4=c4|c5=c5|c6=c6,alimiter=limit=0.98:level=false]",
                gain);
        } else {
            snprintf(filters, sizeof filters,
                "lavfi=[pan=%s|c0=c0|c1=c1|c2=%.8f*c2|c3=c3|c4=c4|c5=c5,alimiter=limit=0.98:level=false]",
                a.side ? "5.1(side)" : "5.1", gain);
        }
    }
    if (a.encoded && !passthrough(a)) {
        if (!avcodec_find_encoder_by_name("ac3") || !av_guess_format("spdif", NULL, NULL)) return -1;
        if (a.boost && a.channels >= 6) strcat(filters, ",");
        strcat(filters, "lavcac3enc=tospdif=yes:bitrate=640:minch=3");
    }
    if (live) return mpv_set_property_string(m, "af", filters);
    return *filters ? mpv_set_option_string(m, "af", filters) : 0;
}

// A successful loadfile alone can leave video playing without audio.
// A settled audio output must match the selected track and requested format.
static int audio_output(mpv_handle *m, SiarrAudio a) {
    int64_t channels = 0, id = 0, output = 0;
    mpv_get_property(m, "current-tracks/audio/id", MPV_FORMAT_INT64, &id);
    mpv_get_property(m, "current-tracks/audio/demux-channel-count", MPV_FORMAT_INT64, &channels);
    mpv_get_property(m, "audio-out-params/channel-count", MPV_FORMAT_INT64, &output);
    if (id != a.track || channels != a.channels || output <= 0) return 0;
    char *format = mpv_get_property_string(m, "audio-out-params/format");
    if (!format) return 0;
    int result = 0;
    if (a.encoded) {
        int eac3 = passthrough(a) && a.dolby == 2;
        if (!strcmp(format, eac3 ? "spdif-eac3" : "spdif-ac3")) result = eac3 ? -2 : -1;
    } else if (strncmp(format, "spdif-", 6) && output <= 8 && (!a.stereo || output <= 2)) {
        result = (int)output;
    }
    mpv_free(format);
    return result;
}
