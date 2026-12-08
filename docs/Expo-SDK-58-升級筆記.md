# Expo SDK 53 → 58 升級筆記（iOS 27 SDK）

分支：`expo-sdk-58-upgrade`（從 `fix-security-updates` a6ee74d5 分出）

## 為什麼要升

- Apple 之後上架要求以 iOS 27 SDK（Xcode 27）建置；用 iOS 27 SDK 建置時，UIKit 強制採用 **UIScene 生命週期**，
  而且 App 層級的狀態列 API（`UIApplication.setStatusBarStyle`）變成無作用。
- Expo SDK 58（React Native 0.88）的 iOS 範本已改為 UIScene（新增 `SceneDelegate`），RN 0.88 的狀態列也改走
  view-controller-based。SDK 53 的範本沒有這些，留在 SDK 53 無法用 iOS 27 SDK 正常上架。

## 版本對照

| 項目 | 升級前 | 升級後 |
| --- | --- | --- |
| Expo SDK | 53 | 58.1 |
| React Native | 0.79.4 | 0.88.1 |
| React | 19.0.0 | 19.3.0 |
| iOS 最低版本 | 15.1 | **16.4**（SDK 56 起） |
| Xcode 需求 | 16.x | **26.4 以上**（SDK 56 起；iOS 27 SDK 需 Xcode 27） |
| Android AGP／Gradle | 8.8.2／8.13 | 9.2.1／9.4.1 |
| Kotlin | 2.1.20 | 2.2.0 |
| compileSdk／targetSdk | 36／36 | 37／36 |
| buildTools | 36.0.0 | 37.0.0 |
| NDK | 27.1.12297006 | 27.1.12297006（不變） |

## JS 端變更（commit 35939adb）

- **移除 expo-router**：App 本來就只用 `@react-navigation/*`（含 Drawer）。SDK 56 起 expo-router 不再建立在
  React Navigation 上，所以改成 `index.js` 用 `registerRootComponent` 註冊，`App.js` 自己提供
  `NavigationContainer`、`SafeAreaProvider` 與自動狀態列。`package.json` 的 `main` 改為 `index.js`。
- **expo-av 移除（SDK 55）**：
  - 旁白影片 `NarratorVideo.js` → `expo-video`（`useVideoPlayer`／`VideoView`）。
  - 對話影片 `ChatVideoArea.js` → `expo-video`；縮圖與全螢幕各用一個 player，全螢幕的 player 只在 Modal 開啟時掛載。
    進度單位由毫秒改為**秒**（`currentTime`、`duration`）。
  - 音效 `mediaPlayer.js` → `expo-audio`（`createAudioPlayer`），API 介面 `{ playSound, playVideo, release }` 不變。
- **Reanimated 4**：worklets plugin 由 `babel-preset-expo` 自動加入，移除 `babel.config.js` 的手動設定。
- **RN 0.88**：`InteractionManager` 已移除，改用 `requestIdleCallback`；修正嚴格型別錯誤（ref 型別、AppState）。
- **react-native-iap 維持 14.x**（14.4.5 → 14.7.20，Nitro 0.29 → 0.35.10），避免購買流程 API 大改。
  - 對應的 openiap 原生版本：Android `openiap-google` 1.2.6 → 1.3.28、iOS `openiap` 1.2.3 → 1.3.15（由 iap 自動帶入）。
- **移除未使用的套件**：expo-blur、expo-haptics、expo-symbols、expo-image、react-native-webview、
  react-native-root-toast、@react-native-community/datetimepicker、@expo/metro-config 與 create-expo-app 範本檔。
- **app.json**：移除 SDK 58 不支援的 `ios.jsEngine`、頂層 `splash`、`android.splash`；啟動畫面設定移到
  `expo-splash-screen` plugin。

## iOS 原生變更

本專案的 `ios/` 有大量自訂（微信、Facebook、StoreKit 設定、Hermes dSYM 等），**沒有**用 `expo prebuild --clean`
覆蓋，而是以「SDK 53 原始範本 → SDK 58 原始範本」的差異三方合併進現有檔案。

- **UIScene 生命週期**
  - 新增 `ios/xStory/SceneDelegate.swift`（繼承 `ExpoAppSceneDelegate`），並加入 Xcode 專案的 Sources。
  - `Info.plist` 新增 `UIApplicationSceneManifest`（`$(PRODUCT_MODULE_NAME).SceneDelegate`）與 `RCTMetroPort`。
  - `AppDelegate.swift` 改為 SDK 58 形式：`@main`、實作 `ExpoReactNativeFactoryProvider`，不再自己建立
    window 或啟動 RN（改由 SceneDelegate 處理）。
- **登入與連結回呼（UIScene 下的轉送路徑）**
  - 場景收到的 URL（`scene(_:openURLContexts:)`）與 Universal Link（`scene(_:continue:)`）會由
    `ExpoAppSceneDelegate` 轉送回 `AppDelegate.application(_:open:options:)`／`application(_:continue:restorationHandler:)`，
    並帶上 `sourceApplication`、`annotation`。
  - 保留的處理：Facebook（`ApplicationDelegate.shared.application(...)`）、微信 URL（`WeChatModule.handleOpenURL`）、
    微信 Universal Link（`applinks:xstudio-mclub.url.tw`，`handleOpenUniversalLink`）。
  - 移除 AppDelegate 裡的 `RCTLinkingManager` 呼叫：轉送完成後 `ExpoAppSceneDelegate` 會自己通知 RN Linking，
    保留會變成重複通知。
  - Google 登入走 `ASWebAuthenticationSession`，原本就不經過 AppDelegate，不受影響；Apple 登入不需 URL 回呼。
  - 冷啟動帶進來的 URL 由 `ExpoAppSceneDelegate` 從 `connectionOptions` 重建 launchOptions，
    `Linking.getInitialURL()` 照常可用。
- **狀態列**：`UIViewControllerBasedStatusBarAppearance` 改為 `YES`。用 iOS 27 SDK 建置時 NO 會讓 JS 的
  `<StatusBar>`（含 `hidden`）完全失效，RN 0.88 也會出警告。
- **Podfile**：套用 SDK 58 範本（預編譯 React Native、`EXPO_USE_PRECOMPILED_MODULES`、新版 autolinking 指令、
  iOS 16.4）；保留 `pod 'WechatOpenSDK'`；移除 Xcode 14 的 resource bundle 簽章迴圈（範本已移除）。
  RCT-Folly 的 `-fno-sized-deallocation` 保留，但預編譯 RN 下沒有 RCT-Folly target，只有從原始碼編譯時才生效。
- **Xcode 專案**：`IPHONEOS_DEPLOYMENT_TARGET` 15.1 → 16.4、移除 `FB_SONARKIT_ENABLED`、
  JS bundle 建置階段改用 `$SRCROOT/.xcode.env`；保留微信檔案、StoreKit、PrivacyInfo、App 分類、版本號與簽章設定。
- **Hermes dSYM**：RN 0.82 起 `hermes.framework` 改名為 `hermesvm.framework`。已更新「Generate Hermes dSYM」
  建置階段與 `scripts/add-hermes-dsym-phase.js`（先找 hermesvm，找不到再用舊名）。
  `scripts/fix-ios-dsym.sh` 是檢查用腳本，仍以舊名尋找，結果僅供參考。
- **啟動畫面**：保留現有的全螢幕 `SplashScreen.storyboard` 與圖檔。SDK 58 的 `expo-splash-screen` plugin 產生的是
  置中 100pt 小圖，若日後執行 `expo prebuild` 會被改掉，要留意。
- `Podfile.lock` 大幅更新（openiap 1.2.3 → 1.3.15 等），`PrivacyInfo.xcprivacy` 只是 pod install 重新排序。

## Android 原生變更

同樣以三方合併處理，保留簽章、版號、mapping 保存任務、微信 SDK、Facebook SDK 18.0.2 鎖版、Proguard 規則。

- **MainApplication.kt**：`ReactNativeHost`／`ReactNativeHostWrapper` 已移除，改用
  `ExpoReactHostFactory.getDefaultReactHost(...)` 與 `loadReactNative(this)`；保留 `WeChatPackage` 手動加入與
  Facebook SDK 初始化。
- **build.gradle（根）**：移除自訂的 AGP 8.8.2／Kotlin 2.1.20／compileSdk 36 覆寫，改用 RN 0.88 內建版本；
  移除 node_modules 內的 RN／JSC Maven 來源（RN 0.8x 起由 Maven Central 提供，JSC 已移除）；保留
  `googlePlayServicesAuthVersion`、jitpack。
- **app/build.gradle**：
  - Hermes 編譯器路徑改為 `hermes-compiler` 套件。
  - 新增 `REACT_NATIVE_RELEASE_LEVEL` BuildConfig。
  - 屬性 `android.enableProguardInReleaseBuilds` → `android.enableMinifyInReleaseBuilds`。
  - **AGP 9 不再支援 `proguard-android.txt`**，改用 `proguard-android-optimize.txt`，R8 會多做最佳化
    （見下方風險）。
  - 移除 App 層 `openiap-google:1.2.6` 鎖版，改由 react-native-iap 依 `openiap-versions.json` 帶入 1.3.28。
- **gradle.properties**：
  - 新增 `android.builtInKotlin=false`、`android.newDsl=false`（AGP 9 過渡選項，範本預設）。
  - 移除 `KOTLIN_VERSION`、`AGP_VERSION`、`COMPILE_SDK_VERSION` 等自訂屬性。
  - `expo.edgeToEdgeEnabled=false` → `edgeToEdgeEnabled=false`：**刻意維持關閉**（SDK 58 範本預設開啟），
    保持既有版面；Android 16 以上的裝置因 targetSdk 36 本來就會被系統強制 edge-to-edge，與升級前相同。
  - 版號、keystore 設定不變。
- **AndroidManifest.xml**：儲存權限加 `maxSdkVersion=32`（與範本一致）、MainActivity 的 `configChanges` 加上
  `smallestScreenSize|assetsPaths`；樣式檔維持原樣（關閉 edge-to-edge 所需）。
- **Gradle wrapper** 8.13 → 9.4.1；新增 `app/src/debugOptimized/AndroidManifest.xml`（範本新 build type）。

## 驗證結果（摘要）

| 項目 | 結果 |
| --- | --- |
| TypeScript（`tsc --noEmit`） | ✅ 通過 |
| Metro／Hermes bundle（`expo export`、`expo export:embed`） | ✅ 通過 |
| expo-doctor | ⚠️ 17/20，剩 3 項為既有、可接受的警告（見下方） |
| Android `assembleRelease`（arm64-v8a） | ✅ BUILD SUCCESSFUL，正式金鑰簽章 |
| Android `assembleRelease`（四種 ABI） | ✅ BUILD SUCCESSFUL |
| iOS `pod install` | ✅ 成功（需 `pod update openiap`） |
| iOS 編譯（Xcode 26.2） | ❌ 卡在 Xcode 版本：`expo-modules-jsi` 需 Swift 6.3（Xcode 26.4+） |
| iOS／Android 實機功能測試 | ⏳ 尚未進行 |

## 已知限制與風險

1. **這台 Mac 無法驗證 iOS 完整建置**：SDK 56 起需要 Xcode 26.4 以上（需 macOS 26），本機是 macOS 15.7.3 + Xcode 26.2。
   iOS 只能驗證 `pod install` 與部分編譯，需在 macOS 26／Xcode 26.4+（或 Xcode 27）的機器上做完整建置與實機測試。
2. **react-native-iap 14.7.20 + Nitro 0.35.10**：Nitro 0.35 早於 RN 0.88 發布，若原生建置或執行期出現 Nitro 錯誤，
   需升到 iap 15+／Nitro 0.36+（購買 API 有破壞性變更）。購買、恢復購買、驗單流程都要實機測。
3. **R8 最佳化**：改用 `proguard-android-optimize.txt` 後 R8 會做更積極的最佳化，依賴反射的程式碼（微信 SDK、
   Facebook、openiap、Nitro）可能被影響。目前 `proguard-rules.pro` 已有 keep 規則，Release 版仍需實機完整測試登入與購買。
4. **UIScene 下的第三方回呼**：Facebook、微信登入回呼已接上轉送路徑，但需在 iOS 實機確認：
   微信登入（App 切換返回）、微信 Universal Link、Facebook 登入（裝有 FB App 時的 App 切換）。
5. **Edge-to-edge**：Android 刻意維持關閉；之後若要開啟，需檢查所有頁面的安全區與鍵盤避讓。
6. **啟動畫面**：iOS 保留舊版全螢幕啟動圖；若日後執行 `expo prebuild` 會被 plugin 改成置中小圖。
7. **iOS 最低版本升到 16.4**：iOS 15 使用者將無法安裝新版。
8. `react-native-render-html` 6.3.4 已無人維護（expo-doctor 警告），目前沿用；`react-native-modal` 仍為 14.0.0-rc.1。
9. **expo-audio 與麥克風權限**：expo-audio 含錄音 API，Info.plist 目前沒有 `NSMicrophoneUsageDescription`
   （升級前也沒有）。若 App Store Connect 回報 ITMS-90683，需補上用途說明。

## 需要實機回歸測試的項目

- 啟動、啟動畫面、狀態列（含 `hidden` 的頁面）
- 登入：Google、Apple、Facebook、微信（iOS 與 Android）
- 微信 Universal Link 回到 App
- 內購：金幣包購買、恢復購買、驗單失敗提示
- 故事頁：旁白影片自動播放、對話影片縮圖比例、全螢幕播放／拖曳進度／播完關閉、音效
- Drawer 與 Stack 的手勢返回
- 深色／淺色、iPad 版面

## 驗證紀錄

驗證環境：macOS 15.7.3、Xcode 26.2（Swift 6.2.3）、JDK 21（Temurin 21.0.7）、Node 依專案設定。
因內部磁碟空間不足，npm／Gradle／CocoaPods 快取、Android SDK 新元件（platform 37、build-tools 37.0.0）、
DerivedData 都放在外接 SSD 上執行。

### JS
- `npx tsc --noEmit`：通過。
- `npx expo export --platform android --platform ios`：兩平台 Hermes bundle 皆產生（各約 5.8MB）。
- `scripts/prepare-ios-xcode.sh`（`npm run prepare:ios:xcode`）原本用 `npx react-native bundle`，SDK 58 下會出現
  `Unable to resolve module expo-modules-core`（該套件改裝在 `expo/node_modules` 底下，只有 Expo CLI 的解析器找得到）。
  已改為 `npx expo export:embed`（參數不變，與 Xcode／Gradle 建置階段相同的指令），實測產出 iOS bundle
  （2342 個模組、約 4MB、54 個資源檔）。
- `npx expo-doctor`：17/20。未通過的 3 項皆為升級前就存在、可接受的警告：
  1. `.expo` 目錄被 git 追蹤。
  2. 專案有原生資料夾，app.json 的部分欄位（orientation、icon、ios、android、plugins、scheme）
     不會自動同步到原生專案（本專案本來就是手動維護原生專案）。
  3. `react-native-render-html` 無人維護。

### Android
- `./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a`：**BUILD SUCCESSFUL**（4 分 27 秒）。
  - APK：`com.rueiyang.story`、versionCode 220、versionName 1.2.32、compileSdk 37、targetSdk 36。
  - 簽章：APK Signature Scheme v2，憑證 `CN=GaryLin`（正式上傳金鑰，非 debug）。
  - `assets/index.android.bundle` 為 Hermes bytecode；含 `libhermesvm.so`、`libreactnative.so`、`libappmodules.so`。
  - R8 mapping 正常產出，`saveMappingFile` 任務照常執行（建置會覆寫 `android/app/mapping/` 下同版號的檔案，提交前要留意）。
  - 權限與升級前相同，儲存權限多了 `maxSdkVersion=32`；沒有新增前景服務權限。
- `./gradlew assembleRelease`（四種 ABI：armeabi-v7a、arm64-v8a、x86、x86_64，與上架設定相同）：
  **BUILD SUCCESSFUL**（7 分 31 秒），APK 約 120MB，四種 ABI 的原生庫都在。
- 建置警告（不影響本次建置，AGP 10 前需處理）：
  - `applicationVariants` 舊版 variant API 在 AGP 10 會移除，`app/build.gradle` 的 mapping 保存任務日後需改用
    `androidComponents`。
  - `android.newDsl=false`、`android.builtInKotlin=false`、`android.enableJetifier=true` 在 AGP 10 會移除。
  - react-native-iap 的 Nitro C++ 有一個 `initialize()` 棄用警告（套件本身的程式碼）。

### iOS
- `pod install`：第一次因 `Podfile.lock` 鎖定 openiap 1.2.3 而失敗（react-native-iap 14.7.20 需要 1.3.15），
  改執行 `pod update openiap` 後成功。
- 注意：RN 0.88 會把預編譯 React Native／Hermes 的 tarball（約 260MB）快取在 `~/Library/Caches/ReactNative`，
  路徑寫死在 Dir.home，內部磁碟空間不足時要留意。
- `xcodebuild`（模擬器 Debug、arm64、Xcode 26.2）：**失敗，原因是 Xcode 版本不足**。
  - 失敗位置：Pods 的 `[CP-User] Build ExpoModulesJSI xcframework` 腳本階段。
  - 錯誤：`expo-modules-jsi/.../JavaScriptObject.swift:946:36: error: sending 'slot' risks causing data races`，
    同時出現大量 `unknown warning group: 'ImplicitStrongCapture'／'NoUsage'`。這些警告群組是 Swift 6.3
    （Xcode 26.4）才有的，本機是 Swift 6.2.3，符合 Expo 官方「SDK 56 起需要 Xcode 26.4 以上」的要求。
  - 失敗前已有 74 個 target、約 300 個編譯指令通過，其餘 Pods（含 WechatOpenSDK、FBSDK、GoogleSignIn）未見錯誤。
  - **App 本身的 Swift 檔（AppDelegate、SceneDelegate、WeChatModule）因依賴 ExpoModulesJSI 而尚未被編譯**，
    需在 Xcode 26.4 以上（建議 Xcode 27，以 iOS 27 SDK 建置）的環境重新驗證。
  - 沒有修改 node_modules 硬繞過，避免產出與正式環境不一致的結果。

### 下一步（需在新環境進行）
1. 在 macOS 26 + Xcode 26.4 以上（上架用 Xcode 27）執行 `cd ios && pod install`，再以 Xcode 建置 Archive。
2. iOS 與 Android 實機跑完上方「需要實機回歸測試的項目」。
3. 確認無誤後再合併回 `fix-security-updates`／`main`，並依慣例調整版號。
