package com.rueiyang.story

import android.app.Application
import android.content.res.Configuration
import android.util.Log

import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.ReactPackage
import com.facebook.react.ReactHost
import com.facebook.react.common.ReleaseLevel
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint

import com.facebook.FacebookSdk
import com.facebook.appevents.AppEventsLogger

import expo.modules.ApplicationLifecycleDispatcher
import expo.modules.ExpoReactHostFactory

// ✅ 使用自定義的微信原生模組
import com.rueiyang.story.WeChatPackage

// SDK 58（RN 0.88）起不再有 ReactNativeHost／ReactNativeHostWrapper，改由 ExpoReactHostFactory 建立 ReactHost。
class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    ExpoReactHostFactory.getDefaultReactHost(
      context = applicationContext,
      packageList = buildPackages()
    )
  }

  private fun buildPackages(): List<ReactPackage> {
    val packages = PackageList(this).packages.toMutableList()
    // ✅ 安全地添加微信原生模組
    try {
      packages.add(WeChatPackage())
      Log.d("MainApplication", "✅ WeChatPackage 已成功添加")
    } catch (e: Exception) {
      Log.e("MainApplication", "❌ 添加 WeChatPackage 失敗: ${e.message}", e)
      // 繼續執行，不讓微信模組初始化失敗阻止應用啟動
    }
    return packages
  }

  override fun onCreate() {
    super.onCreate()

    // Facebook SDK 18：Manifest 已有 ApplicationId/ClientToken 會自動初始化。
    // 僅在尚未初始化時手動設定，避免重複初始化導致閃退（與 build.gradle 鎖定 18.0.2 一致）。
    try {
      if (!FacebookSdk.isInitialized()) {
        val appId = getString(R.string.facebook_app_id)
        val clientToken = getString(R.string.facebook_client_token)
        FacebookSdk.setApplicationId(appId)
        FacebookSdk.setClientToken(clientToken)
        FacebookSdk.sdkInitialize(applicationContext)
      }
      AppEventsLogger.activateApp(this)
    } catch (e: Exception) {
      Log.e("MainApplication", "Error initializing Facebook SDK: ${e.message}", e)
      // 繼續執行，不讓 Facebook SDK 初始化失敗阻止應用啟動
    }

    DefaultNewArchitectureEntryPoint.releaseLevel = try {
      ReleaseLevel.valueOf(BuildConfig.REACT_NATIVE_RELEASE_LEVEL.uppercase())
    } catch (e: IllegalArgumentException) {
      ReleaseLevel.STABLE
    }
    loadReactNative(this)
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    ApplicationLifecycleDispatcher.onConfigurationChanged(this, newConfig)
  }
}
