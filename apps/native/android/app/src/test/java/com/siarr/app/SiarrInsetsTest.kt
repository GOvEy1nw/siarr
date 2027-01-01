package com.siarr.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SiarrInsetsTest {
  @Test
  fun pxToDpConvertsAndRoundsCleanly() {
    assertEquals(0.0, pxToDp(0, 3.0f), 0.001)
    assertEquals(0.0, pxToDp(-12, 3.0f), 0.001)
    assertEquals(0.0, pxToDp(48, 0.0f), 0.001)
    assertEquals(24.0, pxToDp(72, 3.0f), 0.001)
    assertEquals(36.7, pxToDp(110, 3.0f), 0.001)
  }

  @Test
  fun clampPiPAspectRatioStaysWithinAndroidBounds() {
    val (w16, h9) = clampPiPAspectRatio(1920.0, 1080.0)
    assertEquals(16.0 / 9.0, w16.toDouble() / h9.toDouble(), 0.01)

    // Ultrawide > 2.39 must clamp to <= 2.39 so PictureInPictureParams never throws
    val (uw, uh) = clampPiPAspectRatio(3840.0, 1000.0)
    val ultraRatio = uw.toDouble() / uh.toDouble()
    assertTrue("Expected <= 2.39 but got $ultraRatio", ultraRatio <= 2.39)

    // Tall portrait < 1/2.39 must clamp to >= 1/2.39
    val (pw, ph) = clampPiPAspectRatio(400.0, 2400.0)
    val portraitRatio = pw.toDouble() / ph.toDouble()
    assertTrue("Expected >= 0.418 but got $portraitRatio", portraitRatio >= 100.0 / 239.0 - 0.001)

    // Invalid dimensions fall back safely to 16:9
    assertEquals(16 to 9, clampPiPAspectRatio(0.0, 1080.0))
    assertEquals(16 to 9, clampPiPAspectRatio(Double.NaN, 1080.0))
  }
}
