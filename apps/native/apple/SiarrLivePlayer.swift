import AVFoundation
import Foundation
import KSPlayer
import UIKit

private final class SiarrLiveKSOptions: KSOptions {
  override func videoFrameMaxCount(fps _: Float, naturalSize _: CGSize, isLive _: Bool) -> UInt8 {
    // KSOptions shrinks live videoFrameMaxCount to 4 frames (only 66-80ms at 50/60fps),
    // which starves the sorted decode ring buffer on B-frame broadcast IPTV streams.
    // Match the 16-frame VOD ring capacity alongside our 3s forward buffer.
    16
  }

  override func process(assetTrack: some MediaPlayerTrack) {
    // Intentionally do NOT call super.process(assetTrack:): KSOptions.process appends
    // FFmpeg yadif/idet (which crashes libavfilter config_props under FFmpegKit 6.1.5)
    // and doubles nominalFrameRate. Keep filters disabled, but follow KSPlayer's own
    // rule of using FFmpeg software decode for interlaced broadcast streams because
    // VideoToolbox mishandles PAFF field-coded H.264 (slow motion / dropped fields).
    videoFilters = []
    autoDeInterlace = false
    guard assetTrack.mediaType == .video else { return }
    let interlaced = [FFmpegFieldOrder.bb, .bt, .tt, .tb].contains(assetTrack.fieldOrder)
    if interlaced {
      hardwareDecode = false
      asynchronousDecompression = false
    }
    if let track = assetTrack as? FFmpegAssetTrack {
      let hasAvg = track.avgFrameRate.num > 0 && track.avgFrameRate.den > 0
      if !hasAvg, track.realFrameRate.num > 0, track.realFrameRate.den > 0 {
        let rfps = Float(track.realFrameRate.num) / Float(track.realFrameRate.den)
        if interlaced, rfps > 45, rfps <= 65 {
          track.nominalFrameRate = rfps / 2
        } else if rfps >= 15, rfps <= 65 {
          track.nominalFrameRate = rfps
        }
      }
      if track.nominalFrameRate < 15 || track.nominalFrameRate > 120 {
        track.nominalFrameRate = 30
      }
    }
  }
}

@objc(SiarrLivePlayerView)
public final class SiarrLivePlayerView: UIView {
  @objc public var onLiveBuffer: (([String: Any]) -> Void)?
  @objc public var onLiveLoad: (([String: Any]) -> Void)?
  @objc public var onLiveReady: (([String: Any]) -> Void)?
  @objc public var onLiveError: (([String: Any]) -> Void)?
  @objc public var onLiveEnd: (([String: Any]) -> Void)?

  private static let audioSessionQueue = DispatchQueue(
    label: "com.siarr.liveplayer.audiosession",
    qos: .userInitiated
  )

  private let generationLock = NSLock()
  private var loadGeneration: UInt64 = 0

  private var currentUri: String?
  private var customHeaders: [String: String] = [:]
  private var currentResizeMode: String = "contain"
  private var preferredBufferSeconds: Double = 3.0
  private var requestedAudioIndex: Int?
  private var requestedCaptionIndex: Int = -1
  private var isPaused: Bool = false
  private var sentReady: Bool = false
  private var lastBuffering: Bool?
  private var reloadScheduled: Bool = false

  nonisolated(unsafe) private var player: KSMEPlayer?

  private func nextGeneration() -> UInt64 {
    generationLock.lock()
    defer { generationLock.unlock() }
    loadGeneration &+= 1
    return loadGeneration
  }

  private func currentGeneration() -> UInt64 {
    generationLock.lock()
    defer { generationLock.unlock() }
    return loadGeneration
  }

  private func isCurrentGeneration(_ generation: UInt64) -> Bool {
    generationLock.lock()
    defer { generationLock.unlock() }
    return loadGeneration == generation
  }

  private func makeOptions(videoDisable: Bool, headers: [String: String]) -> SiarrLiveKSOptions {
    // Silence FFmpeg / KSPlayer logs so reconnect messages never print tokenized
    // IPTV URLs (/live/<user>/<pass>/...) to the device system console.
    KSOptions.logLevel = .panic
    // Prevent MetalPlayView from throttling CADisplayLink's preferredFrameRateRange
    // down to 24/25 Hz on live streams (which causes slow-motion video and A/V drift
    // on 50/60fps broadcasts whenever avg_frame_rate is missing or half-rate).
    KSOptions.preferredFrame = false
    let options = SiarrLiveKSOptions()
    options.videoDisable = videoDisable
    options.hardwareDecode = true
    options.asynchronousDecompression = false
    options.autoDeInterlace = false
    options.autoRotate = false
    options.videoFilters = []
    options.audioFilters = []
    options.isSecondOpen = false
    options.autoSelectEmbedSubtitle = false
    options.registerRemoteControll = false
    options.preferredForwardBufferDuration = preferredBufferSeconds
    options.maxBufferDuration = max(15.0, preferredBufferSeconds * 10.0)
    options.userAgent = headers["User-Agent"] ?? headers["user-agent"] ?? "Siarr/1.0"
    options.formatContextOptions["protocol_whitelist"] = "http,https,tls,tcp,crypto,data"
    options.formatContextOptions["scan_all_pmts"] = 1
    options.formatContextOptions["reconnect"] = 1
    options.formatContextOptions["reconnect_streamed"] = 1
    options.formatContextOptions["reconnect_delay_max"] = 5
    options.formatContextOptions["rw_timeout"] = 15_000_000
    if !headers.isEmpty {
      options.appendHeader(headers)
    }
    return options
  }

  private func startPlayback(_ ksPlayer: KSMEPlayer, generation: UInt64) {
    // KSMEPlayer.play() synchronously calls KSOptions.activateAudioSession()
    // (AVAudioSession.setActive(true) at KSOptions.swift:533), which triggers
    // Xcode's AVAudioSession Hang Risk warning if invoked on the main thread.
    // Run play() on our serial audio-session queue (pipController is pre-warmed
    // on main during setup, and KSMEPlayer.playOrPause() already dispatches
    // audioOutput.play() and videoOutput?.play() onto the main thread).
    Self.audioSessionQueue.async { [weak self] in
      guard let self, self.isCurrentGeneration(generation) else { return }
      ksPlayer.play()
    }
  }

  public override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .black
    clipsToBounds = true
  }

  public required init?(coder: NSCoder) {
    super.init(coder: coder)
    backgroundColor = .black
    clipsToBounds = true
  }

  deinit {
    if let existing = player {
      player = nil
      existing.delegate = nil
      if Thread.isMainThread {
        existing.pause()
        existing.shutdown()
      } else {
        DispatchQueue.main.async {
          existing.pause()
          existing.shutdown()
        }
      }
    }
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    if let videoView = player?.view, videoView.frame != bounds {
      videoView.frame = bounds
    }
  }

  public override func willMove(toSuperview newSuperview: UIView?) {
    super.willMove(toSuperview: newSuperview)
    if newSuperview == nil {
      teardown()
    }
  }

  @objc public func setUri(_ uri: NSString?) {
    let next = (uri as String?)?.trimmingCharacters(in: .whitespacesAndNewlines)
    if next == currentUri { return }
    currentUri = next
    scheduleReload()
  }

  @objc public func setHeaders(_ headers: NSDictionary?) {
    var parsed: [String: String] = [:]
    if let dict = headers {
      for (k, v) in dict {
        if let key = k as? String, let val = v as? String {
          parsed[key] = val
        }
      }
    }
    if parsed == customHeaders { return }
    customHeaders = parsed
    if currentUri != nil {
      scheduleReload()
    }
  }

  @objc public func setResizeMode(_ mode: NSString?) {
    let next = (mode as String?) ?? "contain"
    if next == currentResizeMode { return }
    currentResizeMode = next
    applyContentMode()
  }

  @objc public func setBufferDuration(_ seconds: NSNumber?) {
    let raw = seconds?.doubleValue ?? 3.0
    let clamped = min(15.0, max(1.0, raw))
    if abs(clamped - preferredBufferSeconds) < 0.05 { return }
    preferredBufferSeconds = clamped
    if currentUri != nil, player != nil {
      scheduleReload()
    }
  }

  @objc public func setAudioIndex(_ index: NSNumber?) {
    let next = index.map { $0.intValue }.flatMap { $0 >= 0 ? $0 : nil }
    if next == requestedAudioIndex { return }
    requestedAudioIndex = next
    applyAudioTrack()
  }

  @objc public func setCaptionIndex(_ index: NSNumber?) {
    let next = index?.intValue ?? -1
    if next == requestedCaptionIndex { return }
    requestedCaptionIndex = next
    applyCaptionTrack()
  }

  @objc public func setPaused(_ paused: Bool) {
    if paused == isPaused { return }
    isPaused = paused
    guard let player else { return }
    if paused {
      player.pause()
    } else if player.isReadyToPlay, !player.isPlaying {
      startPlayback(player, generation: currentGeneration())
    }
  }

  private func scheduleReload() {
    if reloadScheduled { return }
    reloadScheduled = true
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.reloadScheduled = false
      self.loadCurrentUri()
    }
  }

  private func teardown() {
    _ = nextGeneration()
    guard let existing = player else {
      sentReady = false
      lastBuffering = nil
      return
    }
    player = nil
    existing.delegate = nil
    existing.pause()
    existing.shutdown()
    existing.view?.removeFromSuperview()
    sentReady = false
    lastBuffering = nil
  }

  private func loadCurrentUri() {
    teardown()
    guard
      let uriString = currentUri,
      !uriString.isEmpty,
      let url = URL(string: uriString),
      let scheme = url.scheme?.lowercased(),
      scheme == "http" || scheme == "https"
    else {
      return
    }

    let gen = nextGeneration()
    let headers = customHeaders
    let initOptions = makeOptions(videoDisable: true, headers: headers)
    let videoOptions = makeOptions(videoDisable: false, headers: headers)
    emitBuffering(true)

    // KSMEPlayer.init synchronously calls KSOptions.setAudioSession()
    // (AVAudioSession setCategory + setActive on the calling thread), which
    // triggers AVAudioSession Hang Risk warnings if run on the main thread.
    // Construct with videoDisable = true on our background audio-session queue
    // so no UIView is touched off-main, then attach MetalPlayView on the main
    // thread via replace(url:options:) (which skips setAudioSession()).
    Self.audioSessionQueue.async { [weak self] in
      guard let self, self.isCurrentGeneration(gen) else { return }
      let ksPlayer = KSMEPlayer(url: url, options: initOptions)
      DispatchQueue.main.async { [weak self] in
        guard let self, self.isCurrentGeneration(gen) else {
          ksPlayer.shutdown()
          return
        }
        ksPlayer.replace(url: url, options: videoOptions)
        ksPlayer.delegate = self
        ksPlayer.allowsExternalPlayback = false
        if #available(iOS 15.0, tvOS 15.0, *) {
          // Initialize lazy pipController on the main thread so subsequent
          // background play() calls never touch videoOutput.displayLayer off-main.
          _ = ksPlayer.pipController
        }
        self.player = ksPlayer

        if let videoView = ksPlayer.view {
          videoView.frame = self.bounds
          videoView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
          videoView.backgroundColor = .black
          self.addSubview(videoView)
        }

        self.applyContentMode()
        ksPlayer.prepareToPlay()
      }
    }
  }

  private func applyContentMode() {
    guard let player else { return }
    let mode: UIView.ContentMode
    switch currentResizeMode {
    case "cover":
      mode = .scaleAspectFill
    case "stretch":
      mode = .scaleToFill
    default:
      mode = .scaleAspectFit
    }
    player.contentMode = mode
    player.view?.contentMode = mode
  }

  private func applyAudioTrack() {
    guard let player, player.isReadyToPlay, let idx = requestedAudioIndex else { return }
    let tracks = player.tracks(mediaType: .audio)
    guard idx >= 0 && idx < tracks.count else { return }
    tracks[idx].selectOn(player)
  }

  private func applyCaptionTrack() {
    guard let player, player.isReadyToPlay else { return }
    let tracks = player.tracks(mediaType: .subtitle)
    if requestedCaptionIndex < 0 {
      for track in tracks where track.isEnabled {
        track.isEnabled = false
      }
      return
    }
    guard requestedCaptionIndex < tracks.count else { return }
    tracks[requestedCaptionIndex].selectOn(player)
  }

  private func emitBuffering(_ buffering: Bool) {
    if lastBuffering == buffering { return }
    lastBuffering = buffering
    onLiveBuffer?(["isBuffering": buffering])
  }

  private func serializeTracks(_ tracks: [MediaPlayerTrack]) -> [[String: Any]] {
    tracks.enumerated().map { index, track in
      var entry: [String: Any] = [
        "index": index,
        "selected": track.isEnabled,
      ]
      if !track.name.isEmpty {
        entry["title"] = track.name
      }
      if let lang = track.languageCode, !lang.isEmpty {
        entry["language"] = lang
      }
      return entry
    }
  }
}

private extension MediaPlayerTrack {
  func selectOn(_ player: KSMEPlayer) {
    player.select(track: self)
  }
}

extension SiarrLivePlayerView: MediaPlayerDelegate {
  public func readyToPlay(player: some MediaPlayerProtocol) {
    let run = { [weak self] in
      guard let self, (player as AnyObject) === self.player else { return }
      self.applyContentMode()
      self.applyAudioTrack()
      self.applyCaptionTrack()

      let audioTracks = self.serializeTracks(player.tracks(mediaType: .audio))
      let textTracks = self.serializeTracks(player.tracks(mediaType: .subtitle))
      self.onLiveLoad?([
        "audioTracks": audioTracks,
        "textTracks": textTracks,
      ])

      if !self.isPaused, let ksPlayer = self.player {
        self.startPlayback(ksPlayer, generation: self.currentGeneration())
      }
      self.emitBuffering(false)
      if !self.sentReady {
        self.sentReady = true
        self.onLiveReady?([:])
      }
    }
    if Thread.isMainThread { run() } else { DispatchQueue.main.async(execute: run) }
  }

  public func changeLoadState(player: some MediaPlayerProtocol) {
    let run = { [weak self] in
      guard let self, (player as AnyObject) === self.player else { return }
      let loading = player.loadState == .loading
      self.emitBuffering(loading)
      if player.loadState == .playable && !self.sentReady {
        self.sentReady = true
        self.onLiveReady?([:])
      }
    }
    if Thread.isMainThread { run() } else { DispatchQueue.main.async(execute: run) }
  }

  public func changeBuffering(player: some MediaPlayerProtocol, progress: Int) {
    let run = { [weak self] in
      guard let self, (player as AnyObject) === self.player else { return }
      if progress >= 100 {
        self.emitBuffering(false)
      }
    }
    if Thread.isMainThread { run() } else { DispatchQueue.main.async(execute: run) }
  }

  public func playBack(player: some MediaPlayerProtocol, loopCount: Int) {}

  public func finish(player: some MediaPlayerProtocol, error: Error?) {
    let run = { [weak self] in
      guard let self, (player as AnyObject) === self.player else { return }
      self.emitBuffering(false)
      if let error {
        self.onLiveError?(["message": error.localizedDescription])
      } else {
        self.onLiveEnd?([:])
      }
    }
    if Thread.isMainThread { run() } else { DispatchQueue.main.async(execute: run) }
  }
}
