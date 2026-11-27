package cool.cnb.dshpalm

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle

import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

import cool.cnb.dshpalm.host.HostModule
import cool.cnb.dshpalm.host.ShareInbox
import cool.cnb.dshpalm.system.DshWidgetProvider
import expo.modules.ReactActivityDelegateWrapper

class MainActivity : ReactActivity() {
  private var screenCaptureCallback: Any? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    // Set the theme to AppTheme BEFORE onCreate to support
    // coloring the background, status bar, and navigation bar.
    // This is required for expo-splash-screen.
    setTheme(R.style.AppTheme);
    super.onCreate(null)
    applyPreferredHighRefreshRate()
    // 冷启动：先收下分享 Intent，等 JS 调 intakeShare 时再复制文件
    ShareInbox.offer(intent)
    // 覆盖安装或从桌面回到 App 时主动刷新桌面小组件 PendingIntent，避免失效无响应
    runCatching { DshWidgetProvider.refresh(this) }
  }

  override fun onStart() {
    super.onStart()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE && screenCaptureCallback == null) {
      val cb = Activity.ScreenCaptureCallback {
        HostModule.notifyScreenCaptured(applicationContext)
      }
      screenCaptureCallback = cb
      runCatching { registerScreenCaptureCallback(mainExecutor, cb) }
    }
  }

  override fun onPause() {
    // 在退后台瞬间（仍享有前台豁免权）同步确保前台保活服务、WakeLock 与防冻结静音保活就位，
    // 彻底杜绝异步 JS 桥晚到几十毫秒在 Android 14+ 触发 ForegroundServiceStartNotAllowedException
    // 以及国产 ROM（Hans/Millet/Pem）对整个 uid/cgroup（含 proot/node 子进程）写入冻结。
    if (cool.cnb.dshpalm.host.HostRuntime.shouldKeepAliveInBackground()) {
      runCatching {
        startForegroundService(
          cool.cnb.dshpalm.host.HostService.runKeepaliveIntent(this, true, background = true),
        )
      }
    }
    super.onPause()
  }

  override fun onStop() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      val cb = screenCaptureCallback as? Activity.ScreenCaptureCallback
      if (cb != null) {
        runCatching { unregisterScreenCaptureCallback(cb) }
      }
      screenCaptureCallback = null
    }
    super.onStop()
  }

  override fun onResume() {
    super.onResume()
    // 回到前台立即释放后台防冻结静音音轨，确保零多余占用
    cool.cnb.dshpalm.host.SilentKeepaliveAudio.stop()
    applyPreferredHighRefreshRate()
    runCatching { DshWidgetProvider.refresh(this) }
  }

  /**
   * 主动向 SurfaceFlinger / ROM（ColorOS、HyperOS、OriginOS 等）声明首选当前分辨率下的最高刷新率（120Hz+），
   * 避免默认被系统限流在 60Hz / 90Hz 档位。每次 onResume 重新声明以防退后台后被重置。
   */
  private fun applyPreferredHighRefreshRate() {
    runCatching {
      val currentDisplay = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        display
      } else {
        @Suppress("DEPRECATION")
        windowManager.defaultDisplay
      } ?: return

      val currentMode = currentDisplay.mode
      val sameResolutionModes = currentDisplay.supportedModes.filter {
        it.physicalWidth == currentMode.physicalWidth &&
          it.physicalHeight == currentMode.physicalHeight
      }
      val bestMode = (if (sameResolutionModes.isNotEmpty()) sameResolutionModes else currentDisplay.supportedModes.toList())
        .maxByOrNull { it.refreshRate }
        ?: return

      val attrs = window.attributes
      if (attrs.preferredDisplayModeId != bestMode.modeId || attrs.preferredRefreshRate != bestMode.refreshRate) {
        attrs.preferredDisplayModeId = bestMode.modeId
        attrs.preferredRefreshRate = bestMode.refreshRate
        window.attributes = attrs
      }
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    // App 在后台时分享进来也要接住（见 PITFALLS E2）
    ShareInbox.offer(intent)
  }

  override fun onRequestPermissionsResult(
      requestCode: Int,
      permissions: Array<out String>,
      grantResults: IntArray
  ) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    if (requestCode == 4713) {
      HostModule.onLanPermissionResult(
        grantResults.isNotEmpty() &&
          grantResults.all { it == android.content.pm.PackageManager.PERMISSION_GRANTED }
      )
    } else if (requestCode == 4714) {
      HostModule.onAudioPermissionResult(
        grantResults.isNotEmpty() &&
          grantResults.all { it == android.content.pm.PackageManager.PERMISSION_GRANTED }
      )
    }
  }

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "main"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate {
    return ReactActivityDelegateWrapper(
          this,
          BuildConfig.IS_NEW_ARCHITECTURE_ENABLED,
          object : DefaultReactActivityDelegate(
              this,
              mainComponentName,
              fabricEnabled
          ){})
  }

  /**
    * Align the back button behavior with Android S
    * where moving root activities to background instead of finishing activities.
    * @see <a href="https://developer.android.com/reference/android/app/Activity#onBackPressed()">onBackPressed</a>
    */
  override fun invokeDefaultOnBackPressed() {
      if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.R) {
          if (!moveTaskToBack(false)) {
              // For non-root activities, use the default implementation to finish them.
              super.invokeDefaultOnBackPressed()
          }
          return
      }

      // Use the default back button implementation on Android S
      // because it's doing more than [Activity.moveTaskToBack] in fact.
      super.invokeDefaultOnBackPressed()
  }
}
