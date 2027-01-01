#include <jni.h>
#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <string.h>
#include "audio.h"

extern int av_jni_set_java_vm(void *vm, void *log_ctx);
extern int av_jni_set_android_app_ctx(void *app_ctx, void *log_ctx);

typedef struct {
    mpv_handle *mpv;
    jobject surface;
    SiarrAudio audio;
    int output;
    int audio_index;
    int hardware_only;
    int state; // 0 opening, 1 ready, 2 ended, -1 failed
} Player;

#define JNI(name) Java_com_siarr_app_SiarrMpvBridge_##name

static void destroy(JNIEnv *env, Player *p) {
    if (p->mpv) mpv_terminate_destroy(p->mpv);
    if (p->surface) (*env)->DeleteGlobalRef(env, p->surface);
    free(p);
}

JNIEXPORT jlong JNICALL JNI(start)(JNIEnv *env, jobject self, jobject app,
        jobject surface, jint fd, jstring format, jdouble resume, jboolean paused, jint buffer,
        jint track, jint channels, jint boost, jboolean stereo, jboolean encoded, jint dolby, jboolean side,
        jint index, jboolean hardware_only) {
    static jobject context;
    if (!context) {
        JavaVM *vm;
        if ((*env)->GetJavaVM(env, &vm) != JNI_OK || av_jni_set_java_vm(vm, NULL) < 0) return 0;
        jobject ref = (*env)->NewGlobalRef(env, app);
        if (!ref || av_jni_set_android_app_ctx(ref, NULL) < 0) {
            if (ref) (*env)->DeleteGlobalRef(env, ref);
            return 0;
        }
        context = ref;
    }
    Player *p = calloc(1, sizeof(*p));
    if (!p) return 0;
    p->surface = (*env)->NewGlobalRef(env, surface);
    mpv_handle *m = p->mpv = mpv_create();
    if (!m || !p->surface) goto fail;
    int64_t wid = (intptr_t)p->surface;
    if (mpv_set_option(m, "wid", MPV_FORMAT_INT64, &wid) < 0) goto fail;
    #define OPT(k,v) if (mpv_set_option_string(m,k,v) < 0) goto fail
    OPT("config", "no");
    OPT("load-scripts", "no");
    OPT("vo", "gpu");
    OPT("gpu-context", "android");
    OPT("opengl-es", "yes");
    OPT("hwdec", "mediacodec-copy");
    p->audio_index = index;
    p->hardware_only = hardware_only;
    if (hardware_only) OPT("hwdec-software-fallback", "no");
    OPT("ao", "audiotrack");
    p->audio = (SiarrAudio){track, channels, boost, stereo, encoded, dolby, side};
    if (configure_audio(m, p->audio) < 0) goto fail;
    OPT("sid", "no");
    OPT("sub-auto", "no");
    OPT("audio-file-auto", "no");
    OPT("demuxer", "lavf");
    if (format) {
        const char *fmt = (*env)->GetStringUTFChars(env, format, NULL);
        if (!fmt) goto fail;
        int ok = !*fmt || mpv_set_option_string(m, "demuxer-lavf-format", fmt) >= 0;
        (*env)->ReleaseStringUTFChars(env, format, fmt);
        if (!ok) goto fail;
    }
    OPT("demuxer-max-bytes", buffer == 0 ? "8MiB" : buffer == 2 ? "32MiB" : "16MiB");
    OPT("demuxer-max-back-bytes", "4MiB");
    OPT("pause", paused ? "yes" : "no");
    if (resume > 0) {
        char time[48];
        snprintf(time, sizeof time, "%.3f", resume);
        OPT("start", time);
    }
    if (mpv_initialize(m) < 0) goto fail;
    char path[32];
    snprintf(path, sizeof path, "fd://%d", fd);
    const char *cmd[] = {"loadfile", path, NULL};
    if (mpv_command(m, cmd) < 0) goto fail;
    return (intptr_t)p;
fail:
    destroy(env, p);
    return 0;
}

JNIEXPORT jboolean JNICALL JNI(boost)(JNIEnv *env, jobject self, jlong handle, jint db) {
    Player *p = (Player *)(intptr_t)handle;
    if (p->audio.channels < 6 || db < 0 || db > 12 || passthrough(p->audio)) return JNI_FALSE;
    SiarrAudio next = p->audio;
    next.boost = db;
    if (set_filters(p->mpv, next, 1) < 0) return JNI_FALSE;
    p->audio = next;
    return JNI_TRUE;
}

JNIEXPORT void JNICALL JNI(stop)(JNIEnv *env, jobject self, jlong handle) {
    destroy(env, (Player *)(intptr_t)handle);
}

JNIEXPORT void JNICALL JNI(update)(JNIEnv *env, jobject self, jlong handle, jboolean paused,
        jdouble speed, jint scale, jdouble seek) {
    mpv_handle *m = ((Player *)(intptr_t)handle)->mpv;
    int pause = paused, aspect = scale != 2;
    double panscan = scale == 1 ? 1 : 0;
    mpv_set_property(m, "pause", MPV_FORMAT_FLAG, &pause);
    mpv_set_property(m, "speed", MPV_FORMAT_DOUBLE, &speed);
    mpv_set_property(m, "keepaspect", MPV_FORMAT_FLAG, &aspect);
    mpv_set_property(m, "panscan", MPV_FORMAT_DOUBLE, &panscan);
    if (seek >= 0 && isfinite(seek)) {
        char time[48];
        snprintf(time, sizeof time, "%.3f", seek);
        const char *cmd[] = {"seek", time, "absolute+exact", NULL};
        mpv_command(m, cmd);
    }
}

static double number(mpv_handle *m, const char *key) {
    double value = 0;
    return mpv_get_property(m, key, MPV_FORMAT_DOUBLE, &value) >= 0 && isfinite(value) ? value : 0;
}

JNIEXPORT jdoubleArray JNICALL JNI(sample)(JNIEnv *env, jobject self, jlong handle) {
    Player *p = (Player *)(intptr_t)handle;
    mpv_handle *m = p->mpv;
    int check_output = 0;
    for (;;) {
        mpv_event *event = mpv_wait_event(m, 0);
        if (event->event_id == MPV_EVENT_NONE) break;
        if (event->event_id == MPV_EVENT_PLAYBACK_RESTART) {
            p->state = 1;
            check_output = 1;
        } else if (event->event_id == MPV_EVENT_AUDIO_RECONFIG && p->state == 1) {
            int idle = 1;
            mpv_get_property(m, "core-idle", MPV_FORMAT_FLAG, &idle);
            if (!idle) check_output = 1;
        }
        if (event->event_id == MPV_EVENT_END_FILE) {
            mpv_event_end_file *end = event->data;
            p->state = end && end->reason == MPV_END_FILE_REASON_EOF ? 2 : -1;
        }
    }
    int buffering = 0, video = 0;
    mpv_get_property(m, "paused-for-cache", MPV_FORMAT_FLAG, &buffering);
    mpv_get_property(m, "vo-configured", MPV_FORMAT_FLAG, &video);
    if (p->state == 1 && check_output) {
        p->output = audio_output(m, p->audio);
        int64_t index = -1;
        mpv_get_property(m, "current-tracks/audio/ff-index", MPV_FORMAT_INT64, &index);
        if (!p->output || index != p->audio_index) p->state = -1;
        if (p->hardware_only) {
            char *decoder = mpv_get_property_string(m, "hwdec-current");
            if (!decoder || strcmp(decoder, "mediacodec-copy") != 0) p->state = -1;
            mpv_free(decoder);
        }
    }
    double values[] = {p->state == 1 && !video ? -1 : p->state, number(m, "time-pos"),
        number(m, "duration"), number(m, "dwidth"), number(m, "dheight"),
        number(m, "demuxer-cache-duration"), buffering, p->output};
    jdoubleArray result = (*env)->NewDoubleArray(env, 8);
    if (result) (*env)->SetDoubleArrayRegion(env, result, 0, 8, values);
    return result;
}
