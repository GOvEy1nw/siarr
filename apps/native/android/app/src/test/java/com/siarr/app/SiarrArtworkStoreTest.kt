package com.siarr.app

import java.io.File
import java.io.IOException
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SiarrArtworkStoreTest {
  @get:Rule val directory = TemporaryFolder()
  private val scope = "first".artworkHash()
  private val other = "second".artworkHash()
  private val favourite = scope + "." + "favourite".artworkHash()
  private val recent = scope + "." + "recent".artworkHash()
  private val sibling = other + "." + "favourite".artworkHash()
  private val image = SiarrArtworkStore.Image(ByteArray(10), "webp")
  private fun store() = SiarrArtworkStore(directory.root).apply { resize(38) }

  @Test fun restartRetainsUnseenKeysOnlyForTheSameProfilePolicyAndDay() {
    val cache = store()
    val profile = ArtworkProfile(scope, "https://example.org/films")
    val now = 100_000_000L
    cache.saveScan(profile, "false/30", linkedSetOf(favourite, recent), now)
    val restart = store()
    val scan = restart.scan(profile, "false/30", now + 1)
    assertEquals(now, scan.checkedAt)
    assertEquals(setOf(favourite, recent), scan.keys)
    assertEquals(0, restart.stats(scope).images)
    assertTrue(restart.put(favourite, image, favourite in scan.keys))
    assertEquals(1, restart.stats(scope).rollingImages)
    assertTrue(restart.scan(ArtworkProfile(other, "https://example.org/films"), "false/30", now).keys.isEmpty())
    assertTrue(restart.scan(ArtworkProfile(scope, "https://example.org/other"), "false/30", now).keys.isEmpty())
    assertTrue(restart.scan(profile, "true/30", now).keys.isEmpty())
    assertEquals(0L, restart.scan(profile, "false/30", now + 86400000).checkedAt)
    assertEquals(0L, restart.scan(profile, "false/30", now - 1).checkedAt)
    restart.clear(scope)
    assertEquals(0L, store().scan(profile, "false/30", now).checkedAt)
  }

  @Test fun scanPreservesPriorityAndAccessTimeAcrossRestarts() {
    val cache = store()
    assertTrue(cache.put(favourite, image, false))
    val file = File(directory.root, "$favourite.n.webp")
    assertTrue(file.setLastModified(1234567890000L))
    val timestamp = file.lastModified()
    assertTrue(cache.warm(favourite, true))
    assertFalse(cache.warm(recent, true))
    assertFalse(cache.warm(recent, true, image))
    assertTrue(cache.scanFull())
    assertEquals(1, cache.stats(scope).images)
    val kept = File(directory.root, "$favourite.r.webp")
    assertTrue(kept.exists())
    assertEquals(timestamp, kept.lastModified())
    assertEquals(10L, store().stats(scope).rollingBytes)
    cache.startScan()
    assertFalse(cache.scanFull())
    assertTrue(cache.warm(recent, true, image))
    assertTrue(File(directory.root, "$recent.r.webp").exists())
    assertFalse(kept.exists())
  }

  @Test fun backgroundCompletionReusesAConcurrentForegroundHit() {
    val cache = store()
    assertFalse(cache.warm(favourite, true))
    assertTrue(cache.put(favourite, image, false))
    assertTrue(cache.warm(favourite, true, image.copy(bytes = byteArrayOf(2))))
    assertArrayEquals(image.bytes, cache.read(favourite, false)?.bytes)
    assertEquals(10L, cache.stats(scope).rollingBytes)
  }

  @Test fun maintenancePromotesOnlyCachedImagesAndAgesThemWithoutRedownloading() {
    val cache = store()
    cache.put(recent, image, true)
    cache.put(favourite, image, false)
    cache.reconcile(scope, linkedSetOf("$scope.missing", favourite, recent))
    assertTrue(File(directory.root, "$favourite.r.webp").exists())
    assertTrue(File(directory.root, "$recent.n.webp").exists())
    assertEquals(2, cache.stats(scope).images)
    cache.reconcile(scope, emptySet())
    assertEquals(0L, store().stats(scope).rollingBytes)
    assertArrayEquals(image.bytes, cache.read(favourite, false)?.bytes)
  }

  @Test fun failedPromotionAndReplacementPreserveThePreviousFile() {
    val cache = store()
    assertTrue(cache.put(favourite, image, false))
    // An occupied target forces rename failure on both Windows and Android.
    val target = File(directory.root, "$favourite.r.webp")
    assertTrue(target.mkdir())
    val marker = File(target, "marker").apply { writeText("keep") }
    assertThrows(IOException::class.java) { cache.warm(favourite, true, image) }
    assertFalse(File(directory.root, "incoming").exists())
    assertArrayEquals(image.bytes, cache.read(favourite, true)?.bytes)
    assertArrayEquals(image.bytes, cache.read(favourite, false)?.bytes)
    assertEquals(10L, cache.stats(scope).used)
    assertEquals("keep", marker.readText())
  }

  @Test fun lowStorageKeepsExistingHitsAndRecoversWithoutAProcessRestart() {
    var free = SiarrArtworkStore.MAX_IMAGE
    val cache = SiarrArtworkStore(directory.root) { free }.apply { resize(38) }
    assertTrue(cache.put(favourite, image, false))
    free = 0
    assertFalse(cache.hasSpace())
    assertThrows(IOException::class.java) { cache.put(favourite, image.copy(bytes = byteArrayOf(1)), false) }
    assertFalse(File(directory.root, "incoming").exists())
    assertArrayEquals(image.bytes, cache.read(favourite, false)?.bytes)
    free = SiarrArtworkStore.MAX_IMAGE
    assertTrue(cache.hasSpace())
    assertTrue(cache.put(recent, image, false))
  }

  @Test fun interruptedReplacementKeepsNewerFormatAndIgnoresUnrelatedFiles() {
    val old = File(directory.root, "$favourite.n.jpeg").apply { writeBytes(byteArrayOf(2)) }
    assertTrue(old.setLastModified(1234567890000L))
    File(directory.root, "$favourite.r.webp").writeBytes(image.bytes)
    val unrelated = File(directory.root, "other").apply { writeText("keep") }
    val incoming = File(directory.root, "incoming").apply { writeText("partial") }
    val cache = store()
    assertArrayEquals(image.bytes, cache.read(favourite, false)?.bytes)
    assertEquals(10L, cache.stats(scope).rollingBytes)
    assertFalse(old.exists())
    assertFalse(incoming.exists())
    assertEquals("keep", unrelated.readText())
  }

  @Test fun reclaimedFilesDoNotConsumeAnotherProfilesBudget() {
    val cache = store()
    assertTrue(cache.put(favourite, image, true))
    assertTrue(cache.put(sibling, image, false))
    assertTrue(File(directory.root, "$favourite.r.webp").delete())
    assertEquals(10L, cache.stats(other).used)
    assertFalse(cache.warm(favourite, true))
    cache.clear(scope)
    assertEquals(10L, cache.stats(other).bytes)
  }
}
