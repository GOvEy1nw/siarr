package com.siarr.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SiarrExternalPlayerTest {
    @Test fun overlappingReadsReuseTheResponseAndRealSeeksReopen() {
        val bytes = ByteArray(1024 * 1024) { (it % 251).toByte() }
        val offsets = mutableListOf<Long>()
        val window = VideoWindow { offset ->
            offsets.add(offset)
            bytes.inputStream(offset.toInt(), bytes.size - offset.toInt())
        }
        val chunk = ByteArray(32768)
        for (offset in (0..500000 step 28672) + listOf(500000, 490000, 900000, 2000)) {
            window.read(offset.toLong(), chunk.size, chunk)
            org.junit.Assert.assertArrayEquals(bytes.copyOfRange(offset, offset + chunk.size), chunk)
        }
        assertEquals(listOf(0L, 900000L, 2000L), offsets)
    }

    @Test fun positionOrCancellation() {
        assertEquals(0L, returnedPosition(0, null, 0, 10000))
        assertEquals(5000L, returnedPosition(-1, "org.videolan.vlc.player.result", 5000L, 10000))
        assertNull(returnedPosition(0, null, null, 10000))
        assertNull(returnedPosition(-1, null, -1, 10000))
        assertNull(returnedPosition(-1, null, 10100, 10000))
        assertNull(returnedPosition(-1, null, "300", 10000))
    }

    @Test fun explicitVimuCompletionOnly() {
        assertEquals(10000L, returnedPosition(1, "net.gtvbox.videoplayer.result", null, 10000))
        assertNull(returnedPosition(1, null, 10000, 10000))
        assertNull(returnedPosition(1, "net.gtvbox.videoplayer.result", null, 0))
    }
}
