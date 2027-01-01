package com.siarr.app

import android.graphics.PorterDuff
import android.widget.ImageView
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

class SiarrIconManager : SimpleViewManager<ImageView>() {
  override fun getName() = "SiarrIcon"

  override fun createViewInstance(context: ThemedReactContext) = ImageView(context).apply {
    scaleType = ImageView.ScaleType.FIT_CENTER
    importantForAccessibility = ImageView.IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  @ReactProp(name = "name")
  fun setName(view: ImageView, name: String?) {
    val res = icons[name]
    if (res != null) view.setImageResource(res) else view.setImageDrawable(null)
  }

  @ReactProp(name = "tintColor", customType = "Color")
  fun setTintColor(view: ImageView, color: Int?) {
    if (color != null) view.setColorFilter(color, PorterDuff.Mode.SRC_IN)
    else view.clearColorFilter()
  }

  companion object {
    private val icons = mapOf(
      "settings" to R.drawable.ic_siarr_settings,
      "play" to R.drawable.ic_siarr_play,
      "play_arrow" to R.drawable.baseline_play_arrow_24,
      "pause" to R.drawable.baseline_pause_24,
      "rewind" to R.drawable.baseline_fast_rewind_24,
      "forward" to R.drawable.baseline_fast_forward_24,
      "prev" to R.drawable.baseline_skip_previous_24,
      "next" to R.drawable.baseline_skip_next_24,
      "restart" to R.drawable.ic_siarr_pending,
      "trailer" to R.drawable.ic_siarr_clapperboard_play,
      "more" to R.drawable.ic_siarr_menu_dots_vertical,
      "heart" to R.drawable.ic_siarr_heart,
      "check" to R.drawable.ic_siarr_check_circle,
      "star" to R.drawable.ic_siarr_star,
      "clock" to R.drawable.ic_siarr_clock,
      "home" to R.drawable.ic_siarr_home,
      "tv" to R.drawable.ic_siarr_tv_retro,
      "user" to R.drawable.ic_siarr_user,
      "search" to R.drawable.ic_siarr_search,
      "arrow" to R.drawable.ic_siarr_arrow_forward,
      "arrow_right" to R.drawable.ic_siarr_arrow_forward,
      "chevron_down" to R.drawable.ic_siarr_chevron_down,
      "shuffle" to R.drawable.ic_siarr_shuffle,
      "info" to R.drawable.ic_siarr_info,
      "captions" to R.drawable.captions_svgrepo_com,
      "volume" to R.drawable.ic_siarr_volume,
      "queue" to R.drawable.ic_siarr_queue,
      "video" to R.drawable.video_solid,
      "eye" to R.drawable.ic_siarr_eye,
      "eye_off" to R.drawable.ic_siarr_eye_off,
      "skip_circle" to R.drawable.circular_arrow_right,
      "rt_fresh" to R.drawable.ic_rotten_tomatoes_fresh,
      "rt_rotten" to R.drawable.ic_rotten_tomatoes_rotten,
      "gear" to R.drawable.vector_settings
    )
  }
}
