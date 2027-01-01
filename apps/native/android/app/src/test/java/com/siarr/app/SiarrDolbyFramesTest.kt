package com.siarr.app

import java.nio.ByteBuffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class SiarrDolbyFramesTest {
  private val base = byteArrayOf(0, 0, 1, 38, 1, 80, 89)
  private val el = byteArrayOf(0, 0, 0, 1, 126, 1, 81, 90)
  private val rpu = byteArrayOf(0, 0, 1, 124, 1, 7)
  private val other = byteArrayOf(4, 5, 0xb5.toByte(), 0, 49, 7, 8)
  private val dynamic = byteArrayOf(4, 7, 0xb5.toByte(), 0, 60, 0, 1, 4, 8)
  private val prefix = byteArrayOf(0, 0, 1, 78, 1)
  private val sei = prefix + other + dynamic + 0x80.toByte()

  @Test fun convertsOneClearFrameWithoutTouchingNeighbours() {
    val frame = sei + base + el + rpu
    val buffer = ByteBuffer.wrap(byteArrayOf(44) + frame + 55.toByte())
    buffer.position(2)
    val converter = SiarrDolbyFrames(true, true) { data, size ->
      assertEquals(rpu.size, size)
      assertEquals(7, data.get(size - 1).toInt())
      data.put(size - 1, 8.toByte())
      size
    }
    val length = converter.transform(buffer, 1, frame.size)
    val expected = (sei + base + rpu).apply {
      this[prefix.size + other.size] = 0xfe.toByte()
      this[lastIndex] = 8
    }
    assertArrayEquals(expected, buffer.array().copyOfRange(1, 1 + length))
    assertEquals(2, buffer.position())
    assertEquals(44, buffer.get(0).toInt())
    assertEquals(55, buffer.get(frame.size + 1).toInt())
  }

  @Test fun optionalMaskPreservesOtherMessagesAndAppearsAfterFirstFrame() {
    val filter = SiarrDolbyFrames(false, true) { _, _ -> error("No DV rewrite expected") }
    fun filterFrame(data: ByteArray): ByteArray {
      val buffer = ByteBuffer.wrap(data.clone())
      assertEquals(data.size, filter.transform(buffer, 0, data.size))
      return buffer.array()
    }
    assertArrayEquals(base + el + rpu, filterFrame(base + el + rpu))
    val expected = sei.clone().apply { this[prefix.size + other.size] = 0xfe.toByte() }
    assertArrayEquals(expected + base + rpu, filterFrame(sei + base + rpu))
    assertArrayEquals(sei.copyOf(sei.size - 2), filterFrame(sei.copyOf(sei.size - 2)))
    for (type in listOf("m3u8", "mp4", null)) assertNull(SiarrDolbyVision.forSource(type))
  }

  @Test fun failedRewriteDoesNotPublishPartialChanges() {
    val frame = sei + el + base + rpu
    for (length in listOf(0, -1, frame.size + 1)) {
      val buffer = ByteBuffer.wrap(frame.clone())
      assertThrows(IllegalStateException::class.java) {
        SiarrDolbyFrames(true, true) { _, _ -> length }.transform(buffer, 0, frame.size)
      }
      assertArrayEquals(frame, buffer.array())
    }
  }
}
