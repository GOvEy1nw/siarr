package com.siarr.app

import android.os.SystemClock.elapsedRealtime
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.WritableMap
import java.io.BufferedInputStream
import java.io.IOException
import java.io.InputStream
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPInputStream
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import okhttp3.Authenticator
import okhttp3.Call
import okhttp3.CookieJar
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject

/** One process-wide writer. The grid can keep reading the previous published batch throughout a sync. */
class SiarrXmltvModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "SiarrXmltv"

  private val store by lazy { GuideDatabase.open(context.applicationContext).store() }
  private class Job(val id: String, val profile: String) {
    @Volatile var call: Call? = null
  }
  @Volatile private var active: Job? = null

  private fun owner(profile: String): String = Base64.encodeToString(
    MessageDigest.getInstance("SHA-256").digest(profile.toByteArray()), Base64.NO_WRAP)

  // Logo URLs may include provider tokens. Bind the encrypted catalogue to the exact credentials,
  // source and profile without putting the source key or login in the database.
  private fun catalogueCipher(source: String, iv: ByteArray? = null): Cipher {
    val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    val key = keys.getKey(ALIAS, null) as? SecretKey ?: KeyGenerator.getInstance("AES", "AndroidKeyStore").run {
      init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256).build())
      generateKey()
    }
    return Cipher.getInstance("AES/GCM/NoPadding").apply {
      if (iv == null) init(Cipher.ENCRYPT_MODE, key)
      else init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
      updateAAD(MessageDigest.getInstance("SHA-256").digest(source.toByteArray()))
    }
  }

  private fun info(snapshot: GuideDatabase.Snapshot): WritableMap = Arguments.createMap().apply {
    putString("batch", snapshot.batchId.toString())
    putDouble("time", snapshot.syncedAt.toDouble())
    putInt("count", snapshot.count)
  }

  private fun catalogueFor(saved: GuideDatabase.Snapshot, source: String): String? =
    try {
      val data = Base64.decode(saved.catalogue, Base64.NO_WRAP)
      val cipher = catalogueCipher(source, Base64.decode(saved.source, Base64.NO_WRAP))
      String(cipher.doFinal(data), Charsets.UTF_8)
    } catch (_: java.security.GeneralSecurityException) {
      // A rotated provider or lost key must never reveal the old line-up.
      null
    }

  @ReactMethod
  fun restore(profile: String, source: String, promise: Promise) {
    reader.execute {
      try {
        val start = elapsedRealtime()
        val saved = store.snapshot(owner(profile))
        if (saved == null) { promise.resolve(null); return@execute }
        val catalogue = catalogueFor(saved, source)
        if (catalogue == null) { promise.resolve(null); return@execute }
        promise.resolve(info(saved).apply {
          putString("catalogue", catalogue)
          putDouble("restore", (elapsedRealtime() - start).toDouble())
        })
      } catch (_: Exception) {
        promise.reject("E_GUIDE", "Live TV guide operation failed.")
      }
    }
  }

  @ReactMethod
  fun forget(profile: String, promise: Promise) {
    active?.takeIf { it.profile == profile }?.let { cancel(it.id) }
    write(promise) { store.forget(owner(profile)); null }
  }

  @ReactMethod
  fun window(profile: String, batch: String, channels: ReadableArray, start: Double, stop: Double, promise: Promise) {
    reader.execute {
      try {
        val id = batch.toLong()
        check(channels.size() <= 96 && stop > start && stop - start <= 30 * 3_600_000L)
        val keys = List(channels.size()) { requireNotNull(channels.getString(it)) }
        val result = JSONArray()
        if (keys.isNotEmpty() && store.header(owner(profile))?.batchId == id) {
          for (row in store.window(id, keys, start.toLong(), stop.toLong())) {
            result.put(JSONArray().put(row.channel).put(row.start).put(row.stop).put(row.title).put(row.description).put(row.subtitle))
          }
        }
        promise.resolve(result.toString())
      } catch (_: Exception) { promise.reject("E_GUIDE_READ", "Guide window unavailable.") }
    }
  }

  @ReactMethod
  @Synchronized
  fun sync(id: String, profile: String, source: String, catalogue: String, url: String, promise: Promise) {
    val job = Job(id, profile)
    active?.call?.cancel()
    active = job
    write(promise) {
      val started = elapsedRealtime()
      fun checkActive() { check(active === job) }
      checkActive()
      // Avoid scanning the programmes table while restoring the first saved guide.
      if (!cleaned) { store.prune(); cleaned = true }
      val batch = random.nextLong().ushr(1).coerceAtLeast(1)
      var committed = false
      try {
        val channels = JSONObject(catalogue).getJSONArray("channels")
        require(channels.length() in 1..25_000 && catalogue.length <= 12_000_000)
        val ids = HashSet<String>()
        for (i in 0 until channels.length()) {
          val key = channels.getJSONObject(i).optString("epg")
          if (key.length in 1..512) ids.add(key)
        }
        var connect = 0L
        var read = 0L
        var inserts = 0L
        var parsed = 0L
        var count = 0
        if (ids.isNotEmpty()) {
          val call = client.newCall(Request.Builder().url(url)
            .header("Accept", "application/xml, text/xml, application/gzip, */*")
            .header("Accept-Encoding", "gzip").build())
          job.call = call
          checkActive()
          val requestStart = elapsedRealtime()
          call.execute().use { response ->
            check(response.isSuccessful)
            val raw = BufferedInputStream(requireNotNull(response.body).byteStream(), 64 * 1024)
            raw.mark(2)
            val gzip = raw.read() == 0x1f && raw.read() == 0x8b
            raw.reset()
            connect = elapsedRealtime() - requestStart
            val input = LimitedInputStream(if (gzip) GZIPInputStream(raw, 32 * 1024) else raw)
            val parseStart = elapsedRealtime()
            input.use {
              count = GuideParser.parse(input, ids, System.currentTimeMillis(), batch, ::checkActive) { rows ->
                val before = elapsedRealtime()
                store.insert(rows)
                inserts += elapsedRealtime() - before
              }
            }
            read = input.readMs
            parsed = (elapsedRealtime() - parseStart - read - inserts).coerceAtLeast(0)
          }
        }
        val before = elapsedRealtime()
        val cipher = catalogueCipher(source)
        val data = Base64.encodeToString(cipher.doFinal(catalogue.toByteArray()), Base64.NO_WRAP)
        val snapshot = GuideDatabase.Snapshot(owner(profile), Base64.encodeToString(cipher.iv, Base64.NO_WRAP),
          batch, data, System.currentTimeMillis(), count)
        checkActive()
        // An unexpectedly empty listing must not wipe a working guide.
        if (count == 0) {
          val previous = store.snapshot(snapshot.owner)
          if (previous != null && previous.count > 0 && catalogueFor(previous, source) != null)
            throw IOException("Empty guide")
        }
        checkActive()
        store.promote(snapshot)
        committed = true
        info(snapshot).apply {
          putDouble("connect", connect.toDouble())
          putDouble("read", read.toDouble())
          putDouble("parse", parsed.toDouble())
          putDouble("insert", inserts.toDouble())
          putDouble("publish", (elapsedRealtime() - before).toDouble())
          putDouble("total", (elapsedRealtime() - started).toDouble())
        }
      } finally {
        synchronized(this) { if (active === job) active = null }
        if (!committed) store.discard(batch)
      }
    }
  }

  @ReactMethod
  @Synchronized
  fun cancel(id: String) {
    val job = active?.takeIf { it.id == id } ?: return
    active = null
    job.call?.cancel()
  }

  override fun invalidate() {
    active?.let { cancel(it.id) }
    super.invalidate()
  }

  private fun write(promise: Promise, block: () -> Any?) {
    writer.execute {
      try {
        promise.resolve(block())
      } catch (_: Exception) { promise.reject("E_GUIDE", "Live TV guide operation failed.") }
    }
  }

  private class LimitedInputStream(private val source: InputStream) : InputStream() {
    private var bytes = 0L
    var readMs = 0L
    override fun read(): Int {
      val value = source.read()
      if (value != -1 && ++bytes > LIMIT) throw IOException()
      return value
    }
    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
      if (length == 0) return 0
      val before = elapsedRealtime()
      val count = source.read(buffer, offset, minOf(length.toLong(), LIMIT - bytes + 1).toInt())
      readMs += elapsedRealtime() - before
      if (count > 0) {
        bytes += count
        if (bytes > LIMIT) throw IOException()
      }
      return count
    }
    override fun close() = source.close()
  }

  private companion object {
    const val LIMIT = 128L * 1024 * 1024
    const val ALIAS = "SiarrGuideCatalogue.v1"
    val random = SecureRandom()
    var cleaned = false
    val writer = Executors.newSingleThreadExecutor { Thread(it, "SiarrGuideSync") }
    val reader = Executors.newSingleThreadExecutor { Thread(it, "SiarrGuideRead") }
    val client = OkHttpClient.Builder()
      .cookieJar(CookieJar.NO_COOKIES).authenticator(Authenticator.NONE).proxyAuthenticator(Authenticator.NONE)
      .connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS)
      .callTimeout(180, TimeUnit.SECONDS).build()
  }
}
