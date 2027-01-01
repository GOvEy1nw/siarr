package com.siarr.app

/** Pure routing checks: no Android execution, JNI loading, network, or player construction. */
fun main() {
  for (mode in listOf("auto", "stereo", "ac3")) {
    for (supported in listOf(false, true)) {
      for (channels in listOf(2, 6, 8)) {
        check(audioRoute(mode, supported, channels, true) == AudioRoute(false, true, false))
      }
    }
  }
  check(audioRoute("stereo", true, 8, false) == AudioRoute(false, true, false))
  check(audioRoute("auto", true, 6, false) == AudioRoute(true, false, false))
  check(audioRoute("auto", false, 2, false) == AudioRoute(false, true, false))
  check(audioRoute("auto", false, 8, false) == AudioRoute(false, false, false))
  check(audioRoute("ac3", false, 2, false) == AudioRoute(true, false, true))
  check(audioRoute("ac3", true, 6, false) == AudioRoute(true, false, false))
  val surround = audioRoute("auto", true, 6, false).copy(eac3 = true)
  check(mpvAudioPlan(surround, 6, "aac", 0) == MpvAudio(false, true, 0, 0))
  check(mpvAudioPlan(surround, 6, "ac3", 0).passthrough == 1)
  check(mpvAudioPlan(surround, 6, "eac3", 0).passthrough == 2)
  check(mpvAudioPlan(surround, 6, "eac3", 6) == MpvAudio(false, true, 0, 6))
  check(mpvAudioPlan(surround, 2, "aac", 6) == MpvAudio(true, false, 0, 0))
  check(mpvAudioPlan(audioRoute("ac3", true, 6, true), 6, "aac", 6) == MpvAudio(true, false, 0, 6))
  check(mpvAudioPlan(audioRoute("auto", false, 8, false), 6, "aac", 15) == MpvAudio(false, false, 0, 12))
  check(mpvAudioPlan(audioRoute("ac3", false, 2, false), 6, "eac3", 0) == MpvAudio(false, true, 0, 0))
  println("Audio routing: 32 checks passed")
}
