package com.siarr.app

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class SiarrCodecsPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(SiarrCodecsModule(reactContext), SiarrExternalPlayer(reactContext), SiarrMpvModule(reactContext), SiarrAssModule(reactContext), SiarrArtworkModule(reactContext), SiarrIptvStorageModule(reactContext), SiarrXmltvModule(reactContext), SiarrPinModule(reactContext), SiarrDiagnosticsModule(reactContext), SiarrVoiceSearchModule(reactContext), SiarrInsetsModule(reactContext), SiarrUpdaterModule(reactContext))

  override fun createViewManagers(
    reactContext: ReactApplicationContext,
  ): List<ViewManager<*, *>> = listOf(SiarrSceneManager(), SiarrIconManager(), SiarrLoadingLogoManager(), SiarrLogoManager(), SiarrBackdropManager(), SiarrPillIconManager(), SiarrImageManager())
}
