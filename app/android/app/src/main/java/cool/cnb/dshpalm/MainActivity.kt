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
    runCatching { DshWidgetProvider.refresh(this) }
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
