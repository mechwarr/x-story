internal import Expo
import FBSDKCoreKit
import React
import ReactAppDependencyProvider

// SDK 58 起改用 UIScene 生命週期（iOS 27 SDK 要求）：
// - 視窗建立與啟動 React Native 改由 SceneDelegate（ExpoAppSceneDelegate）負責，這裡只建立 factory。
// - 場景收到的 URL／Universal Link 會由 ExpoAppSceneDelegate 轉送回本類別的
//   application(_:open:options:) 與 application(_:continue:restorationHandler:)，
//   並在之後自行通知 RCTLinkingManager，所以這兩個覆寫不再呼叫 RCTLinkingManager。
@main
class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {
  var window: UIWindow?

  var reactNativeDelegate: ExpoReactNativeFactoryDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  public override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let delegate = ReactNativeDelegate()
    let factory = ExpoReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory

    ApplicationDelegate.shared.application(
      application,
      didFinishLaunchingWithOptions: launchOptions
    )

    // The window is created and React Native is started by `SceneDelegate` under the
    // scene-based life cycle (required by the iOS 27 SDK).
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  // Linking API（Facebook、微信登入回呼；由 SceneDelegate 轉送進來）
  public override func application(
    _ app: UIApplication,
    open url: URL,
    options: [UIApplication.OpenURLOptionsKey: Any] = [:]
  ) -> Bool {
    let fbHandled = ApplicationDelegate.shared.application(
      app,
      open: url,
      sourceApplication: options[.sourceApplication] as? String,
      annotation: options[.annotation]
    )
    let wxHandled = WeChatModule.shared()?.handleOpenURL(url) ?? false
    let expoHandled = super.application(app, open: url, options: options)
    return fbHandled || wxHandled || expoHandled
  }

  // Universal Links（微信 applinks:xstudio-mclub.url.tw；由 SceneDelegate 轉送進來）
  public override func application(
    _ application: UIApplication,
    continue userActivity: NSUserActivity,
    restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
  ) -> Bool {
    let wxHandled = WeChatModule.shared()?.handleOpenUniversalLink(userActivity) ?? false
    return super.application(application, continue: userActivity, restorationHandler: restorationHandler) || wxHandled
  }
}

class ReactNativeDelegate: ExpoReactNativeFactoryDelegate {
  // Extension point for config-plugins

  override func sourceURL(for bridge: RCTBridge) -> URL? {
    // needed to return the correct URL for expo-dev-client.
    bridge.bundleURL ?? bundleURL()
  }

  override func bundleURL() -> URL? {
#if DEBUG
    return RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: ".expo/.virtual-metro-entry")
#else
    return Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
  }
}
