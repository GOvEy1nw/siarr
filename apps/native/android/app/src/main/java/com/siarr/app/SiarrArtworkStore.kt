package com.siarr.app

import java.io.File
import java.io.IOException
import java.util.UUID
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okio.ByteString.Companion.encodeUtf8

internal fun String.artworkHash(): String = encodeUtf8().sha256().hex()

// Only digests live beyond a request. Include the server (including its reverse proxy prefix)
// in the image identity even if a caller reuses a profile scope on another server.
internal class ArtworkProfile(val scope: String, baseUrl: String) {
  private val base = requireNotNull(baseUrl.toHttpUrlOrNull()).also {
    require(it.username.isEmpty() && it.password.isEmpty() && it.query == null && it.fragment == null)
  }.toString().trimEnd('/').artworkHash()

  fun scanKey(policy: String) = "$scope/$base/$policy".artworkHash()

  fun key(url: HttpUrl, warm: Boolean): String? {
    if (url.username.isNotEmpty() || url.password.isNotEmpty() || url.fragment != null) return null
    val match = item.find(url.encodedPath) ?: if (!warm) trickplay.find(url.encodedPath) else null
    if (match == null) return null
    if (warm && match.groupValues.getOrNull(1)?.lowercase() !in warmTypes) return null
    val server = url.newBuilder().encodedPath(url.encodedPath.take(match.range.first) + "/")
      .query(null).build().toString().trimEnd('/')
    if (server.artworkHash() != base) return null
    val canonical = url.newBuilder().query(null)
    for (name in url.queryParameterNames.sorted()) {
      if (name.lowercase().replace("_", "").replace("-", "") in credentials) continue
      for (value in url.queryParameterValues(name)) canonical.addQueryParameter(name, value)
    }
    return scope + "." + canonical.build().toString().artworkHash()
  }

  fun isTrickplay(url: HttpUrl): Boolean = trickplay.containsMatchIn(url.encodedPath) && key(url, false) != null

  companion object {
    private val item = Regex("/Items/[A-Za-z0-9_-]+/Images/(Primary|Thumb|Backdrop|Logo|Banner|Art|Chapter)(?:/[0-9]+)?$", RegexOption.IGNORE_CASE)
    private val trickplay = Regex("/Videos/[A-Za-z0-9_-]+/Trickplay/[0-9]+/[0-9]+[.]jpg$", RegexOption.IGNORE_CASE)
    private val warmTypes = setOf("primary", "thumb")
    private val credentials = setOf("apikey", "token", "accesstoken", "xembytoken", "xmediabrowsertoken")
  }
}

// Serialized by the module's cache lock. The filenames are the index across process restarts.
// A rename changes protection without copying the image or resetting its last access time.
internal class SiarrArtworkStore(
  private val directory: File,
  private val availableBytes: () -> Long = { (directory.parentFile ?: directory).usableSpace }
) {
  data class Image(val bytes: ByteArray, val type: String)
  data class Stats(var used: Long = 0, var remaining: Long = 0, var bytes: Long = 0, var rollingBytes: Long = 0, var images: Int = 0, var rollingImages: Int = 0)
  private class Entry(var file: File, val size: Long, var rolling: Boolean)
  private val entries = LinkedHashMap<String, Entry>(16, 0.75f, true)
  private val filename = Regex("([0-9a-f]{64}[.][0-9a-f]{64})[.]([rn])[.](jpeg|png|webp)")
  private var loaded = false
  private var total = 0L
  private var rollingSize = 0L
  private var scanned = 0L
  private var limit = 500L * 1024 * 1024

  private fun load() {
    if (loaded) return
    if (!directory.isDirectory && !directory.mkdirs()) throw IOException()
    val files = directory.listFiles() ?: throw IOException()
    for ((file, _) in files.map { it to it.lastModified() }.sortedBy { it.second }) {
      if (!file.isFile) continue
      if (file.name == "incoming" || file.name.startsWith("incoming.")) {
        file.delete()
        continue
      }
      val match = filename.matchEntire(file.name) ?: continue
      val size = file.length()
      if (size !in 1L..MAX_IMAGE) {
        file.delete()
        continue
      }
      val id = match.groupValues[1]
      // A crash between publishing a replacement and retiring the previous
      // format can leave two files. Loading oldest first keeps the newer copy.
      entries[id]?.let { delete(id, it) }
      add(id, Entry(file, size, match.groupValues[2] == "r"))
    }
    loaded = true
  }

  fun resize(bytes: Long) {
    if (loaded) pruneMissing() else load()
    startScan()
    limit = bytes
    trim()
  }

  private fun add(id: String, entry: Entry) {
    entries[id] = entry
    total += entry.size
    if (entry.rolling) rollingSize += entry.size
  }

  private fun delete(id: String, entry: Entry) {
    deleteFile(entry)
    entries.remove(id)
  }

  private fun deleteFile(entry: Entry) {
    if (!entry.file.delete() && entry.file.exists()) throw IOException()
    subtract(entry)
  }

  private fun subtract(entry: Entry) {
    total -= entry.size
    if (entry.rolling) rollingSize -= entry.size
  }

  private fun protect(id: String, entry: Entry, rolling: Boolean) {
    if (entry.rolling == rolling) return
    val target = path(id, rolling, entry.file.extension)
    if (!entry.file.renameTo(target)) {
      if (!entry.file.exists()) return delete(id, entry)
      throw IOException("Cannot update artwork protection")
    }
    entry.file = target
    entry.rolling = rolling
    rollingSize += if (rolling) entry.size else -entry.size
  }

  private fun path(id: String, rolling: Boolean, type: String) =
    File(directory, id + (if (rolling) ".r." else ".n.") + type)

  private fun trim() {
    while (rollingSize > limit / 2) {
      val (id, entry) = entries.entries.first { it.value.rolling }
      protect(id, entry, false)
    }
    val oldest = entries.values.iterator()
    while (total > limit && oldest.hasNext()) {
      val entry = oldest.next()
      if (!entry.rolling) {
        deleteFile(entry)
        oldest.remove()
      }
    }
  }

  // A background request can return a full-sized image. Keep the existing
  // copy until its replacement is written, even when close to the disk limit.
  fun hasSpace() = availableBytes() >= MAX_IMAGE

  fun startScan() { scanned = 0L }
  fun scanFull() = scanned >= limit / 2

  // A scan never needs the encoded bytes for a disk hit. Count existing files
  // against the same allowance as downloads, without altering their timestamps.
  fun warm(id: String, rolling: Boolean, image: Image? = null): Boolean {
    if (rolling && scanFull()) return false
    // A visible request may have finished while a background download was in flight.
    val entry = entries[id]
    if (entry != null) {
      if (entry.file.length() != entry.size) {
        delete(id, entry)
      } else {
        if (rolling && admit(entry.size) && !entry.rolling) {
          protect(id, entry, true)
          trim()
        }
        return true
      }
    }
    // A full rolling cache must not spill speculative downloads into the regular cache.
    if (image == null || rolling && !admit(image.bytes.size.toLong())) return false
    return put(id, image, rolling)
  }

  // The final parallel pair can straddle the cutoff. Never displace an earlier
  // personalised image just to fit a lower-priority result.
  private fun admit(size: Long): Boolean {
    scanned += size
    return scanned <= limit / 2
  }

  data class ReadHandle(val file: File, val size: Long, val type: String)

  // Fast metadata lookup under lock; caller reads file bytes outside synchronized(this).
  fun lookup(id: String, rolling: Boolean): ReadHandle? {
    val entry = entries[id] ?: return null
    if (rolling && !entry.rolling) {
      try {
        protect(id, entry, true)
        trim()
      } catch (_: IOException) {
        // Failure to promote a readable hit must not force another download.
      }
    }
    return ReadHandle(entry.file, entry.size, entry.file.extension)
  }

  fun readBytes(handle: ReadHandle): Image? {
    val bytes = try {
      if (handle.file.length() == handle.size) handle.file.readBytes() else null
    } catch (_: IOException) {
      null
    }
    if (bytes == null || bytes.size.toLong() != handle.size) return null
    try { handle.file.setLastModified(System.currentTimeMillis()) } catch (_: Throwable) {}
    return Image(bytes, handle.type)
  }

  fun retire(id: String, expectedFile: File) {
    val entry = entries[id] ?: return
    if (entry.file == expectedFile) delete(id, entry)
  }

  fun read(id: String, rolling: Boolean): Image? {
    val handle = lookup(id, rolling) ?: return null
    val image = readBytes(handle)
    if (image == null) {
      retire(id, handle.file)
      return null
    }
    return image
  }

  // Stage encoded bytes into a unique temp file outside synchronized(this).
  fun stage(image: Image): File? {
    val size = image.bytes.size.toLong()
    if (size !in 1L..MAX_IMAGE) return null
    if (!directory.isDirectory && !directory.mkdirs()) throw IOException()
    if (!hasSpace()) throw IOException("Insufficient space for artwork")
    val temp = File(directory, "incoming." + UUID.randomUUID().toString())
    try {
      temp.writeBytes(image.bytes)
      return temp
    } catch (err: Throwable) {
      if (temp.isFile) temp.delete()
      throw err
    }
  }

  fun commit(id: String, temp: File, size: Long, type: String, rolling: Boolean): Boolean {
    try {
      if (size !in 1L..minOf(MAX_IMAGE, limit)) return false
      val old = entries[id]
      val keep = rolling || old?.rolling == true
      val file = path(id, keep, type)
      if (!temp.renameTo(file)) throw IOException()
      if (old != null) {
        if (old.file != file) old.file.delete()
        subtract(old)
      }
      add(id, Entry(file, size, keep))
      trim()
      return entries.containsKey(id)
    } finally {
      if (temp.isFile) temp.delete()
    }
  }

  fun warmCommit(id: String, temp: File, size: Long, type: String, rolling: Boolean): Boolean {
    try {
      if (rolling && scanFull()) return false
      val entry = entries[id]
      if (entry != null) {
        if (entry.file.length() != entry.size) {
          delete(id, entry)
        } else {
          if (rolling && admit(entry.size) && !entry.rolling) {
            protect(id, entry, true)
            trim()
          }
          return true
        }
      }
      if (rolling && !admit(size)) return false
      return commit(id, temp, size, type, rolling)
    } finally {
      if (temp.isFile) temp.delete()
    }
  }

  fun put(id: String, image: Image, rolling: Boolean): Boolean {
    val size = image.bytes.size.toLong()
    if (size !in 1L..minOf(MAX_IMAGE, limit)) return false
    val temp = stage(image) ?: return false
    return commit(id, temp, size, image.type, rolling)
  }

  fun promote(keys: Set<String>) {
    for (id in keys) entries[id]?.let { protect(id, it, true) }
    trim()
  }

  fun reconcile(scope: String, eligible: Set<String>) {
    // Reclassify only existing files, in the server scan's priority order. Looking
    // up entries in the access-ordered map would make maintenance count as a view.
    val cached = entries.filterKeys { it.startsWith("$scope.") }
    val keep = mutableSetOf<String>()
    var remaining = limit / 2
    for (id in eligible) {
      val entry = cached[id] ?: continue
      if (entry.size > remaining) break
      remaining -= entry.size
      keep.add(id)
    }
    for ((id, entry) in cached) protect(id, entry, id in keep)
    trim()
  }

  data class Scan(val checkedAt: Long = 0, val keys: Set<String> = emptySet())

  private fun index(scope: String) = File(directory, "$scope.rolling")

  // Keep the scan time and the eligible digests together. A missing index must never
  // suppress the next metadata scan just because the app remembers yesterday's time.
  fun scan(profile: ArtworkProfile, policy: String, now: Long = System.currentTimeMillis()): Scan {
    val file = index(profile.scope)
    if (file.length() !in 1L..(MAX_KEYS * 65L + 128)) return Scan()
    return try {
      file.bufferedReader().use { reader ->
        if (reader.readLine() != profile.scanKey(policy)) return Scan()
        val timestamp = reader.readLine()?.toLongOrNull() ?: return Scan()
        if (timestamp <= 0 || now - timestamp !in 0L until 86400000L) return Scan()
        val count = reader.readLine()?.toIntOrNull() ?: return Scan()
        if (count !in 0..MAX_KEYS) return Scan()
        val keys = mutableSetOf<String>()
        repeat(count) {
          val digest = reader.readLine() ?: return Scan()
          if (digest.length != 64 || digest.any { it !in "0123456789abcdef" }) return Scan()
          keys.add(profile.scope + "." + digest)
        }
        if (keys.size != count || reader.readLine() != null) return Scan()
        Scan(timestamp, keys)
      }
    } catch (_: IOException) { Scan() }
  }

  fun saveScan(profile: ArtworkProfile, policy: String, keys: Set<String>, now: Long = System.currentTimeMillis()): Scan {
    val temp = File(directory, "incoming")
    val target = index(profile.scope)
    try {
      temp.bufferedWriter().use { writer ->
        writer.write(profile.scanKey(policy) + "\n" + now + "\n" + minOf(keys.size, MAX_KEYS) + "\n")
        for (id in keys.asSequence().take(MAX_KEYS)) {
          writer.write(id.substringAfter('.') + "\n")
        }
      }
      if (!temp.renameTo(target)) throw IOException()
    } catch (_: IOException) {
      // Reuse the in-memory result on a full disk and retry metadata on the next launch.
      target.delete()
    } finally {
      temp.delete()
    }
    return Scan(now, keys)
  }

  fun clear(scope: String) {
    load()
    val manifest = index(scope)
    if (manifest.exists() && !manifest.delete()) throw IOException()
    for ((id, entry) in entries.entries.filter { it.key.startsWith("$scope.") }) delete(id, entry)
  }

  // Android can reclaim any profile's cache files while the process stays alive.
  private fun pruneMissing() {
    val iterator = entries.values.iterator()
    while (iterator.hasNext()) {
      val entry = iterator.next()
      if (entry.file.length() != entry.size) {
        deleteFile(entry)
        iterator.remove()
      }
    }
  }

  fun stats(scope: String): Stats {
    load()
    pruneMissing()
    val stats = Stats()
    for ((id, entry) in entries) {
      if (!id.startsWith("$scope.")) continue
      stats.images++
      stats.bytes += entry.size
      if (entry.rolling) {
        stats.rollingImages++
        stats.rollingBytes += entry.size
      }
    }
    stats.used = total
    stats.remaining = (limit - total).coerceAtLeast(0L)
    return stats
  }

  companion object {
    // ponytail: retain the first 16K keys in scan priority order on disk, then rely on visible promotion until the next scan.
    private const val MAX_KEYS = 16384
    const val MAX_IMAGE = 4L * 1024 * 1024
  }
}
