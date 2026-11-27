package cool.cnb.dshpalm.host

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import cool.cnb.dshpalm.AppVisibility
import cool.cnb.dshpalm.system.DshWidgetProvider

/**
 * 前台服务：把引擎和桥挂在一个常驻通知下面。
 *
 * 命令从 Intent extra 里来（engineCmd / bridgeCmd / port），
 * 这样同一份代码在真机（proot + node）和模拟器（假命令）上都能跑。
 */
class HostService : Service() {

    companion object {
        const val CHANNEL_ID = "dsh-palm-host"
        const val NOTIFICATION_ID = 4701
        const val ACTION_START = "cool.cnb.dshpalm.host.START"
        const val ACTION_STOP = "cool.cnb.dshpalm.host.STOP"
        const val ACTION_RUN_KEEPALIVE = "cool.cnb.dshpalm.host.RUN_KEEPALIVE"
        const val ACTION_RUN_PROGRESS = "cool.cnb.dshpalm.host.RUN_PROGRESS"
        const val ACTION_STOP_RUN = "cool.cnb.dshpalm.host.STOP_RUN"
        const val BROADCAST_STOP_RUN = "cool.cnb.dshpalm.host.ACTION_STOP_RUN_EVENT"

        const val EXTRA_ENGINE_CMD = "engineCmd"
        const val EXTRA_BRIDGE_CMD = "bridgeCmd"
        const val EXTRA_PORT = "port"
        const val EXTRA_RUN_ACTIVE = "active"
        const val EXTRA_RUN_TEXT = "runText"
        const val EXTRA_RUN_PROGRESS = "runProgress"
        const val EXTRA_BACKGROUND = "background"

        fun startIntent(context: Context, engineCmd: String?, bridgeCmd: String?, port: Int): Intent =
            Intent(context, HostService::class.java).apply {
                action = ACTION_START
                if (engineCmd != null) putExtra(EXTRA_ENGINE_CMD, engineCmd)
                if (bridgeCmd != null) putExtra(EXTRA_BRIDGE_CMD, bridgeCmd)
                if (port > 0) putExtra(EXTRA_PORT, port)
            }

        fun runKeepaliveIntent(context: Context, active: Boolean, background: Boolean = false): Intent =
            Intent(context, HostService::class.java).apply {
                action = ACTION_RUN_KEEPALIVE
                putExtra(EXTRA_RUN_ACTIVE, active)
                if (background) putExtra(EXTRA_BACKGROUND, true)
            }

        fun runProgressIntent(context: Context, text: String, progress: Int): Intent =
            Intent(context, HostService::class.java).apply {
                action = ACTION_RUN_PROGRESS
                putExtra(EXTRA_RUN_TEXT, text)
                putExtra(EXTRA_RUN_PROGRESS, progress)
            }

        fun stopRunIntent(context: Context): Intent =
            Intent(context, HostService::class.java).apply { action = ACTION_STOP_RUN }

        fun stopIntent(context: Context): Intent =
            Intent(context, HostService::class.java).apply { action = ACTION_STOP }
    }

    private var engineCmd = ""
    private var bridgeCmd = ""
    private var port = 8788
    /** 上一次写进通知的文字/进度，避免每 2% 进度都重画一遍 */
    private var lastNotification = ""
    private var lastProgress = Int.MIN_VALUE
    private var lastIncludeStop = false
    private var runText = "正在后台继续生成…"
    private var runProgress = -1
    /** startForeground 之后才允许 notify()：之前发通知会被系统当成后台通知 */
    private var foregroundStarted = false
    /** 当前前台服务是否已附加 mediaPlayback 类型（供后台防冻结静音音轨使用） */
    private var mediaPlaybackForeground = false
    /** 是否已经启动完整引擎（proot）；轻引擎仅保活时为 false，结束后需自行停止前台服务 */
    @Volatile private var hostStarted = false
    @Volatile private var runKeepalive = false
    /** 前后台切换时联动防冻结静音音轨：仅后台且有活跃任务时开启，回前台立即释放 */
    private val visibilityListener: (Boolean) -> Unit = { fg ->
        syncSilentKeepaliveAudio(inBackground = !fg)
    }
    /** proot 里的桥要发 mDNS；Android 默认会过滤组播包 */
    private var multicastLock: WifiManager.MulticastLock? = null
    /** 后台生成/绘图期间保持 WiFi 连接不被系统休眠断开 */
    private var wifiLock: WifiManager.WifiLock? = null
    /** 后台活跃生成期间持有部分唤醒锁，防止 ColorOS/Android 冻结 JS 线程与 proot 进程 */
    private var wakeLock: PowerManager.WakeLock? = null
    /** 网络切换（Wi-Fi ↔ 5G）时同步更新 rootfs /etc/resolv.conf */
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    /** 进度/状态变化就更新常驻通知：锁屏上也能看到"解压 42%"这种话 */
    private val statusListener: (HostRuntime.Status) -> Unit = { s ->
        if (s.engine == "ready") {
            RuntimeInstaller.markDshOverrideHealthy(applicationContext)
        }
        if (hostStarted) {
            val text = if (runKeepalive && runText.isNotBlank()) runText else statusText(s)
            val progress = if (runKeepalive) runProgress else if (s.engine == "starting") s.progress else Int.MIN_VALUE
            updateNotification(text, progress, runKeepalive)
            runCatching { DshWidgetProvider.refresh(this, text) }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
        HostRuntime.addListener(statusListener)
        AppVisibility.addListener(visibilityListener)
        registerDnsWatcher()
    }

    override fun onDestroy() {
        AppVisibility.removeListener(visibilityListener)
        SilentKeepaliveAudio.stop()
        unregisterDnsWatcher()
        releaseWakeLock()
        releaseWifiLock()
        releaseMulticastLock()
        hostStarted = false
        runKeepalive = false
        foregroundStarted = false
        mediaPlaybackForeground = false
        HostRuntime.removeListener(statusListener)
        super.onDestroy()
    }

    private fun syncSilentKeepaliveAudio(inBackground: Boolean) {
        val shouldPlay = inBackground &&
            HostRuntime.shouldHoldBackgroundAudio() &&
            (runKeepalive || hostStarted || HostRuntime.hasActiveRun())
        if (shouldPlay) {
            if (foregroundStarted && !mediaPlaybackForeground && Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                runCatching {
                    startForeground(
                        NOTIFICATION_ID,
                        buildNotification(lastNotification.ifBlank { runText }, lastProgress, lastIncludeStop),
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
                    )
                    mediaPlaybackForeground = true
                }
            }
            SilentKeepaliveAudio.start()
        } else {
            SilentKeepaliveAudio.stop()
        }
    }

    private fun registerDnsWatcher() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N || networkCallback != null) return
        runCatching {
            val cm = getSystemService(ConnectivityManager::class.java) ?: return
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    if (hostStarted) RuntimeInstaller.ensureDns(applicationContext)
                }

                override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
                    if (hostStarted) RuntimeInstaller.ensureDns(applicationContext)
                }
            }
            cm.registerDefaultNetworkCallback(cb)
            networkCallback = cb
        }
    }

    private fun unregisterDnsWatcher() {
        val cb = networkCallback ?: return
        networkCallback = null
        runCatching {
            getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(cb)
        }
    }

    private fun statusText(s: HostRuntime.Status): String = when {
        s.engine == "failed" || s.bridge == "failed" -> s.error ?: "启动失败"
        s.engine == "ready" && s.bridge == "ready" -> "已就绪"
        s.phase.isNotEmpty() ->
            s.phase + if (s.progress in 1..99) " · ${s.progress}%" else ""
        else -> "引擎启动中…"
    }

    private fun acquireMulticastLock() {
        if (multicastLock?.isHeld == true) return
        runCatching {
            val wifi = applicationContext.getSystemService(WifiManager::class.java) ?: return
            multicastLock = wifi.createMulticastLock("dsh-palm-mdns").apply {
                setReferenceCounted(false)
                acquire()
            }
        }
    }

    private fun acquireWifiLock() {
        if (wifiLock?.isHeld == true) return
        runCatching {
            val wifi = applicationContext.getSystemService(WifiManager::class.java) ?: return
            val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            } else {
                @Suppress("DEPRECATION")
                WifiManager.WIFI_MODE_FULL_HIGH_PERF
            }
            wifiLock = wifi.createWifiLock(mode, "dsh-palm:active-run").apply {
                setReferenceCounted(false)
                acquire()
            }
        }
    }

    private fun acquireWakeLock() {
        runCatching {
            val pm = applicationContext.getSystemService(PowerManager::class.java) ?: return
            val existing = wakeLock ?: pm.newWakeLock(
                PowerManager.PARTIAL_WAKE_LOCK,
                "dsh-palm:active-run",
            ).apply {
                setReferenceCounted(false)
                wakeLock = this
            }
            // 带 30 分钟安全上限，避免极端异常场景永久占锁耗电；进度与流式分片推进时自动续期
            existing.acquire(30L * 60L * 1000L)
        }
    }

    private fun releaseWakeLock() {
        runCatching {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        }
        wakeLock = null
    }

    private fun releaseWifiLock() {
        runCatching {
            if (wifiLock?.isHeld == true) wifiLock?.release()
        }
        wifiLock = null
    }

    private fun releaseMulticastLock() {
        runCatching {
            if (multicastLock?.isHeld == true) multicastLock?.release()
        }
        multicastLock = null
    }

    private fun updateNotification(text: String, progress: Int = Int.MIN_VALUE, includeStopRun: Boolean = false) {
        if (!foregroundStarted) return
        if (text == lastNotification && progress == lastProgress && includeStopRun == lastIncludeStop) return
        lastNotification = text
        lastProgress = progress
        lastIncludeStop = includeStopRun
        runCatching {
            getSystemService(NotificationManager::class.java).notify(
                NOTIFICATION_ID,
                buildNotification(text, progress, includeStopRun),
            )
        }
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        android.util.Log.w("dsh-palm", "[service] onTimeout startId=$startId fgsType=$fgsType activeRun=${HostRuntime.hasActiveRun()} hostStarted=$hostStarted")
        if (HostRuntime.hasActiveRun() || hostStarted) {
            // specialUse 类型无短超时限制；若旧系统或复合类型回调 onTimeout 但任务仍在跑，尝试以 specialUse 重新维持前台，绝不强杀正在跑的会话
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val ok = runCatching {
                    startForeground(
                        NOTIFICATION_ID,
                        buildNotification(lastNotification.ifBlank { "正在后台继续运行…" }, lastProgress, lastIncludeStop),
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
                    )
                    true
                }.getOrDefault(false)
                if (ok) return
            }
        }
        runKeepalive = false
        SilentKeepaliveAudio.stop()
        releaseWakeLock()
        releaseWifiLock()
        foregroundStarted = false
        mediaPlaybackForeground = false
        runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
        runCatching { stopSelf(startId) }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        android.util.Log.i("dsh-palm", "[service] onStartCommand action=" + (intent?.action ?: "null") + " engine=" + (intent?.getStringExtra(EXTRA_ENGINE_CMD) ?: "null"))
        if (intent?.action == ACTION_STOP) {
            hostStarted = false
            runKeepalive = false
            foregroundStarted = false
            mediaPlaybackForeground = false
            SilentKeepaliveAudio.stop()
            HostRuntime.stop()
            releaseWakeLock()
            releaseWifiLock()
            releaseMulticastLock()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        if (intent?.action == ACTION_STOP_RUN) {
            runKeepalive = false
            runText = "正在后台继续生成…"
            runProgress = -1
            SilentKeepaliveAudio.stop()
            releaseWakeLock()
            releaseWifiLock()
            sendBroadcast(Intent(BROADCAST_STOP_RUN).setPackage(packageName))
            if (!hostStarted) {
                foregroundStarted = false
                mediaPlaybackForeground = false
                releaseMulticastLock()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            } else {
                updateNotification(statusText(HostRuntime.status()), Int.MIN_VALUE, false)
            }
            return START_NOT_STICKY
        }

        if (intent?.action == ACTION_RUN_PROGRESS) {
            if (!runKeepalive) return START_NOT_STICKY
            val nextText = intent.getStringExtra(EXTRA_RUN_TEXT)?.trim()
            if (!nextText.isNullOrEmpty()) runText = nextText
            runProgress = intent.getIntExtra(EXTRA_RUN_PROGRESS, -1)
            acquireWakeLock()
            syncSilentKeepaliveAudio(inBackground = !AppVisibility.foreground)
            if (foregroundStarted) {
                updateNotification(runText, runProgress, true)
            }
            return START_NOT_STICKY
        }

        if (intent?.action == ACTION_RUN_KEEPALIVE) {
            val active = intent.getBooleanExtra(EXTRA_RUN_ACTIVE, false)
            val inBg = intent.getBooleanExtra(EXTRA_BACKGROUND, false) || !AppVisibility.foreground
            runKeepalive = active
            if (active) {
                runText = "正在后台继续生成…"
                runProgress = -1
                val wantMedia = inBg && HostRuntime.shouldHoldBackgroundAudio()
                if (!foregroundStarted || (wantMedia && !mediaPlaybackForeground)) {
                    startInForeground(runText, runProgress, true, includeMediaPlayback = wantMedia)
                } else {
                    updateNotification(runText, runProgress, true)
                }
                acquireWakeLock()
                acquireWifiLock()
                acquireMulticastLock()
                syncSilentKeepaliveAudio(inBackground = inBg)
            } else {
                runText = "正在后台继续生成…"
                runProgress = -1
                SilentKeepaliveAudio.stop()
                releaseWakeLock()
                releaseWifiLock()
                if (!hostStarted) {
                    foregroundStarted = false
                    mediaPlaybackForeground = false
                    releaseMulticastLock()
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                } else {
                    updateNotification(statusText(HostRuntime.status()), Int.MIN_VALUE, false)
                }
            }
            return START_NOT_STICKY
        }

        hostStarted = true

        // 命令来源优先级：Intent extra > 外部配置文件 > 默认值
        // 配置文件放 getExternalFilesDir(null)/host.json，adb 可以直接推，
        // 联调时不用在手机上敲长命令。
        val cfg = readConfigFile()
        android.util.Log.i("dsh-palm", "[service] externalDir=" + (getExternalFilesDir(null)?.absolutePath ?: "null") + " cfg=" + (cfg != null))
        engineCmd = intent?.getStringExtra(EXTRA_ENGINE_CMD)
            ?: cfg?.optString("engineCmd")?.takeIf { it.isNotBlank() }
            ?: defaultEngineCmd()
        bridgeCmd = intent?.getStringExtra(EXTRA_BRIDGE_CMD)
            ?: cfg?.optString("bridgeCmd")?.takeIf { it.isNotBlank() }
            ?: defaultBridgeCmd()
        port = intent?.getIntExtra(EXTRA_PORT, 0)
            ?: cfg?.optInt("port", 0)?.takeIf { it > 0 }
            ?: 8788

        startInForeground()
        acquireWakeLock()
        acquireWifiLock()
        acquireMulticastLock()
        applySafeModeIfRequested()
        val runtimePaths = RuntimeInstaller.paths(applicationContext)
        HostRuntime.start(
            context = applicationContext,
            engineCmd = engineCmd,
            bridgeCmd = bridgeCmd,
            bridgePort = port,
            prepare = {
                RuntimeInstaller.withLock {
                // 整个 prepare 都在同一把锁里：MainApplication 的 cleanupStale() 不能
                // 在解压/写补丁过程中把 rootfs 删掉（0.2.8 的「完整模式启动失败」之一）。
                val installed = RuntimeInstaller.install(
                    applicationContext,
                    { line -> HostRuntime.note(line) },
                    { label, pct -> HostRuntime.progress(label, pct) },
                )
                if (!installed) {
                    val missing = RuntimeInstaller.verifyRuntime(applicationContext)
                    throw IllegalStateException(
                        if (missing.isEmpty()) {
                            "运行时解压失败：检查存储空间/日志（files/logs/engine.log）"
                        } else {
                            "运行时缺关键文件：" + missing.joinToString("，")
                        },
                    )
                }
                // 不要用 && 串起来：前一步返回 false 会把后面的 shim/补丁一起跳过，
                // 导致修了 xdg-user-dir 也同步不进去（release 踩过）。
                if (!RuntimeInstaller.ensureExecutable(applicationContext)) {
                    throw IllegalStateException("运行时里的 node 不可执行：检查 APK 的 payload.bin 是否完整")
                }
                if (!RuntimeInstaller.ensureLayout(applicationContext) { line -> HostRuntime.note(line) }) {
                    throw IllegalStateException("运行时目录准备失败：检查应用存储空间")
                }
                // Python 层里也带了一份 Windows 打的 xdg-user-dir（CRLF），必须在
                // ensureShims **之前**解压，否则会把我们的 LF shim 覆盖回去，
                // dsh 初始化工作区时报 `case ... in` 语法错误。
                RuntimeInstaller.ensurePython(applicationContext) { line -> HostRuntime.note(line) }
                if (!RuntimeInstaller.ensurePatch(applicationContext) { line -> HostRuntime.note(line) }) {
                    throw IllegalStateException("运行时补丁写入失败：检查 APK assets/patch 是否完整")
                }
                RuntimeInstaller.ensureShims(applicationContext) { line -> HostRuntime.note(line) }
                RuntimeInstaller.pruneRuntime(applicationContext) { line -> HostRuntime.note(line) }
                RuntimeInstaller.noteDshOverrideBootAttempt(applicationContext) { line -> HostRuntime.note(line) }
                patchAskUserTimeout(applicationContext)
                // 补丁写完再自检一次：yaml/dist/doc 这类运行时文件缺失会在这里报出来，
                // 而不是等 60 秒后只说「引擎没打印 token」。
                val stillMissing = RuntimeInstaller.verifyRuntime(applicationContext)
                if (stillMissing.isNotEmpty()) {
                    throw IllegalStateException("运行时自检失败：缺 " + stillMissing.joinToString("，"))
                }
                true
                }
            },
            env = mapOf(
                "PROOT_LOADER" to runtimePaths.loader,
                "LD_LIBRARY_PATH" to runtimePaths.libDir.absolutePath,
                // 关键：不覆盖 PATH 的话，引擎继承的是 Android 的 PATH（/system/bin…），
                // 客体里的 dash 按它去找 head/sleep 一律 not found。
                "PATH" to "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
                "HOME" to "/root",
                "TERM" to "dumb",
                "LANG" to "C.UTF-8",
                // proot 下移动网常返回 IPv6 DNS/AAAA，Node 优先走 IPv4 可避免握手卡死
                "NODE_OPTIONS" to "--dns-result-order=ipv4first",
                // 桥的设备密钥放在 bind 进来的 /bridge 上：换镜像不会把配对状态冲掉
                "DSH_PALM_DEVICES" to "/bridge/devices.json",
                // 宿主身份和 mDNS 广播用；桌面桥不设这个变量，默认 desktop
                "DSH_PALM_HOST_KIND" to "phone",
            ),
        )
        // START_NOT_STICKY：系统回收后不要自己把 proot 拉起来。
        // 轻引擎默认之后，完整引擎必须是用户显式触发的。
        return START_NOT_STICKY
    }

    /**
     * 手机端不能在 15 秒内回答 ask_user_question：用户可能正在锁屏/切后台，
     * 回来时问题已经超时，只剩一条 "tool call was interrupted" 的错误。
     * dsh 的 timed 模式超时值写在 profile 里，启动前把它改长；同时把 persona
     * 里"不要超过 20（推荐 15）"的约束改掉，否则模型仍会传一个很短的 timeout。
     */
    private fun patchAskUserTimeout(context: Context) {
        val profiles = java.io.File(context.filesDir, "home/.dsh/profiles")
        if (!profiles.exists()) return
        var changed = 0
        profiles.walkTopDown()
            .filter { it.isFile && (it.extension == "yml" || it.extension == "yaml") }
            .forEach { file ->
                val text = runCatching { file.readText() }.getOrNull() ?: return@forEach
                if (!text.contains("dsh-tool-ask-user")) return@forEach
                var next = text.replace(
                    Regex("(mode:\\s*timed\\s*\\r?\\n\\s*timeout:\\s*)\\d+"),
                ) { match -> match.groupValues[1] + "86400" }
                next = next.replace(
                    Regex("不要超过\\s*20\\s*[（(]推荐\\s*15[）)]"),
                    "推荐 86400（保持到用户回来）",
                )
                next = next.replace("推荐 15", "推荐 86400")
                if (next != text) {
                    runCatching { file.writeText(next) }.onSuccess { changed += 1 }
                }
            }
        if (changed > 0) HostRuntime.note("[host] ask-user timeout → 86400（$changed 个 profile）")
    }

    /**
     * 安全模式：把 profiles 目录挪走，让引擎用默认 profile 重新起。
     * 只在"连续失败 3 次"或用户在设置里主动点「安全模式重启」时触发，一次性。
     */
    private fun applySafeModeIfRequested() {
        val prefs = getSharedPreferences("dsh-palm", MODE_PRIVATE)
        if (!prefs.getBoolean("safeModeNext", false)) return
        prefs.edit().putBoolean("safeModeNext", false).apply()
        val profiles = java.io.File(applicationContext.filesDir, "home/.dsh/profiles")
        if (!profiles.exists()) {
            HostRuntime.note("[host] 安全模式：profiles 不存在，直接按默认启动")
            return
        }
        val backup = java.io.File(profiles.parentFile, "profiles.broken-${System.currentTimeMillis()}")
        val ok = profiles.renameTo(backup)
        HostRuntime.note("[host] 安全模式：profiles → ${backup.name}（ok=$ok）")
    }

    /** 外部配置文件（可选）：{ "engineCmd": "...", "bridgeCmd": "...", "port": 8788 } */
    private fun readConfigFile(): org.json.JSONObject? {
        return try {
            val dir = getExternalFilesDir(null) ?: return null
            val file = java.io.File(dir, "host.json")
            if (!file.exists()) return null
            org.json.JSONObject(file.readText())
        } catch (_: Throwable) {
            null
        }
    }
    private fun startInForeground(
        initialText: String = "引擎启动中…",
        progress: Int = Int.MIN_VALUE,
        includeStopRun: Boolean = false,
        includeMediaPlayback: Boolean = false,
    ) {
        lastNotification = initialText
        lastProgress = progress
        lastIncludeStop = includeStopRun
        foregroundStarted = true
        val notification = buildNotification(initialText, progress, includeStopRun)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            // Android 14/15/16：活跃后台任务时同时声明 specialUse + mediaPlayback，
            // 配合零焦点静音音轨稳定豁免国产 ROM（Hans/Millet/Pem）的 Cgroup v2 进程树冻结。
            val fgsType = if (includeMediaPlayback) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            }
            val ok = runCatching {
                startForeground(NOTIFICATION_ID, notification, fgsType)
                mediaPlaybackForeground = includeMediaPlayback
                true
            }.getOrDefault(false)
            if (!ok && includeMediaPlayback) {
                mediaPlaybackForeground = false
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val fgsType = if (includeMediaPlayback) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            }
            mediaPlaybackForeground = includeMediaPlayback
            startForeground(NOTIFICATION_ID, notification, fgsType)
        } else {
            mediaPlaybackForeground = includeMediaPlayback
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(CHANNEL_ID, "Crabstack 引擎", NotificationManager.IMPORTANCE_LOW).apply {
            description = "引擎和桥的运行状态"
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(
        text: String,
        progress: Int = Int.MIN_VALUE,
        includeStopRun: Boolean = false,
    ): Notification {
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        val open = Intent(this, cool.cnb.dshpalm.MainActivity::class.java).apply {
            action = Intent.ACTION_VIEW
            data = Uri.parse("dshpalm://session?source=engine")
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pending = PendingIntent.getActivity(
            this,
            4701,
            open,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        builder
            .setContentTitle("Crabstack")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setOngoing(true)
            .setContentIntent(pending)
        if (progress == -1) {
            builder.setProgress(0, 0, true)
        } else if (progress in 0..100) {
            builder.setProgress(100, progress, false)
        }
        if (includeStopRun) {
            val stopPending = PendingIntent.getService(
                this,
                4702,
                stopRunIntent(this),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            val action = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Notification.Action.Builder(null, "停止", stopPending).build()
            } else {
                @Suppress("DEPRECATION")
                Notification.Action.Builder(0, "停止", stopPending).build()
            }
            builder.addAction(action)
        }
        return builder.build()
    }

    /** 真机默认：proot 里跑 dsh web */
    private fun defaultEngineCmd(): String {
        val home = getSharedPreferences("dsh-palm", MODE_PRIVATE).getString("engineCmd", null)
        if (!home.isNullOrBlank()) return home
        // 首装时 node 还没解压出来，hasNode 一定是 false —— 但 APK 里带着 payload 就说明
        // 装完就有 node。只按 hasNode 判断会在「全新安装的第一次启动」选错成冒烟脚本。
        return if (RuntimeInstaller.hasNode(this) || hasPayloadAsset()) {
            RuntimeInstaller.engineCmd(this)
        } else {
            RuntimeInstaller.smokeEngineCmd(this)
        }
    }

    /** APK 的 assets 里有没有运行时载荷（决定装完能不能跑真 dsh） */
    private fun hasPayloadAsset(): Boolean =
        runCatching { assets.list("")?.contains(RuntimeInstaller.PAYLOAD_ASSET) == true }.getOrDefault(false)

    /** 真机默认：跑桥（token 和 port 由运行时替换） */
    private fun defaultBridgeCmd(): String {
        val saved = getSharedPreferences("dsh-palm", MODE_PRIVATE).getString("bridgeCmd", null)
        if (!saved.isNullOrBlank()) return saved
        // 桥和引擎跑在同一个 rootfs 里（/opt/dsh/bridge），不能落到 Android 的 node 上
        return RuntimeInstaller.bridgeCmd(this)
    }
}
