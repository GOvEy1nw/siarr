import UIKit
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider

private final class SiarrWindow: UIWindow {
  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    NotificationCenter.default.post(name: Notification.Name("SiarrSafeAreaInsetsDidChange"), object: self)
  }
}

@main
class AppDelegate: UIResponder, UIApplicationDelegate {}

private final class SiarrDependencyProvider: RCTAppDependencyProvider {
  override func imageURLLoaderClassNames() -> [String] {
    ["SiarrArtwork"] + super.imageURLLoaderClassNames()
  }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  private let delegate = ReactNativeDelegate()
  private var factory: RCTReactNativeFactory?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene else { return }
    delegate.dependencyProvider = SiarrDependencyProvider()
    factory = RCTReactNativeFactory(delegate: delegate)
    let appWindow = SiarrWindow(windowScene: windowScene)
    appWindow.backgroundColor = UIColor(red: 5.0 / 255.0, green: 5.0 / 255.0, blue: 6.0 / 255.0, alpha: 1.0)
    window = appWindow
    factory?.startReactNative(withModuleName: "Siarr", in: appWindow, launchOptions: nil)
  }
}

private class ReactNativeDelegate: RCTDefaultReactNativeFactoryDelegate {
  override func sourceURL(for bridge: RCTBridge) -> URL? {
    bundleURL()
  }

  override func bundleURL() -> URL? {
    #if DEBUG
      RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
    #else
      Bundle.main.url(forResource: "main", withExtension: "jsbundle")
    #endif
  }
}
