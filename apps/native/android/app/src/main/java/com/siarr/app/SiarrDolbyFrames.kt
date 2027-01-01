package com.siarr.app

import com.suyashbelekar.exoplayerhdrutils.libdovi.LibDovi
import java.nio.ByteBuffer

/** One decoder's Annex B access units. Never modify the original media or encrypted samples. */
internal class SiarrDolbyFrames(
  private val convert: Boolean,
  private val mask: Boolean,
  private val rewrite: (ByteBuffer, Int) -> Int = Profile8Rewriter(),
) {
  private var input = ByteArray(0)
  private var output = ByteArray(0)
  private var scratch = ByteBuffer.allocateDirect(0)

  fun transform(buffer: ByteBuffer, offset: Int, size: Int): Int {
    require(offset >= 0 && size >= 0 && size <= buffer.limit() - offset)
    if (size < 5) return size
    if (input.size < size) {
      input = ByteArray(size)
      output = ByteArray(size)
    }
    val view = buffer.duplicate()
    view.position(offset)
    view.get(input, 0, size)
    var start = startCode(0, size)
    if (start != 0) return size
    var written = 0
    while (start < size) {
      val header = start + if (input[start + 2].toInt() == 1) 3 else 4
      if (header + 2 > size) return size
      val next = startCode(header + 2, size)
      val type = input[header].toInt() shr 1 and 63
      val length = next - start
      when {
        convert && type == 63 -> Unit // Enhancement layer is absent in profile 8.1.
        convert && type == 62 -> {
          // Give libdovi its own direct buffer and room to expand the RPU.
          check(length <= 65536) { "Unexpected Dolby Vision metadata size" }
          if (scratch.capacity() == 0) scratch = ByteBuffer.allocateDirect(131072)
          scratch.clear()
          scratch.put(input, start, length)
          scratch.position(0)
          val count = rewrite(scratch, length)
          check(count in 1..(size - written)) { "Dolby Vision metadata conversion failed" }
          scratch.position(0)
          scratch.get(output, written, count)
          written += count
        }
        else -> {
          // Only alter registered HDR10+ payloads. Other SEI messages in the
          // same NAL (including closed captions) must be preserved.
          if (mask && (type == 39 || type == 40)) maskMessages(header + 2, next)
          check(written <= size - length) { "Converted frame exceeds the decoder sample" }
          input.copyInto(output, written, start, next)
          written += length
        }
      }
      start = next
    }
    view.position(offset)
    view.put(output, 0, written)
    return written
  }

  private fun startCode(from: Int, end: Int): Int {
    var i = from + 2
    while (i < end) {
      val byte = input[i].toInt() and 255
      if (byte == 1 && input[i - 1].toInt() == 0 && input[i - 2].toInt() == 0) {
        return if (i >= from + 3 && input[i - 3].toInt() == 0) i - 3 else i - 2
      }
      i += if (byte > 1) 3 else 1
    }
    return end
  }

  private fun maskMessages(from: Int, end: Int) {
    var cursor = from
    var zeroes = 0
    fun take(): Int {
      if (cursor >= end) return -1
      if (zeroes >= 2 && input[cursor].toInt() == 3) {
        if (++cursor >= end) return -1
        zeroes = 0
      }
      val byte = input[cursor++].toInt() and 255
      zeroes = if (byte == 0) zeroes + 1 else 0
      return byte
    }
    fun number(): Int {
      var total = 0
      do {
        val byte = take()
        if (byte < 0 || total > end - byte) return -1
        total += byte
      } while (byte == 255)
      return total
    }
    while (cursor < end) {
      val type = number()
      val position = cursor - 1
      val count = number()
      if (type < 0 || count !in 0..(end - cursor)) return
      var matches = type == 4 && count >= signature.size
      repeat(count) { index ->
        val byte = take()
        if (byte < 0) return
        if (index < signature.size && byte != signature[index]) matches = false
      }
      if (matches) input[position] = 0xfe.toByte()
    }
  }

  private companion object {
    val signature = intArrayOf(0xb5, 0, 0x3c, 0, 1, 4)
  }
}

private class Profile8Rewriter : (ByteBuffer, Int) -> Int {
  private val dovi by lazy { LibDovi() }

  override fun invoke(buffer: ByteBuffer, length: Int): Int {
    check(dovi.getFrameInfo(buffer, length)?.doviProfile == 7) { "Unexpected Dolby Vision RPU" }
    val count = dovi.processHevcFrame(buffer, length, 1, false)
    check(count in 1..buffer.capacity() && dovi.getFrameInfo(buffer, count)?.doviProfile == 8) {
      "Could not convert Dolby Vision RPU"
    }
    return count
  }
}
