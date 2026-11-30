package cool.cnb.dshpalm.host

import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap

/**
 * 国产 ROM 后台防冻结与保活健康体检（零黑魔法、纯官方设置页直达）：
 * - 汇总通知权限、AOSP 忽略电池优化状态、设备品牌与可用厂商后台页；
 * - 按制造商/品牌尝试精准跳转 ColorOS / HyperOS / OriginOS / HarmonyOS / MagicOS / OneUI
 *   的后台耗电/自启动设置页，均不可达时优雅回退应用详情页。
 */
object OemKeepaliveHelper {

    fun getBackgroundHealth(ctx: Context): WritableMap {
        val pm = ctx.getSystemService(PowerManager::class.java)
        val nm = ctx.getSystemService(NotificationManager::class.java)
        val batteryWhitelisted = runCatching {
            pm?.isIgnoringBatteryOptimizations(ctx.packageName) == true
        }.getOrDefault(false)
        val notificationsGranted = runCatching {
            val enabled = nm?.areNotificationsEnabled() == true
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                enabled && ctx.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) ==
                    PackageManager.PERMISSION_GRANTED
            } else {
                enabled
            }
        }.getOrDefault(false)

        val manufacturer = Build.MANUFACTURER ?: ""
        val brand = Build.BRAND ?: ""
        val model = Build.MODEL ?: ""
        val hasOemRoute = resolveOemIntent(ctx, manufacturer, brand) != null

        return Arguments.createMap().apply {
            putBoolean("notificationsGranted", notificationsGranted)
            putBoolean("batteryWhitelisted", batteryWhitelisted)
            putString("manufacturer", manufacturer)
            putString("brand", brand)
            putString("model", model)
            putInt("sdkInt", Build.VERSION.SDK_INT)
            putBoolean("hasOemRoute", hasOemRoute)
        }
    }

    fun openNotificationSettings(ctx: Context): Boolean {
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
            }
        } else {
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:${ctx.packageName}")
            }
        }.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return runCatching {
            ctx.startActivity(intent)
            true
        }.getOrDefault(false)
    }

    fun openOemBackgroundSettings(ctx: Context): Boolean {
        val target = resolveOemIntent(ctx, Build.MANUFACTURER ?: "", Build.BRAND ?: "")
        if (target != null) {
            val opened = runCatching {
                ctx.startActivity(target)
                true
            }.getOrDefault(false)
            if (opened) return true
        }
        return runCatching {
            val fallback = Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:${ctx.packageName}"),
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ctx.startActivity(fallback)
            true
        }.getOrDefault(false)
    }

    private fun resolveOemIntent(ctx: Context, manufacturer: String, brand: String): Intent? {
        val key = "${manufacturer.lowercase()} ${brand.lowercase()}"
        val pkg = ctx.packageName
        val label = runCatching {
            ctx.applicationInfo.loadLabel(ctx.packageManager).toString()
        }.getOrDefault("Crabstack")

        val candidates = ArrayList<Intent>()

        fun addComp(targetPkg: String, cls: String, extras: (Intent.() -> Unit)? = null) {
            val intent = Intent().apply {
                component = ComponentName(targetPkg, cls)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                extras?.invoke(this)
            }
            candidates.add(intent)
        }

        when {
            key.contains("oppo") || key.contains("oneplus") || key.contains("realme") -> {
                addComp("com.oplus.battery", "com.oplus.powermanager.fuelgaue.PowerUsageModelActivity") {
                    putExtra("package_name", pkg)
                    putExtra("package_label", label)
                }
                addComp("com.coloros.oppoguardelf", "com.coloros.powermanager.fuelgaue.PowerUsageModelActivity") {
                    putExtra("package_name", pkg)
                    putExtra("package_label", label)
                }
                addComp("com.oplus.safecenter", "com.oplus.safecenter.permission.startup.StartupAppListActivity")
                addComp("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity")
            }
            key.contains("xiaomi") || key.contains("redmi") || key.contains("poco") -> {
                addComp("com.miui.powerkeeper", "com.miui.powerkeeper.ui.HiddenAppsConfigActivity") {
                    putExtra("package_name", pkg)
                    putExtra("package_label", label)
                }
                addComp("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity")
            }
            key.contains("vivo") || key.contains("iqoo") -> {
                addComp("com.vivo.abe", "com.vivo.applicationbehaviorengine.ui.ExcessivePowerManagerActivity")
                addComp("com.iqoo.powersaving", "com.iqoo.powersaving.PowerSavingManagerActivity")
                addComp("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity")
            }
            key.contains("honor") -> {
                addComp("com.hihonor.systemmanager", "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity")
                addComp("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity")
            }
            key.contains("huawei") -> {
                addComp("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity")
                addComp("com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity")
            }
            key.contains("samsung") -> {
                addComp("com.samsung.android.lool", "com.samsung.android.sm.battery.ui.BatteryActivity")
                addComp("com.samsung.android.sm", "com.samsung.android.sm.battery.ui.BatteryActivity")
            }
        }

        val pm = ctx.packageManager
        for (candidate in candidates) {
            val resolved = runCatching {
                pm.resolveActivity(candidate, PackageManager.MATCH_DEFAULT_ONLY)
            }.getOrNull()
            if (resolved != null && resolved.activityInfo?.exported != false) {
                return candidate
            }
        }
        return null
    }
}
