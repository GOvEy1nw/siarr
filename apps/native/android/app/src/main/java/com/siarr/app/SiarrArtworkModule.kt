package com.siarr.app

import com.facebook.drawee.backends.pipeline.Fresco
import android.content.Context
import android.graphics.BitmapFactory
import android.graphics.Bitmap
import com.facebook.common.references.CloseableReference
import com.facebook.datasource.DataSource
import com.facebook.imagepipeline.datasource.BaseBitmapDataSubscriber
import com.facebook.imagepipeline.image.CloseableImage
import com.facebook.imagepipeline.request.ImageRequestBuilder
import com.facebook.imagepipeline.common.Priority
import com.facebook.imagepipeline.common.ResizeOptions
import android.net.Uri
import android.net.ConnectivityManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.ReadableType
import java.io.File
import java.io.IOException
import java.util.WeakHashMap
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import okhttp3.Call
import okhttp3.Dispatcher
import okhttp3.EventListener
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody

class SiarrArtworkModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val cache = shared(context)
  private val owner = Any()

  override fun getName() = "SiarrArtwork"

  // Keep only the current rail's neighbours. Fresco shares these decodes with visible Image views.
  private val neighbours = mutableMapOf<String, DataSource<*>>()

  @Synchronized
  private fun retainThumbnails(urls: Set<String>) {
    for (uri in neighbours.keys - urls) neighbours.remove(uri)?.close()
    for (uri in urls) {
      if (uri in neighbours || uri.toHttpUrlOrNull() == null) continue
      val request = ImageRequestBuilder.newBuilderWithSource(Uri.parse(uri))
        .setRequestPriority(Priority.LOW)
        .build()
      neighbours[uri] = Fresco.getImagePipeline().prefetchToBitmapCache(request, this)
    }
  }

  @ReactMethod
  fun thumbnails(urls: ReadableArray) {
    retainThumbnails((0 until minOf(urls.size(), 4)).mapNotNull { urls.getString(it) }.toSet())
  }

  @ReactMethod
  fun prefetchTrickplay(urls: ReadableArray, headers: ReadableMap?) {
    val parsedUrls = (0 until minOf(urls.size(), 256)).mapNotNull {
      if (urls.getType(it) == ReadableType.String) urls.getString(it)?.toHttpUrlOrNull() else null
    }
    val parsedHeaders = mutableMapOf<String, String>()
    if (headers != null) {
      val iter = headers.keySetIterator()
      while (iter.hasNextKey()) {
        val k = iter.nextKey()
        if (headers.getType(k) == ReadableType.String) {
          headers.getString(k)?.let { parsedHeaders[k] = it }
        }
      }
    }
    cache.prefetchTrickplay(parsedUrls, parsedHeaders)
  }

  private var logoRequest: DataSource<CloseableReference<CloseableImage>>? = null
  private var sceneRequest: DataSource<CloseableReference<CloseableImage>>? = null

  @ReactMethod
  fun cancelLogoPixels() {
    logoRequest?.close()
    logoRequest = null
  }

  @ReactMethod
  fun cancelScenePixels() {
    sceneRequest?.close()
    sceneRequest = null
  }

  private fun samplePixels(uri: String, promise: Promise, assign: (DataSource<CloseableReference<CloseableImage>>) -> Unit) {
    if (uri.toHttpUrlOrNull() == null) return promise.resolve(null)
    val request = ImageRequestBuilder.newBuilderWithSource(Uri.parse(uri))
      .setResizeOptions(ResizeOptions(48, 48))
      .setRequestPriority(Priority.LOW)
      .build()
    val source = Fresco.getImagePipeline().fetchDecodedImage(request, this)
    assign(source)
    source.subscribe(object : BaseBitmapDataSubscriber() {
      override fun onNewResultImpl(bitmap: Bitmap?) {
        if (bitmap == null) return promise.resolve(null)
        val samples = runCatching {
          val small = Bitmap.createScaledBitmap(bitmap, 12, 12, true)
          val pixels = IntArray(144)
          small.getPixels(pixels, 0, 12, 0, 0, 12, 12)
          if (small !== bitmap) small.recycle()
          Arguments.createArray().apply {
            for (pixel in pixels) if (pixel ushr 24 >= 96) pushInt(pixel and 0xffffff)
          }
        }
        promise.resolve(samples.getOrNull())
      }

      override fun onCancellation(dataSource: DataSource<CloseableReference<CloseableImage>>) {
        promise.resolve(null)
      }

      override fun onFailureImpl(dataSource: DataSource<CloseableReference<CloseableImage>>) {
        promise.resolve(null)
      }
    }, java.util.concurrent.ForkJoinPool.commonPool())
  }

  private val logoTints = android.util.LruCache<String, String>(256)

  @ReactMethod
  fun logoTint(uri: String, promise: Promise) {
    if (uri.toHttpUrlOrNull() == null) return promise.resolve(null)
    logoTints.get(uri)?.let { return promise.resolve(it.ifEmpty { null }) }
    val request = ImageRequestBuilder.newBuilderWithSource(Uri.parse(uri))
      .setResizeOptions(ResizeOptions(32, 32))
      .setRequestPriority(Priority.LOW)
      .build()
    val source = Fresco.getImagePipeline().fetchDecodedImage(request, this)
    source.subscribe(object : BaseBitmapDataSubscriber() {
      override fun onNewResultImpl(bitmap: Bitmap?) {
        if (bitmap == null) {
          logoTints.put(uri, "")
          return promise.resolve(null)
        }
        val hex = runCatching {
          val small = Bitmap.createScaledBitmap(bitmap, 16, 16, true)
          val pixels = IntArray(256)
          small.getPixels(pixels, 0, 16, 0, 0, 16, 16)
          if (small !== bitmap) small.recycle()
          var bestColor = 0
          var bestScore = -1f
          val hsv = FloatArray(3)
          for (pixel in pixels) {
            if ((pixel ushr 24) < 128) continue
            android.graphics.Color.colorToHSV(pixel, hsv)
            val s = hsv[1]
            val v = hsv[2]
            if (s < 0.18f || v < 0.12f || (v > 0.94f && s < 0.25f)) continue
            val score = s * (1f - kotlin.math.abs(v - 0.55f))
            if (score > bestScore) {
              bestScore = score
              bestColor = pixel and 0xffffff
            }
          }
          if (bestScore >= 0f) String.format("#%06x", bestColor) else ""
        }.getOrDefault("")
        logoTints.put(uri, hex)
        promise.resolve(hex.ifEmpty { null })
      }

      override fun onCancellation(dataSource: DataSource<CloseableReference<CloseableImage>>) {
        promise.resolve(null)
      }

      override fun onFailureImpl(dataSource: DataSource<CloseableReference<CloseableImage>>) {
        logoTints.put(uri, "")
        promise.resolve(null)
      }
    }, java.util.concurrent.ForkJoinPool.commonPool())
  }

  // Share Fresco's image pipeline with the guide. Limit the decode before sampling.
  @ReactMethod
  fun logoPixels(uri: String, promise: Promise) {
    cancelLogoPixels()
    samplePixels(uri, promise) { logoRequest = it }
  }

  @ReactMethod
  fun scenePixels(uri: String, promise: Promise) {
    cancelScenePixels()
    samplePixels(uri, promise) { sceneRequest = it }
  }

  @ReactMethod
  fun configure(scope: String, baseUrl: String, megabytes: Double, policy: String, promise: Promise) =
    cache.configure(owner, scope, baseUrl, megabytes, policy, promise)

  @ReactMethod
  fun warm(scope: String, urls: ReadableArray, rolling: Boolean, promise: Promise) =
    cache.warm(scope, urls, rolling, promise)

  @ReactMethod
  fun protect(scope: String, urls: ReadableArray, promise: Promise) =
    cache.protect(scope, urls, promise)

  @ReactMethod
  fun reconcile(scope: String, eligible: ReadableArray, promise: Promise) =
    cache.reconcile(scope, eligible, promise)

  @ReactMethod
  fun stats(scope: String, promise: Promise) = cache.stats(scope, promise)

  @ReactMethod
  fun clear(scope: String, promise: Promise) = cache.clear(scope, false, promise)

  @ReactMethod
  fun pause(paused: Boolean) = cache.pause(paused)

  @ReactMethod
  fun remove(scope: String, promise: Promise) = cache.clear(scope, true, promise)

  override fun invalidate() {
    retainThumbnails(emptySet())
    cancelLogoPixels()
    cancelScenePixels()
    cache.cancelTrickplay()
    cache.detach(owner)
    super.invalidate()
  }

  companion object {
    private var instance: ArtworkCache? = null

    @Synchronized
    private fun shared(context: Context): ArtworkCache =
      instance ?: ArtworkCache(context.applicationContext).also { instance = it }

    fun client(context: Context): OkHttpClient = shared(context).client
  }
}

private class ArtworkCache(context: Context) : Interceptor {
  private val store = SiarrArtworkStore(File(context.cacheDir, "siarr-artwork-v1"))
  private val connectivity = context.getSystemService(ConnectivityManager::class.java)
  private val queue = Executors.newSingleThreadExecutor()
  private val workers = Executors.newFixedThreadPool(2)
  private class Session(val profile: ArtworkProfile, val policy: String, var scan: SiarrArtworkStore.Scan) {
    var visibleKeys: Set<String> = emptySet()
    fun protects(id: String) = id in visibleKeys || id in scan.keys
  }
  private class Warm(val epoch: Long, val rolling: Boolean, var saved: Boolean = false, var writeFailed: Boolean = false)
  private var active: Session? = null
  private var owner: Any? = null
  private var revision = 0L
  private var paused = false
  private var epoch = 0L
  private var trickplayEpoch = 0L
  private val warming = mutableSetOf<Call>()
  private val trickplayCalls = mutableSetOf<Call>()
  private val trickplayQueue = Executors.newSingleThreadExecutor()
  private val activeForeground = AtomicInteger(0)

  // Fresco may enqueue a call long before intercept runs. Bind it at newCall, so a queued
  // request cannot acquire the identity of a subsequently selected account on the same host.
  private val sessions = WeakHashMap<Call, Session>()
  val client = OkHttpClient.Builder()
    .dispatcher(Dispatcher().apply {
      maxRequests = 64
      maxRequestsPerHost = 16
    })
    .followRedirects(false)
    .followSslRedirects(false)
    .eventListenerFactory { call ->
      synchronized(this) { active?.let { sessions[call] = it } }
      EventListener.NONE
    }
    .addInterceptor(this)
    .build()

  private fun metered() = try {
    connectivity?.activeNetwork == null || connectivity.isActiveNetworkMetered
  } catch (_: SecurityException) {
    true
  }

  private fun submit(promise: Promise, action: () -> Any?) {
    queue.execute {
      try {
        promise.resolve(action())
      } catch (_: IOException) {
        promise.reject("E_ARTWORK_STORAGE", "Cannot update the artwork cache")
      } catch (_: Exception) {
        promise.reject("E_ARTWORK", "Artwork cache operation failed")
      }
    }
  }

  private fun abortWarm() {
    epoch++
    warming.forEach { it.cancel() }
  }

  @Synchronized
  fun cancelTrickplay() {
    trickplayEpoch++
    trickplayCalls.forEach { it.cancel() }
    trickplayCalls.clear()
  }

  fun prefetchTrickplay(urls: List<HttpUrl>, headers: Map<String, String>) {
    val session: Session?
    val batch: Long
    synchronized(this) {
      trickplayEpoch++
      trickplayCalls.forEach { it.cancel() }
      trickplayCalls.clear()
      session = active
      batch = trickplayEpoch
    }
    if (session == null || urls.isEmpty()) return
    // Only prefetch validated same-origin Trickplay tile sheets so auth headers never leave the Jellyfin origin.
    val validUrls = urls.filter { session.profile.isTrickplay(it) }.distinct()
    if (validUrls.isEmpty()) return
    trickplayQueue.execute {
      for (chunk in validUrls.chunked(2)) {
        val missing = synchronized(this) {
          if (active !== session || batch != trickplayEpoch || !store.hasSpace()) return@execute
          chunk.filter { url ->
            val id = session.profile.key(url, false) ?: return@filter false
            store.lookup(id, false) == null
          }
        }
        if (missing.isEmpty()) continue
        workers.invokeAll(missing.map { url ->
          Callable {
            val builder = Request.Builder().url(url)
            for ((k, v) in headers) builder.header(k, v)
            val call = client.newCall(builder.build())
            call.timeout().timeout(15, TimeUnit.SECONDS)
            synchronized(this) {
              if (active !== session || batch != trickplayEpoch) return@Callable
              trickplayCalls.add(call)
            }
            try {
              call.execute().use { resp -> resp.body?.bytes() }
            } catch (_: IOException) {
              // Best-effort prefetch; on-demand seek still fetches directly if missed.
            } finally {
              synchronized(this) { trickplayCalls.remove(call) }
            }
          }
        })
      }
    }
  }

  @Synchronized
  fun pause(value: Boolean) {
    paused = value
    if (value) abortWarm() else store.startScan()
  }

  @Synchronized
  fun detach(token: Any) {
    if (owner !== token) return
    owner = null
    active = null
    revision++
    paused = false
    abortWarm()
    cancelTrickplay()
  }

  @Synchronized
  fun configure(token: Any, scope: String, baseUrl: String, megabytes: Double, policy: String, promise: Promise) {
    if (Fresco.hasBeenInitialized()) Fresco.getImagePipeline().clearMemoryCaches()
    SiarrLogoView.clearCache()
    owner = token
    active = null
    val version = ++revision
    abortWarm()
    cancelTrickplay()
    submit(promise) {
      if (scope.isNotBlank()) {
        val profile = ArtworkProfile(scope.artworkHash(), baseUrl)
        val size = if (megabytes.isFinite() && megabytes > 0) megabytes else 500.0
        synchronized(this) {
          if (version == revision) {
            store.resize((size * 1024 * 1024).toLong())
            active = Session(profile, policy, store.scan(profile, policy))
          }
        }
      }
      null
    }
  }

  @Synchronized
  fun clear(scope: String, remove: Boolean, promise: Promise) {
    val id = scope.artworkHash()
    if (active?.profile?.scope == id) {
      abortWarm()
      cancelTrickplay()
      SiarrLogoView.clearCache()
      if (Fresco.hasBeenInitialized()) Fresco.getImagePipeline().clearMemoryCaches()
    }
    submit(promise) {
      synchronized(this) {
        val session = active?.takeIf { it.profile.scope == id }
        store.clear(id)
        if (session != null) {
          active = if (remove) null else Session(session.profile, session.policy,
            store.saveScan(session.profile, session.policy, emptySet()))
        }
      }
      null
    }
  }

  fun stats(scope: String, promise: Promise) = submit(promise) {
    val id = scope.artworkHash()
    val (stats, checkedAt) = synchronized(this) {
      store.stats(id) to (active?.takeIf { it.profile.scope == id }?.scan?.checkedAt ?: 0L)
    }
    Arguments.createMap().apply {
      putDouble("checkedAt", checkedAt.toDouble())
      putDouble("used", stats.used.toDouble())
      putDouble("remaining", stats.remaining.toDouble())
      putDouble("bytes", stats.bytes.toDouble())
      putDouble("rollingBytes", stats.rollingBytes.toDouble())
      putInt("images", stats.images)
      putInt("rollingImages", stats.rollingImages)
      putBoolean("metered", metered())
      putBoolean("lowSpace", !store.hasSpace())
    }
  }

  private fun ReadableArray.urls() = (0 until size()).asSequence()
    .filter { getType(it) == ReadableType.String }
    .mapNotNull { getString(it)?.toHttpUrlOrNull() }

  fun protect(scope: String, urls: ReadableArray, promise: Promise) = submit(promise) {
    val session = synchronized(this) { active } ?: return@submit null
    if (session.profile.scope != scope.artworkHash()) return@submit null
    val keys = urls.urls().mapNotNull { session.profile.key(it, true) }.toSet()
    synchronized(this) {
      if (active === session && keys != session.visibleKeys) {
        store.promote(keys - session.visibleKeys)
        session.visibleKeys = keys
      }
    }
    null
  }

  fun reconcile(scope: String, eligible: ReadableArray, promise: Promise) = submit(promise) {
    val session = synchronized(this) { active } ?: return@submit null
    val profile = session.profile
    if (profile.scope != scope.artworkHash()) return@submit null
    val keys = eligible.urls().mapNotNull { profile.key(it, true) }.toSet()
    synchronized(this) {
      if (active === session) {
        store.reconcile(profile.scope, keys)
        session.scan = store.saveScan(profile, session.policy, keys)
      }
    }
    null
  }

  @Synchronized
  fun warm(scope: String, urls: ReadableArray, rolling: Boolean, promise: Promise) {
    val batch = epoch
    val session = active
    var count = 0
    var requested = 0
    fun result(full: Boolean = false) = Arguments.createMap().apply {
      putInt("saved", count)
      putInt("requested", requested)
      putBoolean("full", full)
    }
    if (paused || session == null || session.profile.scope != scope.artworkHash()) {
      promise.resolve(result())
      return
    }
    submit(promise) {
      val seen = mutableSetOf<String>()
      val candidates = urls.urls().mapNotNull { url ->
        val id = session.profile.key(url, true) ?: return@mapNotNull null
        if (seen.add(id)) id to url else null
      }
      if (metered()) return@submit result()
      for (pair in candidates.chunked(2)) {
        // Yield gently whenever foreground UI artwork requests are in flight.
        var yields = 0
        while (activeForeground.get() > 0 && yields < 12 && synchronized(this) { valid(session, batch) }) {
          Thread.sleep(120)
          yields++
        }
        val missing = synchronized(this) {
          if (!valid(session, batch)) return@submit result()
          val pending = pair.filterNot { (id, _) -> store.warm(id, rolling) }
          if (rolling && store.scanFull()) return@submit result(true)
          pending
        }
        count += pair.size - missing.size
        if (missing.isEmpty()) continue
        if (!store.hasSpace()) throw IOException("Insufficient space for artwork")
        requested += missing.size
        val results = workers.invokeAll(missing.map { (_, url) ->
          Callable { Warm(batch, rolling).also { fetch(url, session, it) } }
        }).map { it.get() }
        if (results.any { it.writeFailed }) throw IOException("Artwork write failed")
        count += results.count { it.saved }
      }
      result(synchronized(this) { rolling && store.scanFull() })
    }
  }

  @Synchronized
  private fun valid(session: Session, batch: Long) = active === session && !paused && batch == epoch

  private fun fetch(url: HttpUrl, session: Session, job: Warm) {
    val call = client.newCall(Request.Builder().url(url).tag(Warm::class.java, job).build())
    call.timeout().timeout(20, TimeUnit.SECONDS)
    synchronized(this) {
      if (!valid(session, job.epoch) || metered()) return
      warming.add(call)
    }
    try {
      call.execute().close()
    } catch (_: IOException) {
      // Network failures leave this image eligible for the next scan.
    } finally {
      synchronized(this) { warming.remove(call) }
    }
  }

  override fun intercept(chain: Interceptor.Chain): Response {
    val request = chain.request()
    val job = request.tag(Warm::class.java)
    val session = synchronized(this) { sessions.remove(chain.call()) }
    val id = session?.profile?.key(request.url, job != null)
    if (job != null && (session == null || id == null || !valid(session, job.epoch) || metered())) {
      throw IOException("Artwork warm cancelled")
    }
    if (session == null || id == null || request.method != "GET" || request.header("Range") != null) {
      return chain.proceed(request)
    }

    // Fresco sets request no-store by default. An explicit no-cache forces a refresh.
    val handle = synchronized(this) {
      if (active !== session || job != null && !valid(session, job.epoch)) throw IOException("Artwork session changed")
      if (job != null || request.cacheControl.noCache) null else store.lookup(id, session.protects(id))
    }
    if (handle != null) {
      val hit = store.readBytes(handle)
      if (hit != null) {
        val mime = "image/" + hit.type
        return Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
          .header("Content-Type", mime).header("Content-Length", hit.bytes.size.toString())
          .body(hit.bytes.toResponseBody(mime.toMediaType())).build()
      }
      synchronized(this) {
        if (active === session) store.retire(id, handle.file)
      }
    }

    if (job == null) activeForeground.incrementAndGet()
    val response = try {
      chain.proceed(request)
    } finally {
      if (job == null) activeForeground.decrementAndGet()
    }
    val image = try {
      validated(response)
    } catch (error: IOException) {
      response.close()
      throw error
    }
    val staged = if (image != null) {
      try {
        store.stage(image)
      } catch (_: IOException) {
        job?.writeFailed = true
        null
      }
    } else null
    synchronized(this) {
      if (active !== session || chain.call().isCanceled() ||
        job != null && (!valid(session, job.epoch) || metered())) {
        staged?.delete()
        response.close()
        throw IOException("Artwork session changed")
      }
      if (image != null && staged != null) {
        try {
          val size = image.bytes.size.toLong()
          if (job != null) job.saved = store.warmCommit(id, staged, size, image.type, job.rolling)
          else store.commit(id, staged, size, image.type, session.protects(id))
        } catch (_: IOException) {
          staged.delete()
          job?.writeFailed = true
          // Cache failures must not replace Fresco's network response.
        }
      }
    }
    return response
  }

  private fun validated(response: Response): SiarrArtworkStore.Image? {
    if (response.code != 200 || response.cacheControl.noStore || response.header("Content-Range") != null) return null
    val body = response.body ?: return null
    val mime = body.contentType() ?: return null
    if (mime.type != "image" || mime.subtype !in setOf("webp", "jpeg", "png")) return null
    val length = body.contentLength()
    val max = SiarrArtworkStore.MAX_IMAGE
    if (length > max || length == 0L) return null
    val bytes = response.peekBody(max + 1).bytes()
    if (bytes.size !in 12L..max || length >= 0 && length != bytes.size.toLong()) return null

    // Android's decoder can accept a truncated stream. Require a complete container + valid header bounds
    // (avoiding a full redundant pixel decode before Fresco decodes the same image).
    val end = bytes.size
    val complete = when (mime.subtype) {
      "jpeg" -> bytes[end - 2] == 0xff.toByte() && bytes.last() == 0xd9.toByte()
      "png" -> String(bytes, end - 8, 4, Charsets.US_ASCII) == "IEND"
      else -> java.nio.ByteBuffer.wrap(bytes, 4, 4).order(java.nio.ByteOrder.LITTLE_ENDIAN).int == end - 8
    }
    if (!complete) return null
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, end, options)
    if (options.outMimeType != "image/" + mime.subtype ||
      options.outWidth !in 1..8192 || options.outHeight !in 1..8192) return null
    return SiarrArtworkStore.Image(bytes, mime.subtype)
  }
}
