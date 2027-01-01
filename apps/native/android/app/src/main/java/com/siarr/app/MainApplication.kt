package com.siarr.app

import android.app.Application
import android.content.Context
import android.content.res.Configuration
import androidx.media3.common.Flags
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import com.brentvatne.exoplayer.ReactExoplayerView
import com.facebook.imagepipeline.backends.okhttp3.OkHttpImagePipelineConfigFactory
import com.facebook.imagepipeline.core.DownsampleMode
import com.facebook.imagepipeline.decoder.DefaultImageDecoder
import com.facebook.imagepipeline.decoder.ImageDecoder
import com.facebook.imagepipeline.image.CloseableBitmap
import com.facebook.imagepipeline.memory.PoolConfig
import com.facebook.imagepipeline.memory.PoolFactory
import com.facebook.imagepipeline.platform.PlatformDecoderFactory
import com.facebook.imagepipeline.platform.PlatformDecoderOptions
import com.facebook.react.shell.MainPackageConfig
import com.brentvatne.react.ReactNativeVideoManager
import com.facebook.react.PackageList
import com.facebook.react.modules.network.NetworkingModule
import com.facebook.react.modules.network.OkHttpClientProvider
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import java.io.IOException
import okhttp3.Interceptor

class MainApplication : Application(), ReactApplication, ReactExoplayerView.RenderersProvider {
  override fun createRenderers(context: Context) = SiarrAudioOutput.create(context)

  override fun configureBuffer(builder: DefaultLoadControl.Builder, heapFraction: Double): Int {
    // Only on-demand sources set a heap fraction. Live TV keeps the library defaults.
    val tv = (resources.configuration.uiMode and Configuration.UI_MODE_TYPE_MASK) == Configuration.UI_MODE_TYPE_TELEVISION
    if (!tv || heapFraction <= 0) return 0

    val bytes = (Runtime.getRuntime().maxMemory() * heapFraction).toInt().coerceAtLeast(16 * 1024 * 1024)
    val windowMs = 40 * 60 * 1000
    builder.setBufferDurationsMs(windowMs, windowMs, 1500, 3000)
      .setTargetBufferBytes(bytes)
      .setPrioritizeTimeOverSizeThresholds(false)
    // Use the same limit for React Native Video's separate memory guard.
    return bytes
  }

  override val reactHost: ReactHost by lazy {
    // Keep Fresco's decoded memory cache. The artwork store owns the single encoded disk budget.
    // Enable GPU mipmaps on decoded bitmaps so downscaled artwork (e.g. 800x450 episode thumbs
    // drawn at ~340x191) uses trilinear filtering instead of aliased bilinear sampling.
    val poolFactory = PoolFactory(PoolConfig.newBuilder().build())
    val baseDecoder = DefaultImageDecoder(
      null,
      null,
      null,
      PlatformDecoderFactory.buildPlatformDecoder(poolFactory, false, false, PlatformDecoderOptions()),
    )
    val mipmapDecoder = ImageDecoder { encodedImage, length, qualityInfo, options ->
      baseDecoder.decode(encodedImage, length, qualityInfo, options)?.also { decoded ->
        if (decoded is CloseableBitmap) {
          decoded.underlyingBitmap.setHasMipMap(true)
        }
      }
    }
    val images = OkHttpImagePipelineConfigFactory.newBuilder(this, SiarrArtworkModule.client(this))
      .setPoolFactory(poolFactory)
      .setImageDecoder(mipmapDecoder)
      .setDownsampleMode(DownsampleMode.AUTO)
      .setDiskCacheEnabled(false)
      .build()
    getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this, MainPackageConfig(images)).packages.apply {
          // Packages that cannot be autolinked yet can be added manually here, for example:
          add(SiarrCodecsPackage())
        },
    )
  }

  @UnstableApi
  override fun onCreate() {
    super.onCreate()
    configureMedia3Flags()
    // react-native-tvos otherwise delivers taps only on release. The newer flag API
    // does not expose this TV setting in our pinned version.
    if ((resources.configuration.uiMode and Configuration.UI_MODE_TYPE_MASK) == Configuration.UI_MODE_TYPE_TELEVISION) {
      @Suppress("DEPRECATION")
      com.facebook.react.config.ReactFeatureFlags.enableKeyDownEvents = true
    }
    // 1) Require HTTPS for remote (non-LAN/non-Tailscale) Jellyfin & Siarr Manager requests,
    //    while allowing plain HTTP on local LAN/Tailscale hosts and direct IPTV providers.
    // 2) Android's fetch polyfill ignores redirect: 'error'. Stop SDK & ExoPlayer redirects
    //    before OkHttp follows a new server or path with a Jellyfin token or Quick Connect secret.
    val guardInterceptor = Interceptor { chain ->
      val request = chain.request()
      val isJellyfinCall = request.header("Authorization")?.startsWith("MediaBrowser ") == true ||
        request.header("X-Emby-Authorization")?.startsWith("MediaBrowser ") == true ||
        isJellyfinAuthEndpoint(request.url.encodedPath)
      if (!request.isHttps && isJellyfinCall && !isLocalNetworkHost(request.url.host)) {
        throw IOException("HTTPS is required for remote Jellyfin servers")
      }
      val response = chain.proceed(request)
      if (response.isRedirect && isJellyfinCall) {
        response.newBuilder().removeHeader("Location").build()
      } else response
    }
    NetworkingModule.setCustomClientBuilder { builder ->
      builder.addNetworkInterceptor(guardInterceptor)
    }
    OkHttpClientProvider.setOkHttpClientFactory {
      OkHttpClientProvider.createClientBuilder()
        .addNetworkInterceptor(guardInterceptor)
        .build()
    }
    SiarrSubtitlePlugin.application = this
    ReactNativeVideoManager.getInstance().registerPlugin(SiarrSubtitlePlugin)
    loadReactNative(this)
  }
}

/**
 * Media3 1.12.0-rc02 enables canary flags by default, including
 * FLAG_SKIP_AUDIO_TRACK_FLUSH_BEFORE_RELEASE, which lets direct/passthrough
 * AudioTrack instances drain several seconds of buffered audio after playback stops.
 */
@UnstableApi
internal fun configureMedia3Flags(
  setCanaryMode: (Boolean) -> Unit = Flags::setCanaryModeEnabled,
  disableFlag: (Int) -> Unit = Flags::disableFlag,
) {
  setCanaryMode(false)
  disableFlag(Flags.FLAG_SKIP_AUDIO_TRACK_FLUSH_BEFORE_RELEASE)
}

internal fun isJellyfinAuthEndpoint(encodedPath: String): Boolean {
  val p = encodedPath.lowercase()
  return p.endsWith("/system/info/public") ||
    p.contains("/users/authenticate") ||
    p.contains("/quickconnect/") ||
    p.contains("/siarrlayout/")
}

internal fun isLocalNetworkHost(rawHost: String): Boolean {
  val host = rawHost.trim().removeSurrounding("[", "]").lowercase()
  if (host.isEmpty()) return false
  if (host == "localhost" || host.endsWith(".localhost")) return true
  if (host == "::1" || host == "0:0:0:0:0:0:0:1" || host == "::" || host == "0:0:0:0:0:0:0:0") return true

  val v4 = if (host.startsWith("::ffff:")) host.removePrefix("::ffff:") else host
  val parts = v4.split('.')
  if (parts.size == 4 && parts.all { it.isNotEmpty() && it.length <= 3 && it.all(Char::isDigit) }) {
    val nums = parts.map { it.toInt() }
    if (nums.any { it > 255 }) return false
    val (a, b) = nums[0] to nums[1]
    if (a == 127 || a == 10 || a == 0) return true
    if (a == 192 && b == 168) return true
    if (a == 172 && b in 16..31) return true
    if (a == 169 && b == 254) return true
    // RFC 6598 CGNAT / Tailscale VPN range (100.64.0.0/10)
    if (a == 100 && b in 64..127) return true
    return false
  }

  if (':' in host) {
    val bare = host.substringBefore('%')
    if (bare.startsWith("fc") || bare.startsWith("fd")) return true
    if (bare.length >= 4 && bare.substring(0, 3) in setOf("fe8", "fe9", "fea", "feb")) return true
    return false
  }

  if ('.' !in host) return true
  return listOf(".local", ".lan", ".home", ".home.arpa", ".internal", ".intranet", ".localdomain")
    .any { host.endsWith(it) }
}
