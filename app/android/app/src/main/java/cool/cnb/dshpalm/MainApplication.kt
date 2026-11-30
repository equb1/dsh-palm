package cool.cnb.dshpalm

import android.app.Application
import android.app.Activity
import android.os.Bundle
import android.content.res.Configuration

import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.ReactPackage
import com.facebook.react.ReactHost
import com.facebook.react.common.ReleaseLevel
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint

import expo.modules.ApplicationLifecycleDispatcher
import expo.modules.ExpoReactHostFactory

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    ExpoReactHostFactory.getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // 原生宿主服务：起引擎 + 桥
          add(cool.cnb.dshpalm.host.HostPackage())
        }
    )
  }

  override fun onCreate() {
    super.onCreate()
    DefaultNewArchitectureEntryPoint.releaseLevel = try {
      ReleaseLevel.valueOf(BuildConfig.REACT_NATIVE_RELEASE_LEVEL.uppercase())
    } catch (e: IllegalArgumentException) {
      ReleaseLevel.STABLE
    }
    loadReactNative(this)
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
    // 升级后先回收旧版解压运行时，避免 APK 和数据各留一份；后台线程，不阻塞首屏。
    // 先把落盘日志接上：清理/解压失败时用户把 engine.log 发过来就能定位。
    cool.cnb.dshpalm.host.HostRuntime.bindContext(applicationContext)
    cool.cnb.dshpalm.host.HostRuntime.attachLogFile(applicationContext)
    cool.cnb.dshpalm.host.HostRuntime.note("[host] MainApplication onCreate")
    runCatching { cool.cnb.dshpalm.system.DshWidgetProvider.refresh(applicationContext) }
    Thread({
      runCatching {
        cool.cnb.dshpalm.host.RuntimeInstaller.cleanupStale(applicationContext) { line ->
          cool.cnb.dshpalm.host.HostRuntime.note(line)
        }
      }
    }, "runtime-cleanup").start()
    registerActivityLifecycleCallbacks(object : ActivityLifecycleCallbacks {
      override fun onActivityResumed(activity: Activity) = AppVisibility.onActivityResumed()
      override fun onActivityPaused(activity: Activity) = AppVisibility.onActivityPaused()
      override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
      override fun onActivityStarted(activity: Activity) = Unit
      override fun onActivityStopped(activity: Activity) = Unit
      override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
      override fun onActivityDestroyed(activity: Activity) = Unit
    })
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    ApplicationLifecycleDispatcher.onConfigurationChanged(this, newConfig)
  }

  /**
   * 系统内存紧张：优先停 proot（完整引擎），别让轻引擎和 UI 先被回收。
   * 具体停不停由 HostRuntime 按级别 + 是否有活跃回合决定，并且在工作线程里停。
   */
  override fun onTrimMemory(level: Int) {
    super.onTrimMemory(level)
    cool.cnb.dshpalm.host.HostRuntime.onTrimMemory(level)
    cool.cnb.dshpalm.host.OfflineAsrEngine.onTrimMemory(level)
  }
}
