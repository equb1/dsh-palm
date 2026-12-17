package cool.cnb.dshpalm.host

import android.app.Activity
import android.app.AppOpsManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.StatusBarManager
import android.appwidget.AppWidgetManager
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ComponentName
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.media.MediaScannerConnection
import android.os.Environment
import android.provider.MediaStore
import android.view.View
import android.view.ViewGroup
import android.widget.Toast
import androidx.core.content.FileProvider
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.UIManagerHelper
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.atomic.AtomicBoolean
import android.net.Uri
import android.os.Build
import android.os.Process
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap

/**
 * RN 侧的入口：start / stop / status / logs。
 * 界面通过这些方法控制原生服务，不再需要 adb。
 */
class HostModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {

    @Volatile private var pendingPickPromise: Promise? = null
    @Volatile private var pendingSpeechDialogPromise: Promise? = null
    private val runKeepaliveStarted = AtomicBoolean(false)
    private val bgScheduler = java.util.concurrent.Executors.newSingleThreadScheduledExecutor { r ->
        Thread(r, "dsh-palm-bg-timer").apply { isDaemon = true }
    }
    private val bgHttpPool = java.util.concurrent.Executors.newCachedThreadPool { r ->
        Thread(r, "dsh-palm-bg-http").apply { isDaemon = true }
    }
    private val nativeSse = NativeSseClient(
        emit = { evt -> emitJsEvent("dshPalmSseEvent", evt) },
        onActivity = {
            if (runKeepaliveStarted.get()) {
                runCatching {
                    ctx.startService(HostService.runProgressIntent(ctx, "正在后台接收输出…", -1))
                }
            }
        },
    )
    private val offlineAsr by lazy {
        OfflineAsrEngine(ctx) { evt -> emitJsEvent("dshPalmOfflineAsrProgress", evt) }
    }
    private val apkUpdater by lazy {
        AppApkUpdater(ctx) { evt -> emitJsEvent("dshPalmApkDownloadProgress", evt) }
    }
    private val hostAudio = HostAudio(
        ctx,
        onPlaybackDone = { emitJsEvent("dshPalmAudioPlaybackEnded", null) },
        onSpeechEvent = { evt -> emitJsEvent("dshPalmSpeechEvent", evt) },
        onAudioAmplitude = { level ->
            emitJsEvent(
                "dshPalmAudioAmplitude",
                Arguments.createMap().apply { putDouble("level", level.toDouble()) },
            )
        },
        onPlaybackState = { evt -> emitJsEvent("dshPalmAudioPlaybackState", evt) },
    )
    private val stopRunReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == HostService.BROADCAST_STOP_RUN) {
                runKeepaliveStarted.set(false)
                emitJsEvent("dshPalmStopRun", null)
            }
        }
    }
    private val receiverRegistered = AtomicBoolean(false)

    init {
        activeInstance = java.lang.ref.WeakReference(this)
        HostRuntime.bindContext(ctx)
        HostService.onNetworkChanged = { nativeSse.onNetworkChanged() }
        // 后台轻量清理已完成安装的旧更新包 APK 与过期录音 WAV，防止缓存长期泄漏
        Thread({
            runCatching { AppApkUpdater.pruneStaleApks(ctx.applicationContext) }
            runCatching {
                val asrDir = File(ctx.cacheDir, "asr")
                val now = System.currentTimeMillis()
                asrDir.listFiles()?.forEach { f ->
                    if (f.isFile && now - f.lastModified() > 10 * 60 * 1000L) f.delete()
                }
            }
        }, "dsh-palm-cache-prune").apply { isDaemon = true }.start()
        val filter = IntentFilter(HostService.BROADCAST_STOP_RUN)
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                ctx.registerReceiver(stopRunReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                @Suppress("DEPRECATION")
                ctx.registerReceiver(stopRunReceiver, filter)
            }
            receiverRegistered.set(true)
        }
        ctx.addActivityEventListener(object : BaseActivityEventListener() {
            override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
                if (requestCode == SPEECH_DIALOG_REQ) {
                    val speechPromise = pendingSpeechDialogPromise ?: return
                    pendingSpeechDialogPromise = null
                    if (resultCode != Activity.RESULT_OK || data == null) {
                        speechPromise.resolve(
                            Arguments.createMap().apply {
                                putBoolean("cancelled", true)
                                putString("text", "")
                            },
                        )
                        return
                    }
                    val list = data.getStringArrayListExtra(android.speech.RecognizerIntent.EXTRA_RESULTS)
                    val text = list?.firstOrNull()?.trim().orEmpty()
                    speechPromise.resolve(
                        Arguments.createMap().apply {
                            putBoolean("cancelled", false)
                            putString("text", text)
                        },
                    )
                    return
                }
                if (requestCode != PICK_FILE_REQ) return
                val promise = pendingPickPromise ?: return
                pendingPickPromise = null
                if (resultCode != Activity.RESULT_OK || data == null) {
                    promise.resolve(Arguments.createArray())
                    return
                }
                val uris = collectStreamUris(data)
                if (uris.isEmpty()) {
                    promise.resolve(Arguments.createArray())
                    return
                }
                // 复制 + 算 hash 在后台线程做，主线程不碰文件内容
                Thread({
                    try {
                        val sources = uris.map { IntakeSource(uri = it.toString()) }
                        val (files, errors) = intakeSources(sources)
                        settleIntake(promise, files, errors)
                    } catch (t: Throwable) {
                        promise.reject("intake_failed", t.message ?: "读取文件失败", t)
                    }
                }, "dsh-intake-pick").start()
            }
        })
    }

    override fun getName(): String = "DshPalmHost"

    @ReactMethod
    fun start(engineCmd: String?, bridgeCmd: String?, port: Int, promise: Promise) {
        try {
            // 不要把默认值在这里填进去：服务端还有"配置文件 > 默认值"的优先级，
            // 这里塞了值就会把配置文件盖掉。空就传 null。
            val intent = HostService.startIntent(
                ctx,
                engineCmd?.takeIf { it.isNotBlank() },
                bridgeCmd?.takeIf { it.isNotBlank() },
                if (port > 0) port else 0,
            )
            ctx.startForegroundService(intent)
            promise.resolve(true)
        } catch (t: Throwable) {
            promise.reject("start_failed", t)
        }
    }

    @ReactMethod
    fun stop(promise: Promise) {
        try {
            ctx.startService(HostService.stopIntent(ctx))
            promise.resolve(true)
        } catch (t: Throwable) {
            promise.reject("stop_failed", t)
        }
    }

    @ReactMethod
    fun status(promise: Promise) {
        val s = HostRuntime.status()
        promise.resolve(toMap(s))
    }

    /**
     * JS 同步「有没有回合在跑」。
     * HostRuntime.onTrimMemory 在 moderate 档只会在没有活跃回合时停 proot，
     * 避免把正在生成的回复一起杀掉。
     */
    @ReactMethod
    fun setRunActive(active: Boolean, promise: Promise) {
        try {
            HostRuntime.bindContext(ctx)
            HostRuntime.setActiveRun(active)
            if (active) {
                runCatching {
                    ctx.startForegroundService(HostService.runKeepaliveIntent(ctx, true))
                    runKeepaliveStarted.set(true)
                }
            } else if (runKeepaliveStarted.compareAndSet(true, false)) {
                runCatching {
                    ctx.startService(HostService.runKeepaliveIntent(ctx, false))
                }
            }
            promise.resolve(true)
        } catch (_: Throwable) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun updateRunProgress(text: String?, progress: Int, promise: Promise) {
        try {
            if (!runKeepaliveStarted.get()) {
                promise.resolve(false)
                return
            }
            ctx.startService(HostService.runProgressIntent(ctx, text ?: "正在后台继续生成…", progress))
            promise.resolve(true)
        } catch (_: Throwable) {
            promise.resolve(false)
        }
    }

    // ---- 原生轻量录音 / 播放（DeepSeek ASR / TTS 用） ----

    @ReactMethod
    fun requestAudioPermission(promise: Promise) {
        if (hostAudio.hasRecordPermission()) {
            promise.resolve(true)
            return
        }
        val activity = ctx.currentActivity
        if (activity == null) {
            promise.resolve(false)
            return
        }
        pendingAudioPermission = promise
        activity.requestPermissions(arrayOf(android.Manifest.permission.RECORD_AUDIO), AUDIO_PERM_REQ)
    }

    @ReactMethod
    fun startAudioRecord(promise: Promise) {
        hostAudio.startRecord(promise)
    }

    @ReactMethod
    fun stopAudioRecord(promise: Promise) {
        hostAudio.stopRecord(promise)
    }

    @ReactMethod
    fun cancelAudioRecord(promise: Promise) {
        hostAudio.cancelRecord(promise)
    }

    @ReactMethod
    fun playAudioFile(pathOrUri: String, promise: Promise) {
        hostAudio.playFile(pathOrUri, promise)
    }

    @ReactMethod
    fun setBackgroundKeepaliveEnabled(enabled: Boolean, promise: Promise) {
        HostRuntime.setBackgroundKeepaliveEnabled(enabled)
        promise.resolve(true)
    }

    @ReactMethod
    fun ensureLightDaemon(setupJson: String, installIfMissing: Boolean, promise: Promise) {
        bgHttpPool.execute {
            try {
                val res = HostRuntime.ensureLightDaemon(ctx.applicationContext, setupJson, installIfMissing)
                val map = Arguments.createMap().apply {
                    putBoolean("ok", res.ok)
                    if (res.wsUrl != null) putString("wsUrl", res.wsUrl)
                    putBoolean("installing", res.installing)
                    if (res.error != null) putString("error", res.error)
                }
                promise.resolve(map)
            } catch (t: Throwable) {
                promise.resolve(
                    Arguments.createMap().apply {
                        putBoolean("ok", false)
                        putBoolean("installing", false)
                        putString("error", t.message ?: t.javaClass.simpleName)
                    },
                )
            }
        }
    }

    @ReactMethod
    fun configureLightDaemon(setupJson: String, promise: Promise) {
        bgHttpPool.execute {
            val ok = runCatching {
                HostRuntime.configureLightDaemon(ctx.applicationContext, setupJson)
            }.getOrDefault(false)
            promise.resolve(ok)
        }
    }

    /**
     * 原生后台定时器（不经过 RN JavaTimerManager）：
     * Activity 退后台后 Choreographer 停摆会导致 JS setTimeout 永久挂起，
     * 后台重试与轮询通过原生 ScheduledExecutor 直接唤醒 Hermes Promise。
     */
    @ReactMethod
    fun nativeSleep(ms: Int, promise: Promise) {
        val delay = ms.toLong().coerceIn(1L, 600_000L)
        bgScheduler.schedule(
            { runCatching { promise.resolve(true) } },
            delay,
            java.util.concurrent.TimeUnit.MILLISECONDS,
        )
    }

    /**
     * 原生后台 HTTP 请求（脱离 RN XMLHttpRequest + JavaTimerManager setTimeout(0) 冻结）：
     * 供快速模式在后台继续执行 web_search / web_fetch 等工具调用。
     */
    @ReactMethod
    fun nativeHttpFetch(
        urlString: String,
        method: String,
        headersJson: String,
        body: String?,
        timeoutMs: Int,
        promise: Promise,
    ) {
        bgHttpPool.execute {
            var conn: java.net.HttpURLConnection? = null
            try {
                val safeTimeout = timeoutMs.coerceIn(2_000, 120_000)
                conn = (java.net.URL(urlString).openConnection() as java.net.HttpURLConnection).apply {
                    requestMethod = method.uppercase().ifBlank { "GET" }
                    connectTimeout = safeTimeout.coerceAtMost(20_000)
                    readTimeout = safeTimeout
                    instanceFollowRedirects = true
                    useCaches = false
                }
                if (headersJson.isNotBlank()) {
                    runCatching {
                        val obj = org.json.JSONObject(headersJson)
                        val keys = obj.keys()
                        while (keys.hasNext()) {
                            val k = keys.next()
                            val v = obj.optString(k, "")
                            if (k.isNotEmpty()) conn.setRequestProperty(k, v)
                        }
                    }
                }
                if (!body.isNullOrEmpty() && conn.requestMethod != "GET" && conn.requestMethod != "HEAD") {
                    conn.doOutput = true
                    val bytes = body.toByteArray(Charsets.UTF_8)
                    conn.setFixedLengthStreamingMode(bytes.size)
                    conn.outputStream.use { out ->
                        out.write(bytes)
                        out.flush()
                    }
                }
                val status = conn.responseCode
                val statusText = conn.responseMessage ?: ""
                val contentType = conn.contentType ?: ""
                val stream = if (status in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)
                val text = if (stream != null) {
                    val maxBytes = 2 * 1024 * 1024
                    val out = java.io.ByteArrayOutputStream()
                    val buf = ByteArray(16 * 1024)
                    var total = 0
                    stream.use { ins ->
                        while (total < maxBytes) {
                            val n = ins.read(buf, 0, minOf(buf.size, maxBytes - total))
                            if (n <= 0) break
                            out.write(buf, 0, n)
                            total += n
                        }
                    }
                    out.toString(Charsets.UTF_8.name())
                } else {
                    ""
                }
                val res = Arguments.createMap().apply {
                    putBoolean("ok", status in 200..299)
                    putInt("status", status)
                    putString("statusText", statusText)
                    putString("contentType", contentType)
                    putString("text", text)
                }
                promise.resolve(res)
            } catch (t: Throwable) {
                val res = Arguments.createMap().apply {
                    putBoolean("ok", false)
                    putInt("status", 0)
                    putString("statusText", "")
                    putString("contentType", "")
                    putString("text", "")
                    putString("error", t.message ?: t.javaClass.simpleName)
                }
                promise.resolve(res)
            } finally {
                runCatching { conn?.disconnect() }
            }
        }
    }

    @ReactMethod
    fun startNativeSse(
        id: String,
        url: String,
        headersJson: String,
        body: String,
        idleTimeoutMs: Int,
        promise: Promise,
    ) {
        try {
            nativeSse.start(id, url, headersJson, body, idleTimeoutMs)
            promise.resolve(true)
        } catch (t: Throwable) {
            promise.reject("sse_start_failed", t)
        }
    }

    @ReactMethod
    fun abortNativeSse(id: String, promise: Promise) {
        runCatching { nativeSse.abort(id) }
        promise.resolve(true)
    }

    @ReactMethod
    fun getOfflineAsrStatus(promise: Promise) {
        runCatching { promise.resolve(offlineAsr.statusMap()) }
            .onFailure { promise.resolve(null) }
    }

    @ReactMethod
    fun downloadOfflineAsrModel(promise: Promise) {
        runCatching { promise.resolve(offlineAsr.startDownload()) }
            .onFailure { promise.reject("offline_asr_download_failed", it) }
    }

    @ReactMethod
    fun cancelOfflineAsrDownload(promise: Promise) {
        runCatching { offlineAsr.cancelDownload() }
        promise.resolve(true)
    }

    @ReactMethod
    fun deleteOfflineAsrModel(promise: Promise) {
        runCatching { promise.resolve(offlineAsr.deleteModel()) }
            .onFailure { promise.resolve(false) }
    }

    @ReactMethod
    fun setOfflineAsrEnabled(enabled: Boolean, promise: Promise) {
        runCatching {
            offlineAsr.setEnabled(enabled)
            promise.resolve(true)
        }.onFailure { promise.resolve(false) }
    }

    @ReactMethod
    fun transcribeOfflineAudio(fileUri: String, promise: Promise) {
        Thread({
            try {
                val text = offlineAsr.transcribeWavFile(fileUri)
                promise.resolve(text)
            } catch (t: Throwable) {
                promise.reject("offline_asr_failed", t.message ?: t.javaClass.simpleName, t)
            } finally {
                // 识别完成后立即删除 cacheDir/asr 内的临时录音 WAV，避免堆积
                runCatching {
                    val rawPath = if (fileUri.startsWith("file://")) Uri.parse(fileUri).path else fileUri
                    if (!rawPath.isNullOrBlank()) {
                        val f = File(rawPath)
                        val asrDir = File(ctx.cacheDir, "asr").canonicalPath
                        if (f.isFile && f.canonicalPath.startsWith(asrDir)) {
                            f.delete()
                        }
                    }
                }
            }
        }, "dsh-offline-asr-decode").start()
    }

    @ReactMethod
    fun stopAudioPlayback(promise: Promise) {
        hostAudio.stopPlayback(promise)
    }

    @ReactMethod
    fun isNativeSpeechAvailable(promise: Promise) {
        promise.resolve(hostAudio.isSpeechRecognitionAvailable())
    }

    @ReactMethod
    fun isSpeechDialogAvailable(promise: Promise) {
        promise.resolve(hostAudio.isSpeechDialogAvailable())
    }

    @ReactMethod
    fun launchSpeechDialog(localeTag: String?, promise: Promise) {
        val activity = ctx.currentActivity
        if (activity == null) {
            promise.reject("no_activity", "当前没有可见页面，无法打开系统语音弹窗")
            return
        }
        if (!hostAudio.isSpeechDialogAvailable()) {
            promise.reject("speech_dialog_unavailable", "设备未安装系统语音识别弹窗组件")
            return
        }
        pendingSpeechDialogPromise?.resolve(
            Arguments.createMap().apply {
                putBoolean("cancelled", true)
                putString("text", "")
            },
        )
        pendingSpeechDialogPromise = promise
        try {
            activity.startActivityForResult(hostAudio.buildSpeechDialogIntent(localeTag), SPEECH_DIALOG_REQ)
        } catch (t: Throwable) {
            pendingSpeechDialogPromise = null
            promise.reject("speech_dialog_failed", t.message ?: "启动系统语音识别弹窗失败", t)
        }
    }

    @ReactMethod
    fun startSpeechRecognition(localeTag: String?, promise: Promise) {
        hostAudio.startSpeechRecognition(localeTag, promise)
    }

    @ReactMethod
    fun stopSpeechRecognition(promise: Promise) {
        hostAudio.stopSpeechRecognition(promise)
    }

    @ReactMethod
    fun cancelSpeechRecognition(promise: Promise) {
        hostAudio.cancelSpeechRecognition(promise)
    }

    @ReactMethod
    fun uploadAudioMultipart(
        endpoint: String,
        authHeader: String?,
        fileUri: String,
        fileName: String,
        mimeType: String,
        model: String?,
        timeoutMs: Double,
        promise: Promise,
    ) {
        hostAudio.uploadAudioMultipart(
            endpoint = endpoint,
            authHeader = authHeader,
            fileUri = fileUri,
            fileName = fileName,
            mimeType = mimeType,
            model = model,
            timeoutMs = if (timeoutMs > 0) timeoutMs.toInt() else 30_000,
            promise = promise,
        )
    }

    @ReactMethod
    fun synthesizeTtsToFile(
        endpoint: String,
        authHeader: String?,
        text: String,
        voiceId: String,
        format: String,
        turnId: String,
        timeoutMs: Double,
        promise: Promise,
    ) {
        hostAudio.synthesizeTtsToFile(
            endpoint = endpoint,
            authHeader = authHeader,
            text = text,
            voiceId = voiceId,
            format = format,
            turnId = turnId,
            timeoutMs = if (timeoutMs > 0) timeoutMs.toInt() else 45_000,
            promise = promise,
        )
    }

    @ReactMethod
    fun streamTtsAndPlay(
        endpoint: String,
        authHeader: String?,
        text: String,
        voiceId: String,
        turnId: String,
        cacheKey: String,
        timeoutMs: Double,
        promise: Promise,
    ) {
        hostAudio.streamTtsAndPlay(
            endpoint = endpoint,
            authHeader = authHeader,
            text = text,
            voiceId = voiceId,
            turnId = turnId,
            cacheKey = cacheKey,
            timeoutMs = if (timeoutMs > 0) timeoutMs.toInt() else 45_000,
            promise = promise,
        )
    }

    @ReactMethod
    fun downloadAndInstallApk(
        apkUrl: String,
        version: String,
        expectedSha256: String?,
        promise: Promise,
    ) {
        apkUpdater.downloadAndInstall(apkUrl, version, expectedSha256, promise)
    }

    @ReactMethod
    fun installDownloadedApk(apkPath: String, promise: Promise) {
        apkUpdater.installLocalApk(apkPath, promise)
    }

    @ReactMethod
    fun cancelApkDownload(promise: Promise) {
        runCatching { apkUpdater.cancelDownload() }
        promise.resolve(true)
    }

    override fun invalidate() {
        HostService.onNetworkChanged = null
        nativeSse.shutdown()
        offlineAsr.shutdown()
        apkUpdater.shutdown()
        hostAudio.release()
        if (activeInstance?.get() === this) activeInstance = null
        if (receiverRegistered.compareAndSet(true, false)) {
            runCatching { ctx.unregisterReceiver(stopRunReceiver) }
        }
        super.invalidate()
    }

    private fun emitJsEvent(name: String, payload: WritableMap?) {
        runCatching {
            ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(name, payload)
        }
    }

    /** 智能预热用：当前是否在充电 + 是否连的是 WiFi */
    @ReactMethod
    fun deviceConditions(promise: Promise) {
        try {
            val battery = ctx.getSystemService(android.os.BatteryManager::class.java)
            val charging = battery?.isCharging == true
            val connectivity = ctx.getSystemService(android.net.ConnectivityManager::class.java)
            var wifi = false
            if (connectivity != null) {
                val network = connectivity.activeNetwork
                if (network != null) {
                    val capabilities = connectivity.getNetworkCapabilities(network)
                    wifi = capabilities?.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI) == true
                }
            }
            promise.resolve(
                Arguments.createMap().apply {
                    putBoolean("charging", charging)
                    putBoolean("wifi", wifi)
                },
            )
        } catch (_: Throwable) {
            // 问不到就让 JS 当成"不满足智能预热条件"
            promise.resolve(null)
        }
    }

    // ---- M3.2 LAN 发现 ----

    @Volatile private var lanDiscovery: LanDiscovery? = null

    /**
     * Android 13+ 的附近 Wi-Fi 权限；Android 16 (targetSdk 36) 起还要求
     * ACCESS_LOCAL_NETWORK，否则 UDP/mDNS 与 C 段探活都会被系统拦掉。
     */
    @ReactMethod
    fun requestLanPermission(promise: Promise) {
        try {
            val required = mutableListOf<String>()
            if (Build.VERSION.SDK_INT >= 33) {
                required.add("android.permission.NEARBY_WIFI_DEVICES")
            }
            if (Build.VERSION.SDK_INT >= 36) {
                required.add("android.permission.ACCESS_LOCAL_NETWORK")
            }
            val missing = required.filter {
                ctx.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED
            }
            if (missing.isEmpty()) {
                promise.resolve(true)
                return
            }
            val activity = ctx.currentActivity
            if (activity == null) {
                promise.resolve(false)
                return
            }
            pendingLanPermission = promise
            activity.requestPermissions(missing.toTypedArray(), LAN_PERM_REQ)
        } catch (_: Throwable) {
            promise.resolve(false)
        }
    }

    /** 扫描 `_dsh-palm._tcp`；超时后返回当前发现的列表（JS 传 10 秒）。 */
    @ReactMethod
    fun discoverLanHosts(timeoutMs: Double, promise: Promise) {
        try {
            lanDiscovery?.stop(null) // 旧实例先释放
        } catch (_: Throwable) {
            // ignore
        }
        val discovery = LanDiscovery(ctx)
        lanDiscovery = discovery
        discovery.start(if (timeoutMs > 0) timeoutMs.toLong() else 4_000L, promise)
    }

    @ReactMethod
    fun stopLanDiscovery(promise: Promise) {
        try {
            lanDiscovery?.stop(promise) ?: promise.resolve(true)
            lanDiscovery = null
        } catch (_: Throwable) {
            promise.resolve(false)
        }
    }

    // ---- M3.3 系统入口 ----

    @ReactMethod
    fun requestPinWidget(promise: Promise) {
        val finished = AtomicBoolean(false)
        fun finish(value: Boolean, reason: String) {
            if (!finished.compareAndSet(false, true)) return
            Log.i(TAG, "[widget] requestPinWidget -> $value ($reason)")
            promise.resolve(value)
        }
        val activity = ctx.currentActivity
        if (activity == null || Build.VERSION.SDK_INT < 26) {
            finish(false, "no activity or SDK < 26")
            return
        }
        activity.runOnUiThread {
            try {
                val manager = activity.getSystemService(AppWidgetManager::class.java)
                if (manager == null || !manager.isRequestPinAppWidgetSupported) {
                    finish(false, "launcher does not support pin")
                    return@runOnUiThread
                }
                val provider = ComponentName(activity, cool.cnb.dshpalm.system.DshWidgetProvider::class.java)
                val extras = android.os.Bundle().apply {
                    putParcelable(
                        AppWidgetManager.EXTRA_APPWIDGET_PREVIEW,
                        cool.cnb.dshpalm.system.DshWidgetProvider.buildPreviewViews(activity),
                    )
                }
                val callbackIntent = android.app.PendingIntent.getBroadcast(
                    activity,
                    4709,
                    android.content.Intent(activity, cool.cnb.dshpalm.system.DshWidgetProvider::class.java).apply {
                        action = cool.cnb.dshpalm.system.DshWidgetProvider.ACTION_WIDGET_PINNED
                    },
                    android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE,
                )
                val success = manager.requestPinAppWidget(provider, extras, callbackIntent)
                finish(success, if (success) "system accepted" else "system rejected")
            } catch (t: Throwable) {
                Log.e(TAG, "[widget] requestPinWidget failed", t)
                finish(false, t.message ?: t.javaClass.simpleName)
            }
        }
    }

    @ReactMethod
    fun requestPinShortcut(promise: Promise) {
        val activity = ctx.currentActivity
        if (activity == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            promise.resolve(false)
            return
        }
        activity.runOnUiThread {
            try {
                val shortcutManager = activity.getSystemService(ShortcutManager::class.java)
                if (shortcutManager == null || !shortcutManager.isRequestPinShortcutSupported) {
                    promise.resolve(false)
                    return@runOnUiThread
                }
                val intent = Intent(activity, cool.cnb.dshpalm.MainActivity::class.java).apply {
                    action = Intent.ACTION_VIEW
                    data = Uri.parse("dshpalm://session?source=shortcut")
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                }
                val pinShortcutInfo = ShortcutInfo.Builder(activity, "dsh_fast_session")
                    .setShortLabel("Crabstack")
                    .setLongLabel("Crabstack - 本地 AI")
                    .setIcon(Icon.createWithResource(activity, cool.cnb.dshpalm.R.mipmap.ic_launcher))
                    .setIntent(intent)
                    .build()

                val callbackIntent = shortcutManager.createShortcutResultIntent(pinShortcutInfo)
                val successCallback = PendingIntent.getBroadcast(
                    activity,
                    4704,
                    callbackIntent,
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
                )
                val success = shortcutManager.requestPinShortcut(pinShortcutInfo, successCallback.intentSender)
                promise.resolve(success)
            } catch (t: Throwable) {
                promise.resolve(false)
            }
        }
    }

    @ReactMethod
    fun openAppSettings(promise: Promise) {
        val activity = ctx.currentActivity
        if (activity == null) {
            promise.resolve(false)
            return
        }
        try {
            val intent = Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.fromParts("package", activity.packageName, null)
                flags = Intent.FLAG_ACTIVITY_NEW_TASK
            }
            activity.startActivity(intent)
            promise.resolve(true)
        } catch (t: Throwable) {
            promise.resolve(false)
        }
    }

    /**
     * 跳转到各品牌 ROM 的「应用权限 / 创建桌面快捷方式」设置页（ColorOS / HyperOS / OriginOS / MagicOS 等），
     * 匹配不到时保底打开当前应用详情页，并弹出 Toast 引导开启「桌面快捷方式」权限。
     */
    @ReactMethod
    fun openShortcutPermissionSettings(promise: Promise) {
        val activity = ctx.currentActivity
        if (activity == null) {
            promise.resolve(false)
            return
        }
        val pkg = activity.packageName
        activity.runOnUiThread {
            val candidates = listOf(
                // OPPO / OnePlus / Realme (ColorOS / OxygenOS)
                Intent().apply {
                    component = ComponentName(
                        "com.oplus.safecenter",
                        "com.oplus.safecenter.permission.singlepage.PermissionSinglePageActivity",
                    )
                    putExtra("packageName", pkg)
                    putExtra("pkg_name", pkg)
                },
                Intent().apply {
                    component = ComponentName(
                        "com.coloros.safecenter",
                        "com.coloros.safecenter.permission.singlepage.PermissionSinglePageActivity",
                    )
                    putExtra("packageName", pkg)
                    putExtra("pkg_name", pkg)
                },
                Intent().apply {
                    component = ComponentName(
                        "com.oplus.safecenter",
                        "com.oplus.safecenter.permission.PermissionManagerActivity",
                    )
                    putExtra("packageName", pkg)
                },
                Intent().apply {
                    component = ComponentName(
                        "com.coloros.safecenter",
                        "com.coloros.safecenter.permission.PermissionManagerActivity",
                    )
                    putExtra("packageName", pkg)
                },
                // Xiaomi / Redmi (MIUI / HyperOS)
                Intent("miui.intent.action.APP_PERM_EDITOR").apply {
                    component = ComponentName(
                        "com.miui.securitycenter",
                        "com.miui.permcenter.permissions.PermissionsEditorActivity",
                    )
                    putExtra("extra_pkgname", pkg)
                },
                Intent("miui.intent.action.APP_PERM_EDITOR").apply {
                    putExtra("extra_pkgname", pkg)
                },
                // Vivo / iQOO (OriginOS / FuntouchOS)
                Intent().apply {
                    component = ComponentName(
                        "com.vivo.permissionmanager",
                        "com.vivo.permissionmanager.activity.SoftPermissionDetailActivity",
                    )
                    putExtra("packagename", pkg)
                },
                // Honor / Huawei (MagicOS / HarmonyOS)
                Intent().apply {
                    component = ComponentName(
                        "com.hihonor.systemmanager",
                        "com.hihonor.permissionmanager.ui.MainActivity",
                    )
                    putExtra("packageName", pkg)
                },
                Intent().apply {
                    component = ComponentName(
                        "com.huawei.systemmanager",
                        "com.huawei.permissionmanager.ui.MainActivity",
                    )
                    putExtra("packageName", pkg)
                },
                // 标准 Android 应用详情页兜底（点进去 → 权限管理 → 桌面快捷方式）
                Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", pkg, null)
                },
            )
            var opened = false
            for (intent in candidates) {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                val ok = runCatching {
                    activity.startActivity(intent)
                    true
                }.getOrDefault(false)
                if (ok) {
                    opened = true
                    break
                }
            }
            if (opened) {
                runCatching {
                    Toast.makeText(
                        activity,
                        "请在权限管理中开启「桌面快捷方式」权限后返回重试",
                        Toast.LENGTH_LONG,
                    ).show()
                }
            }
            promise.resolve(opened)
        }
    }

    @ReactMethod
    fun requestAddTile(promise: Promise) {
        val activity = ctx.currentActivity
        if (activity == null || Build.VERSION.SDK_INT < 33) {
            promise.resolve(false)
            return
        }
        activity.runOnUiThread {
            try {
                val manager = activity.getSystemService(StatusBarManager::class.java)
                if (manager == null) {
                    promise.resolve(false)
                    return@runOnUiThread
                }
                val component = ComponentName(activity, cool.cnb.dshpalm.system.DshTileService::class.java)
                val icon = Icon.createWithResource(activity, cool.cnb.dshpalm.R.drawable.ic_dsh_tile)
                manager.requestAddTileService(component, "Crabstack", icon, activity.mainExecutor) { result ->
                    promise.resolve(
                        result == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED
                            || result == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED,
                    )
                }
            } catch (t: Throwable) {
                promise.resolve(false)
            }
        }
    }

    @ReactMethod
    fun getSystemEntryStatus(promise: Promise) {
        try {
            val manager = AppWidgetManager.getInstance(ctx)
            val widgetCount =
                manager.getAppWidgetIds(ComponentName(ctx, cool.cnb.dshpalm.system.DshWidgetProvider::class.java)).size
            val overlay = canDrawOverlays(ctx)
            promise.resolve(
                Arguments.createMap().apply {
                    putInt("widgetCount", widgetCount)
                    putBoolean("overlayAllowed", overlay)
                    putBoolean("floatingPetActive", cool.cnb.dshpalm.system.FloatPetService.isShowing)
                },
            )
        } catch (_: Throwable) {
            promise.resolve(null)
        }
    }

    @ReactMethod
    fun isOverlayPermissionGranted(promise: Promise) {
        promise.resolve(canDrawOverlays(ctx))
    }

    /**
     * 部分 ROM（ColorOS）Settings.canDrawOverlays 仍返回 false，
     * 但 AppOps 已经 allow；以 AppOps 兜底，避免用户开了权限还被拦。
     */
    private fun canDrawOverlays(context: android.content.Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true
        if (android.provider.Settings.canDrawOverlays(context)) return true
        return try {
            val ops = context.getSystemService(Context.APP_OPS_SERVICE) as? AppOpsManager ?: return false
            val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ops.unsafeCheckOpNoThrow(
                    AppOpsManager.OPSTR_SYSTEM_ALERT_WINDOW,
                    Process.myUid(),
                    context.packageName,
                )
            } else {
                @Suppress("DEPRECATION")
                ops.checkOpNoThrow(
                    AppOpsManager.OPSTR_SYSTEM_ALERT_WINDOW,
                    Process.myUid(),
                    context.packageName,
                )
            }
            mode == AppOpsManager.MODE_ALLOWED
        } catch (_: Throwable) {
            false
        }
    }

    @ReactMethod
    fun requestOverlayPermission(promise: Promise) {
        val activity = ctx.currentActivity
        if (activity == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            promise.resolve(false)
            return
        }
        try {
            val intent = Intent(
                android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:${activity.packageName}")
            ).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK
            }
            activity.startActivity(intent)
            promise.resolve(true)
        } catch (t: Throwable) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun setFloatingPetEnabled(enabled: Boolean, role: String?, state: String?, promise: Promise) {
        val activity = ctx.currentActivity
        if (activity == null) {
            promise.resolve(false)
            return
        }
        if (enabled && !canDrawOverlays(ctx)) {
            promise.resolve(false)
            return
        }
        activity.runOnUiThread {
            try {
                if (enabled) {
                    cool.cnb.dshpalm.system.FloatPetService.start(activity, role ?: "xiaoji", state ?: "sleeping")
                    promise.resolve(true)
                } else {
                    cool.cnb.dshpalm.system.FloatPetService.stop(activity)
                    promise.resolve(true)
                }
            } catch (t: Throwable) {
                promise.resolve(false)
            }
        }
    }

    @ReactMethod
    fun setFloatingPetVisible(visible: Boolean, promise: Promise) {
        try {
            cool.cnb.dshpalm.system.FloatPetService.setVisible(ctx, visible)
            promise.resolve(true)
        } catch (_: Throwable) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun getFloatingPetStatus(promise: Promise) {
        val allowed = canDrawOverlays(ctx)
        promise.resolve(
            Arguments.createMap().apply {
                putBoolean("isShowing", cool.cnb.dshpalm.system.FloatPetService.isShowing)
                putBoolean("allowed", allowed)
                putString("role", cool.cnb.dshpalm.system.FloatPetService.currentRole)
                putString("state", cool.cnb.dshpalm.system.FloatPetService.currentState)
            }
        )
    }

    /**
     * 请求通知权限（Android 13+）。
     * 结果是异步的：这次返回当前状态，用户点完「允许」后下次调用才变 true。
     */
    @ReactMethod
    fun requestNotificationPermission(promise: Promise) {
        try {
            val activity = ctx.currentActivity
            if (activity == null) {
                promise.resolve(false)
                return
            }
            val manager = ctx.getSystemService(NotificationManager::class.java)
            if (manager.areNotificationsEnabled()) {
                promise.resolve(true)
                return
            }
            if (Build.VERSION.SDK_INT >= 33) {
                activity.requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 4711)
            }
            promise.resolve(false)
        } catch (t: Throwable) {
            promise.reject("perm_failed", t)
        }
    }

    /** 发一条本地通知（任务完成 / 待审批 / 提问）。tag 相同会覆盖同一条。 */
    @ReactMethod
    fun notifyEvent(title: String, body: String, tag: String?, promise: Promise) {
        notifyEventInternal(title, body, tag, null, promise)
    }

    /**
     * 带目标路由的通知（M3.3）：点通知直接回到具体会话/审批卡。
     * 保留 notifyEvent 旧签名，老 JS 仍可工作。
     */
    @ReactMethod
    fun notifyEventEx(title: String, body: String, tag: String?, route: ReadableMap?, promise: Promise) {
        notifyEventInternal(title, body, tag, route, promise)
    }

    private fun notifyEventInternal(
        title: String,
        body: String,
        tag: String?,
        route: ReadableMap?,
        promise: Promise,
    ) {
        try {
            // 原生层强校验：如果当前 Activity 正在前台且拥有焦点，绝不弹系统通知（防止刚切回前台瞬间误弹）
            val activity = ctx.currentActivity
            if (activity != null && activity.hasWindowFocus()) {
                promise.resolve(false)
                return
            }
            val manager = ctx.getSystemService(NotificationManager::class.java)
            if (!manager.areNotificationsEnabled()) {
                promise.resolve(false)
                return
            }
            ensureEventChannel(manager)
            val tagSessionId = extractSessionIdFromTag(tag)
            val sessionId = readString(route, "sessionId") ?: tagSessionId
            val approvalId = readString(route, "approvalId") ?: extractApprovalIdFromTag(tag)
            val engine = readString(route, "engine")
            val notifyId = (tag ?: title).hashCode()
            val uri = Uri.parse("dshpalm://session").buildUpon().apply {
                if (!sessionId.isNullOrBlank()) appendQueryParameter("id", sessionId)
                if (!engine.isNullOrBlank()) appendQueryParameter("engine", engine)
                if (!approvalId.isNullOrBlank()) appendQueryParameter("approval", approvalId)
                appendQueryParameter("source", "notification")
            }.build()
            val intent = Intent(ctx, cool.cnb.dshpalm.MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                action = Intent.ACTION_VIEW
                data = uri
                if (!sessionId.isNullOrBlank()) putExtra(EXTRA_NOTIFY_SESSION_ID, sessionId)
                if (!approvalId.isNullOrBlank()) putExtra(EXTRA_NOTIFY_APPROVAL_ID, approvalId)
                if (!engine.isNullOrBlank()) putExtra(EXTRA_NOTIFY_ENGINE, engine)
            }
            val pending = PendingIntent.getActivity(
                ctx,
                notifyId,
                intent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Notification.Builder(ctx, EVENT_CHANNEL)
            } else {
                @Suppress("DEPRECATION")
                Notification.Builder(ctx)
            }
            val notification = builder
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(Notification.BigTextStyle().bigText(body))
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setAutoCancel(true)
                .setContentIntent(pending)
                .build()
            manager.notify(notifyId, notification)
            promise.resolve(true)
        } catch (t: Throwable) {
            promise.reject("notify_failed", t)
        }
    }

    /** 读取点击通知带过来的目标会话 ID（读一次即清除） */
    @ReactMethod
    fun getInitialNotificationSession(promise: Promise) {
        try {
            val intent = ctx.currentActivity?.intent
            val sessionId = intent?.getStringExtra(EXTRA_NOTIFY_SESSION_ID)
            if (!sessionId.isNullOrBlank()) {
                intent.removeExtra(EXTRA_NOTIFY_SESSION_ID)
                promise.resolve(sessionId)
            } else {
                promise.resolve(null)
            }
        } catch (t: Throwable) {
            promise.resolve(null)
        }
    }

    private fun extractSessionIdFromTag(tag: String?): String? {
        if (tag.isNullOrBlank()) return null
        // 支持 "run:<sessionId>" 或 "approval:<sessionId>:<approvalId>"
        val parts = tag.split(":")
        return if (parts.size >= 2 && parts[1].startsWith("session-")) parts[1] else null
    }

    private fun extractApprovalIdFromTag(tag: String?): String? {
        if (tag.isNullOrBlank()) return null
        val parts = tag.split(":")
        return if (parts.size >= 3 && parts[1].startsWith("session-")) parts[2] else null
    }

    private fun ensureEventChannel(manager: NotificationManager) {
        if (Build.VERSION.SDK_INT < 26) return
        if (manager.getNotificationChannel(EVENT_CHANNEL) != null) return
        manager.createNotificationChannel(
            NotificationChannel(EVENT_CHANNEL, "锦囊提醒", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "任务完成、需要确认、有问题要回答"
                setShowBadge(true)
            },
        )
    }

    /** 后台保活：系统是否已经把本应用排除在省电限制之外 */
    @ReactMethod
    fun isBatteryWhitelisted(promise: Promise) {
        try {
            val pm = ctx.getSystemService(android.os.PowerManager::class.java)
            promise.resolve(pm?.isIgnoringBatteryOptimizations(ctx.packageName) == true)
        } catch (t: Throwable) {
            promise.resolve(false)
        }
    }

    /** 打开系统的电池优化设置（先尝试直接申请，再退到应用详情） */
    @ReactMethod
    fun openBatterySettings(promise: Promise) {
        try {
            val direct = Intent(
                android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                android.net.Uri.parse("package:${ctx.packageName}"),
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ctx.startActivity(direct)
            promise.resolve(true)
        } catch (t: Throwable) {
            runCatching {
                val fallback = Intent(
                    android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    android.net.Uri.parse("package:${ctx.packageName}"),
                ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                ctx.startActivity(fallback)
            }
            promise.resolve(false)
        }
    }

    /** 后台保活健康体检：通知权限、电池优化白名单、品牌机型与是否命中厂商后台放行页 */
    @ReactMethod
    fun getBackgroundHealth(promise: Promise) {
        try {
            promise.resolve(OemKeepaliveHelper.getBackgroundHealth(ctx))
        } catch (t: Throwable) {
            promise.resolve(null)
        }
    }

    /** 打开本应用的系统通知设置页（解决拒绝过通知权限导致前台保活通知不可见被 ROM 降权） */
    @ReactMethod
    fun openNotificationSettings(promise: Promise) {
        try {
            promise.resolve(OemKeepaliveHelper.openNotificationSettings(ctx))
        } catch (_: Throwable) {
            promise.resolve(false)
        }
    }

    /** 直达本机厂商（OPPO/一加/小米/vivo/华为/荣耀/三星）后台防冻结/自启动设置页 */
    @ReactMethod
    fun openOemBackgroundSettings(promise: Promise) {
        try {
            promise.resolve(OemKeepaliveHelper.openOemBackgroundSettings(ctx))
        } catch (_: Throwable) {
            promise.resolve(false)
        }
    }

    /** 标记"下次启动用安全模式"（设置页的按钮用） */
    @ReactMethod
    fun setSafeModeNext(enabled: Boolean, promise: Promise) {
        prefs().edit().putBoolean("safeModeNext", enabled).apply()
        promise.resolve(true)
    }

    /** 读取系统底部导航栏/手势条高度（dp），适配 edge-to-edge 弹窗底部安全区 */
    @ReactMethod
    fun getBottomInsetDp(promise: Promise) {
        try {
            val density = ctx.resources.displayMetrics.density.coerceAtLeast(1f)
            val activity = reactApplicationContext.currentActivity
            if (activity != null && android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.M) {
                val rootInsets = activity.window?.decorView?.rootWindowInsets
                if (rootInsets != null) {
                    val bottomPx = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R) {
                        rootInsets.getInsets(
                            android.view.WindowInsets.Type.navigationBars() or
                                android.view.WindowInsets.Type.displayCutout(),
                        ).bottom
                    } else {
                        @Suppress("DEPRECATION")
                        rootInsets.systemWindowInsetBottom
                    }
                    promise.resolve((bottomPx / density).toDouble())
                    return
                }
            }
            val resId = ctx.resources.getIdentifier("navigation_bar_height", "dimen", "android")
            val px = if (resId > 0) ctx.resources.getDimensionPixelSize(resId) else 0
            promise.resolve((px / density).toDouble())
        } catch (_: Throwable) {
            promise.resolve(0.0)
        }
    }

    /**
     * 收件一批附件：每项 `{uri?, path?, name?, mime?}`。
     * 只返回 `FileRef[]`（路径引用），文件已经落在 workspace/uploads。
     * 单个失败不拖垮整批；一个都没成功时 reject 中文原因。
     */
    @ReactMethod
    fun intakeFiles(sources: ReadableArray, promise: Promise) {
        val list = mutableListOf<IntakeSource>()
        for (i in 0 until sources.size()) {
            val map = runCatching { sources.getMap(i) }.getOrNull() ?: continue
            list.add(
                IntakeSource(
                    uri = readString(map, "uri"),
                    path = readString(map, "path"),
                    name = readString(map, "name"),
                    mime = readString(map, "mime"),
                ),
            )
        }
        if (list.isEmpty()) {
            promise.resolve(Arguments.createArray())
            return
        }
        Thread({
            try {
                val (files, errors) = intakeSources(list)
                settleIntake(promise, files, errors)
            } catch (t: Throwable) {
                promise.reject("intake_failed", t.message ?: "读取附件失败", t)
            }
        }, "dsh-intake-files").start()
    }

    /**
     * 取走系统分享进来的内容：`{text?, files: FileRef[]}`；
     * 没有待处理的分享时返回 null。支持 ACTION_SEND 与 ACTION_SEND_MULTIPLE。
     */
    @ReactMethod
    fun intakeShare(promise: Promise) {
        val intent = ShareInbox.take()
        if (intent == null) {
            promise.resolve(null)
            return
        }
        // 先把轻量信息取出来，再把 Intent 标记成已消费：
        // Activity 因配置变化重建时，同一个 share Intent 不会再被收一次。
        val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
        val uris = collectStreamUris(intent)
        intent.action = null
        intent.removeExtra(Intent.EXTRA_STREAM)
        intent.removeExtra(Intent.EXTRA_TEXT)
        Thread({
            try {
                val sources = uris.map { IntakeSource(uri = it.toString()) }
                val (files, errors) = intakeSources(sources)
                val hasText = !text.isNullOrBlank()
                if (files.size() == 0 && !hasText) {
                    if (errors.isNotEmpty()) promise.reject("intake_failed", errors.first())
                    else promise.resolve(null)
                } else {
                    if (errors.isNotEmpty()) Log.w(TAG, "部分分享附件失败：" + errors.joinToString("；"))
                    val map = Arguments.createMap()
                    if (hasText && text != null) map.putString("text", text)
                    map.putArray("files", files)
                    if (errors.isNotEmpty()) {
                        map.putArray("errors", Arguments.createArray().apply { errors.forEach { pushString(it) } })
                    }
                    promise.resolve(map)
                }
            } catch (t: Throwable) {
                promise.reject("intake_failed", t.message ?: "读取分享内容失败", t)
            }
        }, "dsh-intake-share").start()
    }

    /** 丢掉还没消费的分享 Intent（例如用户清空了待发附件） */
    @ReactMethod
    fun clearShare(promise: Promise) {
        ShareInbox.clear()
        promise.resolve(true)
    }

    /**
     * 打开系统文件选择器（ACTION_OPEN_DOCUMENT，多选）。
     * 选中的文件直接由原生收件进 uploads，返回 `FileRef[]`。
     */
    @ReactMethod
    fun pickAttachments(mimeType: String?, promise: Promise) {
        val activity = ctx.currentActivity
        if (activity == null) {
            promise.reject("no_activity", "当前界面不可用")
            return
        }
        pendingPickPromise?.resolve(Arguments.createArray())
        pendingPickPromise = promise
        try {
            val targetMime = mimeType?.takeIf { it.isNotBlank() } ?: "*/*"
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = targetMime
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
            activity.startActivityForResult(intent, PICK_FILE_REQ)
        } catch (t: Throwable) {
            try {
                val targetMime = mimeType?.takeIf { it.isNotBlank() } ?: "*/*"
                val fallback = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = targetMime
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
                activity.startActivityForResult(Intent.createChooser(fallback, "选择附件"), PICK_FILE_REQ)
            } catch (e: Throwable) {
                pendingPickPromise = null
                promise.reject("pick_failed", e.message ?: "无法打开文件选择器", e)
            }
        }
    }

    /* --------------------------- 收件内部实现 --------------------------- */

    private data class IntakeSource(
        val uri: String? = null,
        val path: String? = null,
        val name: String? = null,
        val mime: String? = null,
    )

    /**
     * content:// 走 ContentResolver，file:// 或无 scheme 的路径直接读文件。
     * 每个文件独立结算，返回（成功数组, 失败原因列表）。
     */
    private fun intakeSources(sources: List<IntakeSource>): Pair<WritableArray, List<String>> {
        val files = Arguments.createArray()
        val errors = mutableListOf<String>()
        for (source in sources) {
            val uri = source.uri
            val path = source.path
            val result = try {
                if (!uri.isNullOrBlank()) {
                    val parsed = Uri.parse(uri)
                    val scheme = parsed.scheme
                    if (scheme == null || scheme == "file") {
                        Intake.intakePath(ctx, java.io.File(parsed.path ?: uri), source.name, source.mime)
                    } else {
                        Intake.intake(ctx, parsed, source.name, source.mime)
                    }
                } else if (!path.isNullOrBlank()) {
                    Intake.intakePath(ctx, java.io.File(path), source.name, source.mime)
                } else {
                    IntakeResult.fail("附件来源为空")
                }
            } catch (t: SecurityException) {
                IntakeResult.fail("没有读取这个文件的权限；请重新分享或重新选择")
            } catch (t: Throwable) {
                IntakeResult.fail("读取附件失败：${t.message ?: "未知错误"}")
            }
            val ref = result.ref
            if (ref != null) files.pushMap(fileRefMap(ref)) else errors.add(result.error ?: "读取附件失败")
        }
        return files to errors
    }

    /** 全失败才 reject；部分成功时把失败写日志，不打断用户 */
    private fun settleIntake(promise: Promise, files: WritableArray, errors: List<String>) {
        if (files.size() == 0 && errors.isNotEmpty()) {
            promise.reject("intake_failed", errors.first())
            return
        }
        if (errors.isNotEmpty()) Log.w(TAG, "部分附件失败：" + errors.joinToString("；"))
        promise.resolve(files)
    }

    private fun fileRefMap(ref: FileRef): WritableMap = Arguments.createMap().apply {
        putString("path", ref.path)
        putString("relPath", ref.relPath)
        putString("name", ref.name)
        putString("displayName", ref.displayName)
        putString("mime", ref.mime)
        putDouble("bytes", ref.bytes.toDouble())
        putString("hash", ref.hash)
    }

    private fun readString(map: ReadableMap?, key: String): String? {
        if (map == null || !map.hasKey(key) || map.isNull(key)) return null
        return runCatching { map.getString(key) }.getOrNull()
    }

    /** 分享 Intent 的单/多附件都在这里：clipData 优先，其次 EXTRA_STREAM */
    private fun collectStreamUris(intent: Intent): List<Uri> {
        val uris = mutableListOf<Uri>()
        val clip = intent.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i)?.uri?.let { uris.add(it) }
            }
        }
        if (uris.isEmpty()) {
            when (val extra = intent.extras?.get(Intent.EXTRA_STREAM)) {
                is Uri -> uris.add(extra)
                is ArrayList<*> -> extra.forEach { item -> (item as? Uri)?.let { uris.add(it) } }
                is Array<*> -> extra.forEach { item -> (item as? Uri)?.let { uris.add(it) } }
            }
        }
        intent.data?.let { if (uris.isEmpty()) uris.add(it) }
        return uris
    }

    /** 读取本地 UI 缓存（首屏秒开会话列表） */
    @ReactMethod
    fun readUiCache(promise: Promise) {
        try {
            val file = java.io.File(ctx.filesDir, UI_CACHE_FILE)
            if (!file.exists()) {
                promise.resolve(null)
                return
            }
            promise.resolve(file.readText(Charsets.UTF_8))
        } catch (_: Throwable) {
            promise.resolve(null)
        }
    }

    /** 写入本地 UI 缓存 */
    @ReactMethod
    fun writeUiCache(json: String, promise: Promise) {
        try {
            val file = java.io.File(ctx.filesDir, UI_CACHE_FILE)
            file.writeText(json, Charsets.UTF_8)
            promise.resolve(true)
        } catch (_: Throwable) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun logs(promise: Promise) {
        promise.resolve(Arguments.createArray().apply { HostRuntime.logs().forEach { pushString(it) } })
    }

    @ReactMethod
    fun appendLog(line: String) {
        if (line.isNotBlank()) HostRuntime.note(line)
    }

    /**
     * 分享一个工作区文件（P0 1.5 补齐）。
     *
     * `contentUri` 由 expo-file-system 的 `File.contentUri` 生成
     * （authority `${applicationId}.FileSystemFileProvider`，覆盖 filesDir/workspace），
     * 这里只负责发 ACTION_SEND；必须带 ClipData + FLAG_GRANT_READ_URI_PERMISSION，
     * 否则接收方拿不到读权限。
     */
    @ReactMethod
    fun shareFile(contentUri: String?, mime: String?, title: String?, promise: Promise) {
        try {
            val raw = contentUri?.trim().orEmpty()
            if (raw.isEmpty()) {
                promise.reject("share_failed", "文件路径为空")
                return
            }
            val uri = Uri.parse(raw)
            val type = mime?.takeIf { it.isNotBlank() } ?: "application/octet-stream"
            val label = title?.takeIf { it.isNotBlank() } ?: "文件"
            val send = Intent(Intent.ACTION_SEND).apply {
                this.type = type
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_TITLE, label)
                clipData = ClipData.newUri(ctx.contentResolver, label, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(send, "分享「$label」").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val activity = ctx.currentActivity
            if (activity != null) activity.startActivity(chooser) else ctx.startActivity(chooser)
            promise.resolve(true)
        } catch (t: Throwable) {
            promise.reject("share_failed", t.message ?: "分享失败", t)
        }
    }

    /**
     * 根据 ReactTag 获取底层的 Android View。
     * 兼容 Fabric (New Architecture)、Paper 以及 Modal 对话框中的视图。
     */
    private fun resolveViewByTag(tag: Int): View? {
        val activity = ctx.currentActivity
        // 1. Fabric UIManager
        try {
            val fabric = UIManagerHelper.getUIManager(ctx, com.facebook.react.uimanager.common.UIManagerType.FABRIC)
            val v = fabric?.resolveView(tag)
            if (v != null) return v
        } catch (_: Throwable) {}

        // 2. Default UIManager
        try {
            val defaultUi = UIManagerHelper.getUIManager(ctx, com.facebook.react.uimanager.common.UIManagerType.DEFAULT)
            val v = defaultUi?.resolveView(tag)
            if (v != null) return v
        } catch (_: Throwable) {}

        // 3. Activity 窗口根视图递归匹配
        if (activity != null) {
            val decor = activity.window?.decorView
            if (decor != null) {
                val direct = decor.findViewById<View>(tag)
                if (direct != null) return direct
                val recursive = findViewByTagRecursive(decor, tag)
                if (recursive != null) return recursive
            }
        }
        return null
    }

    private fun findViewByTagRecursive(root: View, tag: Int): View? {
        if (root.id == tag) return root
        if (root is android.view.ViewGroup) {
            for (i in 0 until root.childCount) {
                val child = root.getChildAt(i)
                val found = findViewByTagRecursive(child, tag)
                if (found != null) return found
            }
        }
        return null
    }

    private fun computeFullBounds(view: View, isRoot: Boolean = true): Pair<Int, Int> {
        var maxRight = if (view.width > 0) view.width else view.measuredWidth
        var maxBottom = if (view.height > 0) view.height else view.measuredHeight
        if (view is android.widget.TextView) {
            val layoutH = view.layout?.height ?: 0
            if (layoutH > 0) {
                val textBottom = view.compoundPaddingTop + layoutH + view.compoundPaddingBottom
                if (textBottom > maxBottom) maxBottom = textBottom
            }
        }
        val capHorizontalByOwnWidth = !isRoot && view is android.widget.HorizontalScrollView
        if (view is ViewGroup) {
            for (i in 0 until view.childCount) {
                val child = view.getChildAt(i)
                if (child.visibility != View.GONE) {
                    val (childW, childH) = computeFullBounds(child, isRoot = false)
                    if (!capHorizontalByOwnWidth) {
                        val r = child.left + maxOf(child.width, childW)
                        if (r > maxRight) maxRight = r
                    }
                    val b = child.top + maxOf(child.height, childH)
                    if (b > maxBottom) maxBottom = b
                }
            }
        }
        return Pair(maxRight, maxBottom)
    }

    /**
     * 将目标视图以其完整度量宽高绘制成高清位图（不受父级滚动视口截断）。
     */
    private fun renderViewToBitmap(view: View): Bitmap {
        var (w, h) = computeFullBounds(view)
        if (w <= 0 || h <= 0) {
            view.measure(
                View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
                View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
            )
            w = if (view.measuredWidth > 0) view.measuredWidth else 1080
            h = if (view.measuredHeight > 0) view.measuredHeight else 1920
            view.layout(0, 0, w, h)
            val full = computeFullBounds(view)
            w = maxOf(w, full.first)
            h = maxOf(h, full.second)
        }
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)
        view.draw(canvas)
        return bitmap
    }

    /**
     * 将位图保存到系统相册 Pictures/DSH 中，无需额外外部存储写入权限（Android 10+）。
     */
    private fun saveBitmapToPictures(activity: Activity, bitmap: Bitmap, title: String?): String {
        val filename = "DSH_${title?.takeIf { it.isNotBlank() } ?: "Capture"}_${System.currentTimeMillis()}.png"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val contentValues = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, filename)
                put(MediaStore.Images.Media.MIME_TYPE, "image/png")
                put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/DSH")
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
            val resolver = activity.contentResolver
            val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, contentValues)
                ?: throw IllegalStateException("无法创建媒体库记录")
            resolver.openOutputStream(uri).use { out ->
                if (out != null) {
                    bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
                    out.flush()
                }
            }
            contentValues.clear()
            contentValues.put(MediaStore.Images.Media.IS_PENDING, 0)
            resolver.update(uri, contentValues, null, null)
            return uri.toString()
        } else {
            val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "DSH").apply { mkdirs() }
            val file = File(dir, filename)
            FileOutputStream(file).use { out ->
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
                out.flush()
            }
            MediaScannerConnection.scanFile(activity, arrayOf(file.absolutePath), arrayOf("image/png"), null)
            return file.absolutePath
        }
    }

    /**
     * 将任意 React Native 原生 View 截取为 PNG 高清图片并保存到系统相册。
     */
    @ReactMethod
    fun captureAndSaveView(reactTag: Double, title: String?, promise: Promise) {
        val activity = ctx.currentActivity
        if (activity == null) {
            promise.reject("save_failed", "当前窗口不可用")
            return
        }
        activity.runOnUiThread {
            try {
                val tag = reactTag.toInt()
                val view = resolveViewByTag(tag)
                if (view == null) {
                    promise.reject("save_failed", "找不到视图节点")
                    return@runOnUiThread
                }
                val bitmap = renderViewToBitmap(view)
                val path = saveBitmapToPictures(activity, bitmap, title)
                Toast.makeText(activity, "已保存到系统相册", Toast.LENGTH_SHORT).show()
                promise.resolve(path)
            } catch (t: Throwable) {
                promise.reject("save_failed", t.message ?: "保存图片失败", t)
            }
        }
    }

    /**
     * 将任意 React Native 原生 View 截取为 PNG 高清长图并唤起系统分享。
     */
    @ReactMethod
    fun captureAndShareView(reactTag: Double, title: String?, promise: Promise) {
        val activity = ctx.currentActivity
        if (activity == null) {
            promise.reject("capture_failed", "当前窗口不可用")
            return
        }
        activity.runOnUiThread {
            try {
                val tag = reactTag.toInt()
                val view = resolveViewByTag(tag)
                if (view == null) {
                    promise.reject("capture_failed", "找不到视图节点")
                    return@runOnUiThread
                }
                val bitmap = renderViewToBitmap(view)

                val exportDir = File(activity.cacheDir, "shared_images").apply { mkdirs() }
                val imageFile = File(exportDir, "dsh_share_${System.currentTimeMillis()}.png")
                FileOutputStream(imageFile).use { out ->
                    bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
                    out.flush()
                }

                val contentUri = FileProvider.getUriForFile(
                    activity,
                    "${activity.packageName}.FileSystemFileProvider",
                    imageFile
                )
                val label = title?.takeIf { it.isNotBlank() } ?: "分享内容"
                val send = Intent(Intent.ACTION_SEND).apply {
                    type = "image/png"
                    putExtra(Intent.EXTRA_STREAM, contentUri)
                    putExtra(Intent.EXTRA_TITLE, label)
                    clipData = ClipData.newUri(activity.contentResolver, label, contentUri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                val chooser = Intent.createChooser(send, "分享「$label」").apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                activity.startActivity(chooser)
                promise.resolve(true)
            } catch (t: Throwable) {
                promise.reject("capture_failed", t.message ?: "生成分享图片失败", t)
            }
        }
    }

    /**
     * 将账号凭据原子同步写入 <filesDir>/home/.dsh/.credentials.yaml 并强制赋予 0600 权限，
     * 解决轻引擎与完整模式凭据不同步的问题（proot 内 dsh 强校验 assertOwnerOnly）。
     */
    @ReactMethod
    fun syncDshAccountGrant(token: String?, deviceId: String?, promise: Promise) {
        Thread({
            try {
                val dshDir = File(ctx.filesDir, "home/.dsh")
                if (!dshDir.exists()) {
                    dshDir.mkdirs()
                }
                try {
                    android.system.Os.chmod(dshDir.absolutePath, 448 /* 0700 */)
                } catch (_: Throwable) {}

                val credFile = File(dshDir, ".credentials.yaml")
                var content = if (credFile.exists()) {
                    credFile.readText(Charsets.UTF_8)
                } else {
                    "version: 1\nrecords: {}\n"
                }

                if (token.isNullOrBlank()) {
                    // 退出登录：只移除账号 token 记录，设备记录保留
                    content = removeYamlRecord(content, ACCOUNT_GRANT_KEY)
                } else {
                    // dsh 的凭据结构是 records.<key>.kind=grant + payload；
                    // 写成 service/account/type 不会被完整引擎识别。
                    content = upsertYamlRecord(
                        content,
                        ACCOUNT_GRANT_KEY,
                        listOf(
                            "  $ACCOUNT_GRANT_KEY:",
                            "    kind: grant",
                            "    payload:",
                            "      version: 1",
                            "      token: ${yamlQuote(token.trim())}",
                            "      issuer: https://platform.deepseek.com",
                        ),
                    )
                    val dev = deviceId?.trim().orEmpty()
                    if (dev.isNotEmpty()) {
                        content = upsertYamlRecord(
                            content,
                            ACCOUNT_DEVICE_KEY,
                            listOf(
                                "  $ACCOUNT_DEVICE_KEY:",
                                "    kind: grant",
                                "    payload:",
                                "      id: ${yamlQuote(dev)}",
                            ),
                        )
                    }
                }

                val tmpFile = File(dshDir, ".credentials.yaml.tmp")
                tmpFile.writeText(content, Charsets.UTF_8)
                try {
                    android.system.Os.chmod(tmpFile.absolutePath, 384 /* 0600 */)
                } catch (_: Throwable) {}

                if (!tmpFile.renameTo(credFile)) {
                    credFile.delete()
                    tmpFile.renameTo(credFile)
                }
                try {
                    android.system.Os.chmod(credFile.absolutePath, 384 /* 0600 */)
                } catch (_: Throwable) {}

                promise.resolve(true)
            } catch (t: Throwable) {
                promise.reject("sync_credentials_failed", t.message ?: "同步凭据失败", t)
            }
        }, "dsh-sync-cred").start()
    }

    /** YAML 双引号转义：token 里可能有 \ 或 "，不能让整份凭据解析失败 */
    private fun yamlQuote(value: String): String =
        "\"" + value
            .replace("\\", "\\\\")
            .replace("\"", "\\\"")
            .replace("\r", "")
            .replace("\n", "\\n") + "\""

    /**
     * 删除 records 下某个 key 的整段（含所有缩进子行），返回起始行；找不到返回 -1。
     * 不引 YAML 库：dsh 的凭据文件结构固定，按缩进删段落最稳。
     */
    private fun removeYamlRecordLines(lines: MutableList<String>, key: String): Int {
        val keyPattern = Regex("^\\s*" + Regex.escape(key) + "\\s*:\\s*(\\{\\}\\s*)?$")
        val start = lines.indexOfFirst { keyPattern.matches(it) }
        if (start < 0) return -1
        val indent = lines[start].takeWhile { it == ' ' }.length
        var end = start + 1
        while (end < lines.size) {
            val line = lines[end]
            if (line.isBlank()) {
                end++
                continue
            }
            if (line.takeWhile { it == ' ' }.length <= indent) break
            end++
        }
        lines.subList(start, end).clear()
        return start
    }

    private fun removeYamlRecord(content: String, key: String): String {
        val lines = content.replace("\r\n", "\n").replace('\r', '\n').split('\n').toMutableList()
        removeYamlRecordLines(lines, key)
        return lines.joinToString("\n").trimEnd() + "\n"
    }

    /**
     * 写入/替换 records 下的一个记录段。已有记录原位替换，没有则插到 records: 之后。
     */
    private fun upsertYamlRecord(content: String, key: String, block: List<String>): String {
        val lines = content.replace("\r\n", "\n").replace('\r', '\n').split('\n').toMutableList()
        val start = removeYamlRecordLines(lines, key)
        if (start >= 0) {
            lines.addAll(start, block)
        } else {
            val recordsIndex = lines.indexOfFirst { it.trimStart().startsWith("records:") }
            if (recordsIndex >= 0) {
                val prefix = lines[recordsIndex].substringBefore("records:")
                lines[recordsIndex] = prefix + "records:"
                lines.addAll(recordsIndex + 1, block)
            } else {
                if (lines.isNotEmpty() && lines.last().isNotBlank()) lines.add("")
                lines.add("records:")
                lines.addAll(block)
            }
        }
        return lines.joinToString("\n").trimEnd() + "\n"
    }

    companion object {
        private const val ACCOUNT_GRANT_KEY = "deepseek-account-platform/default"
        private const val ACCOUNT_DEVICE_KEY = "deepseek-account-platform/device"

        @Volatile private var pendingLanPermission: Promise? = null
        @Volatile private var pendingAudioPermission: Promise? = null
        @Volatile private var activeInstance: java.lang.ref.WeakReference<HostModule>? = null
        @Volatile private var lastScreenshotNotifiedAt = 0L

        /** Android 14+ ScreenCaptureCallback 触发后异步查最近截屏元数据并通知 JS。 */
        fun notifyScreenCaptured(context: Context) {
            val now = System.currentTimeMillis()
            if (now - lastScreenshotNotifiedAt < 1200L) return
            lastScreenshotNotifiedAt = now
            Thread {
                runCatching { Thread.sleep(360L) }
                val module = activeInstance?.get() ?: return@Thread
                val payload = Arguments.createMap().apply {
                    putDouble("ts", now.toDouble())
                }
                runCatching {
                    val hasMediaPerm =
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            context.checkSelfPermission(android.Manifest.permission.READ_MEDIA_IMAGES) ==
                                PackageManager.PERMISSION_GRANTED
                        } else {
                            context.checkSelfPermission(android.Manifest.permission.READ_EXTERNAL_STORAGE) ==
                                PackageManager.PERMISSION_GRANTED
                        }
                    if (hasMediaPerm) {
                        val cutoffSec = (now / 1000L) - 15L
                        val projection = arrayOf(
                            MediaStore.Images.Media._ID,
                            MediaStore.Images.Media.DISPLAY_NAME,
                            MediaStore.Images.Media.MIME_TYPE,
                            MediaStore.Images.Media.SIZE,
                            MediaStore.Images.Media.DATE_ADDED,
                            MediaStore.Images.Media.RELATIVE_PATH,
                        )
                        val selection = "${MediaStore.Images.Media.DATE_ADDED} >= ?"
                        val args = arrayOf(cutoffSec.toString())
                        val sortOrder = "${MediaStore.Images.Media.DATE_ADDED} DESC"
                        context.contentResolver.query(
                            MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                            projection,
                            selection,
                            args,
                            sortOrder,
                        )?.use { cursor ->
                            val idCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media._ID)
                            val nameCol = cursor.getColumnIndexOrThrow(MediaStore.Images.Media.DISPLAY_NAME)
                            val mimeCol = cursor.getColumnIndex(MediaStore.Images.Media.MIME_TYPE)
                            val sizeCol = cursor.getColumnIndex(MediaStore.Images.Media.SIZE)
                            val relCol = cursor.getColumnIndex(MediaStore.Images.Media.RELATIVE_PATH)
                            while (cursor.moveToNext()) {
                                val relPath = if (relCol >= 0) cursor.getString(relCol).orEmpty() else ""
                                val name = cursor.getString(nameCol).orEmpty()
                                val looksScreenshot =
                                    relPath.contains("screenshot", ignoreCase = true) ||
                                        name.contains("screenshot", ignoreCase = true) ||
                                        name.contains("截屏")
                                if (!looksScreenshot) continue
                                val id = cursor.getLong(idCol)
                                val uri = android.content.ContentUris.withAppendedId(
                                    MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                                    id,
                                ).toString()
                                payload.putString("uri", uri)
                                if (name.isNotEmpty()) payload.putString("name", name)
                                if (mimeCol >= 0) {
                                    cursor.getString(mimeCol)?.takeIf { it.isNotEmpty() }?.let {
                                        payload.putString("mime", it)
                                    }
                                }
                                if (sizeCol >= 0) {
                                    val sz = cursor.getLong(sizeCol)
                                    if (sz > 0L) payload.putDouble("bytes", sz.toDouble())
                                }
                                break
                            }
                        }
                    }
                }
                module.emitJsEvent("dshPalmScreenshotCaptured", payload)
            }.start()
        }

        /** MainActivity 转发权限结果；只处理本地网络权限。 */
        fun onLanPermissionResult(granted: Boolean) {
            val promise = pendingLanPermission ?: return
            pendingLanPermission = null
            promise.resolve(granted)
        }

        /** MainActivity 转发麦克风权限结果。 */
        fun onAudioPermissionResult(granted: Boolean) {
            val promise = pendingAudioPermission ?: return
            pendingAudioPermission = null
            promise.resolve(granted)
        }

        /** FloatPetService 在轮盘点「收起」关闭悬浮窗时同步通知 JS 层更新持久化开关。 */
        fun notifyFloatingPetClosed() {
            activeInstance?.get()?.emitJsEvent("dshPalmFloatingPetClosed", null)
        }

        private const val TAG = "DshPalmHost"
        private const val EVENT_CHANNEL = "dsh-palm-events"
        private const val EXTRA_NOTIFY_SESSION_ID = "dsh_session_id"
        private const val EXTRA_NOTIFY_APPROVAL_ID = "dsh_approval_id"
        private const val EXTRA_NOTIFY_ENGINE = "dsh_engine"
        private const val PICK_FILE_REQ = 4712
        private const val LAN_PERM_REQ = 4713
        private const val AUDIO_PERM_REQ = 4714
        private const val SPEECH_DIALOG_REQ = 4715
        private const val UI_CACHE_FILE = "ui-cache.json"
    }

    @ReactMethod
    fun getDshRuntimeInfo(promise: Promise) {
        try {
            val info = RuntimeInstaller.getDshRuntimeInfo(ctx.applicationContext)
            val map = Arguments.createMap().apply {
                putString("bundledVersion", info.bundledVersion)
                putString("activeVersion", info.activeVersion)
                if (info.overrideVersion != null) putString("overrideVersion", info.overrideVersion) else putNull("overrideVersion")
                putBoolean("overrideHealthy", info.overrideHealthy)
                putBoolean("hasPluginCatalog", info.hasPluginCatalog)
            }
            promise.resolve(map)
        } catch (t: Throwable) {
            promise.reject("DSH_RUNTIME_INFO_ERROR", t.message ?: t.toString(), t)
        }
    }

    @ReactMethod
    fun installDshRuntimeOverride(
        url: String,
        version: String,
        sha256: String,
        pluginCompatUrl: String?,
        promise: Promise,
    ) {
        Thread {
            try {
                // 替换覆盖层前先停掉正在运行的 proot，避免文件占用
                runCatching { ctx.startService(HostService.stopIntent(ctx)) }
                runCatching { HostRuntime.stop() }
                val (ok, err) = RuntimeInstaller.installDshOverride(
                    context = ctx.applicationContext,
                    tarUrl = url,
                    version = version,
                    expectedSha256 = sha256,
                    pluginCompatUrl = pluginCompatUrl,
                ) { phase, progress ->
                    val evt = Arguments.createMap().apply {
                        putString("phase", phase)
                        putInt("progress", progress)
                        putString("version", version)
                    }
                    emitJsEvent("dshPalmDshUpdateProgress", evt)
                }
                val res = Arguments.createMap().apply {
                    putBoolean("ok", ok)
                    if (ok) putString("version", version)
                    if (!err.isNullOrBlank()) putString("error", err)
                }
                promise.resolve(res)
            } catch (t: Throwable) {
                val res = Arguments.createMap().apply {
                    putBoolean("ok", false)
                    putString("error", t.message ?: t.toString())
                }
                promise.resolve(res)
            }
        }.start()
    }

    @ReactMethod
    fun rollbackDshRuntimeOverride(promise: Promise) {
        Thread {
            try {
                runCatching { ctx.startService(HostService.stopIntent(ctx)) }
                runCatching { HostRuntime.stop() }
                val ok = RuntimeInstaller.rollbackDshOverride(ctx.applicationContext) { line ->
                    HostRuntime.note(line)
                }
                promise.resolve(ok)
            } catch (t: Throwable) {
                promise.resolve(false)
            }
        }.start()
    }

    @ReactMethod
    fun readCachedPluginCatalog(promise: Promise) {
        Thread {
            try {
                promise.resolve(RuntimeInstaller.readCachedPluginCatalog(ctx.applicationContext))
            } catch (_: Throwable) {
                promise.resolve(null)
            }
        }.start()
    }

    @ReactMethod
    fun getRuntimeStorageStats(promise: Promise) {
        Thread {
            try {
                val appCtx = ctx.applicationContext
                val (total, reclaimable) = RuntimeInstaller.runtimeDiskUsageBytes(appCtx)
                val map = Arguments.createMap().apply {
                    putDouble("totalBytes", total.toDouble())
                    putDouble("reclaimableBytes", reclaimable.toDouble())
                    putBoolean("fullInstalled", RuntimeInstaller.installed(appCtx))
                    putBoolean("lightBaseInstalled", RuntimeInstaller.lightBaseInstalled(appCtx))
                }
                promise.resolve(map)
            } catch (t: Throwable) {
                promise.resolve(null)
            }
        }.start()
    }

    @ReactMethod
    fun clearFullRuntimeCache(promise: Promise) {
        Thread {
            try {
                val appCtx = ctx.applicationContext
                val freed = RuntimeInstaller.clearFullRuntimeCache(appCtx) { line ->
                    HostRuntime.note(line)
                }
                val map = Arguments.createMap().apply {
                    if (freed < 0L) {
                        putBoolean("ok", false)
                        putDouble("freedBytes", 0.0)
                        putString("message", "本地运行环境正在运行中，请先等待任务完成或停止后再清理。")
                    } else {
                        putBoolean("ok", true)
                        putDouble("freedBytes", freed.toDouble())
                        putString("message", if (freed > 0L) "已释放 ${freed / (1024 * 1024)} MB 本地运行环境缓存" else "当前没有可释放的重型运行缓存")
                    }
                }
                promise.resolve(map)
            } catch (t: Throwable) {
                val map = Arguments.createMap().apply {
                    putBoolean("ok", false)
                    putDouble("freedBytes", 0.0)
                    putString("message", t.message ?: t.toString())
                }
                promise.resolve(map)
            }
        }.start()
    }

    private fun dirBytesNoFollow(root: File?): Long {
        if (root == null || !root.exists()) return 0L
        var sum = 0L
        val stack = ArrayDeque<File>()
        stack.addLast(root)
        while (stack.isNotEmpty()) {
            val cur = stack.removeLast()
            val isLink = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                runCatching { java.nio.file.Files.isSymbolicLink(cur.toPath()) }.getOrDefault(false)
            } else false
            if (isLink) continue
            if (cur.isFile) {
                sum += cur.length()
            } else if (cur.isDirectory) {
                cur.listFiles()?.forEach { stack.addLast(it) }
            }
        }
        return sum
    }

    private fun clearDirContents(dir: File?): Long {
        if (dir == null || !dir.isDirectory) return 0L
        var freed = 0L
        dir.listFiles()?.forEach { child ->
            val sz = dirBytesNoFollow(child)
            val ok = if (child.isDirectory) child.deleteRecursively() else child.delete()
            if (ok) freed += sz
        }
        return freed
    }

    @ReactMethod
    fun getStorageBreakdown(promise: Promise) {
        Thread({
            try {
                val appCtx = ctx.applicationContext
                val filesDir = appCtx.filesDir
                val webviewCache = File(appCtx.dataDir, "app_webview/Default/Cache")
                val tempCacheBytes =
                    dirBytesNoFollow(appCtx.cacheDir) +
                    dirBytesNoFollow(appCtx.externalCacheDir) +
                    dirBytesNoFollow(File(filesDir, "logs")) +
                    (File(filesDir, "ui-cache.json").takeIf { it.isFile }?.length() ?: 0L) +
                    dirBytesNoFollow(webviewCache)

                val (runtimeTotal, runtimeReclaimable) = RuntimeInstaller.runtimeDiskUsageBytes(appCtx)
                val runtimeCacheBytes = runtimeReclaimable.coerceAtLeast(0L)
                val lightBaseBytes = (runtimeTotal - runtimeCacheBytes).coerceAtLeast(0L)

                val asrModelBytes = dirBytesNoFollow(File(appCtx.noBackupFilesDir, "models/sensevoice-onnx"))
                val uploadsExportsBytes =
                    dirBytesNoFollow(File(filesDir, "workspace/uploads")) +
                    dirBytesNoFollow(File(filesDir, "exports"))
                val backupsBytes = dirBytesNoFollow(File(filesDir, "backups"))
                val localSessionsBytes =
                    dirBytesNoFollow(File(filesDir, ".dsh-light/sessions")) +
                    dirBytesNoFollow(File(filesDir, "home/.dsh/sessions"))

                val appInfo = appCtx.applicationInfo
                val apkBytes = runCatching { File(appInfo.sourceDir).length() }.getOrDefault(0L)
                val nativeLibBytes = runCatching { dirBytesNoFollow(File(appInfo.nativeLibraryDir)) }.getOrDefault(0L)
                val apkAndLibsBytes = apkBytes + nativeLibBytes

                val cleanableTotalBytes =
                    tempCacheBytes +
                    runtimeCacheBytes +
                    asrModelBytes +
                    uploadsExportsBytes +
                    backupsBytes +
                    localSessionsBytes
                val safeCleanableBytes = tempCacheBytes + runtimeCacheBytes

                val map = Arguments.createMap().apply {
                    putDouble("tempCacheBytes", tempCacheBytes.toDouble())
                    putDouble("runtimeCacheBytes", runtimeCacheBytes.toDouble())
                    putDouble("asrModelBytes", asrModelBytes.toDouble())
                    putDouble("uploadsExportsBytes", uploadsExportsBytes.toDouble())
                    putDouble("backupsBytes", backupsBytes.toDouble())
                    putDouble("localSessionsBytes", localSessionsBytes.toDouble())
                    putDouble("lightBaseBytes", lightBaseBytes.toDouble())
                    putDouble("apkAndLibsBytes", apkAndLibsBytes.toDouble())
                    putDouble("cleanableTotalBytes", cleanableTotalBytes.toDouble())
                    putDouble("safeCleanableBytes", safeCleanableBytes.toDouble())
                    putBoolean("fullRuntimeInstalled", RuntimeInstaller.installed(appCtx))
                    putBoolean("lightBaseInstalled", RuntimeInstaller.lightBaseInstalled(appCtx))
                }
                promise.resolve(map)
            } catch (t: Throwable) {
                promise.resolve(null)
            }
        }, "dsh-palm-storage-scan").start()
    }

    @ReactMethod
    fun clearStorageBucket(bucket: String, promise: Promise) {
        Thread({
            try {
                val appCtx = ctx.applicationContext
                val filesDir = appCtx.filesDir
                var freed = 0L
                var ok = true
                var message = ""

                fun clearTemp(): Long {
                    var sum = 0L
                    sum += clearDirContents(appCtx.cacheDir)
                    sum += clearDirContents(appCtx.externalCacheDir)
                    sum += clearDirContents(File(filesDir, "logs"))
                    val uiCache = File(filesDir, "ui-cache.json")
                    if (uiCache.isFile) {
                        val sz = uiCache.length()
                        if (runCatching { uiCache.delete() }.getOrDefault(false)) sum += sz
                    }
                    sum += clearDirContents(File(appCtx.dataDir, "app_webview/Default/Cache"))
                    return sum
                }

                when (bucket) {
                    "temp_cache" -> {
                        freed = clearTemp()
                        message = if (freed > 0L) "已清理临时缓存" else "临时缓存已清空"
                    }
                    "runtime_cache" -> {
                        val res = RuntimeInstaller.clearFullRuntimeCache(appCtx) { line -> HostRuntime.note(line) }
                        if (res < 0L) {
                            ok = false
                            message = "本地运行环境正在运行中，请先等待任务完成或停止后再清理。"
                        } else {
                            freed = res
                            message = if (freed > 0L) "已释放本地运行环境缓存" else "当前没有可释放的运行环境缓存"
                        }
                    }
                    "asr_model" -> {
                        val modelDir = File(appCtx.noBackupFilesDir, "models/sensevoice-onnx")
                        val before = dirBytesNoFollow(modelDir)
                        offlineAsr.deleteModel()
                        val after = dirBytesNoFollow(modelDir)
                        freed = (before - after).coerceAtLeast(0L)
                        message = if (freed > 0L) "已删除离线语音模型" else "未检测到离线语音模型"
                    }
                    "uploads_exports" -> {
                        freed += clearDirContents(File(filesDir, "workspace/uploads"))
                        freed += clearDirContents(File(filesDir, "exports"))
                        message = if (freed > 0L) "已清理上传附件与导出文件" else "没有可清理的附件或导出文件"
                    }
                    "backups" -> {
                        freed = clearDirContents(File(filesDir, "backups"))
                        message = if (freed > 0L) "已清理本地备份压缩包" else "没有可清理的本地备份"
                    }
                    "local_sessions" -> {
                        freed += clearDirContents(File(filesDir, ".dsh-light/sessions"))
                        freed += clearDirContents(File(filesDir, "home/.dsh/sessions"))
                        message = if (freed > 0L) "已清理本机对话记录" else "本机对话记录已为空"
                    }
                    "all_safe" -> {
                        freed += clearTemp()
                        val res = RuntimeInstaller.clearFullRuntimeCache(appCtx) { line -> HostRuntime.note(line) }
                        if (res > 0L) freed += res
                        message = if (freed > 0L) {
                            "已安全清理全部缓存"
                        } else if (res < 0L) {
                            "已清理临时缓存（运行环境正在执行任务，暂未清理）"
                        } else {
                            "当前空间已经很整洁"
                        }
                    }
                    else -> {
                        ok = false
                        message = "未知清理项：$bucket"
                    }
                }

                val map = Arguments.createMap().apply {
                    putBoolean("ok", ok)
                    putDouble("freedBytes", freed.toDouble())
                    putString("message", message)
                }
                promise.resolve(map)
            } catch (t: Throwable) {
                val map = Arguments.createMap().apply {
                    putBoolean("ok", false)
                    putDouble("freedBytes", 0.0)
                    putString("message", t.message ?: t.toString())
                }
                promise.resolve(map)
            }
        }, "dsh-palm-storage-clear").start()
    }

    private fun toMap(s: HostRuntime.Status): WritableMap = Arguments.createMap().apply {
        putString("engine", s.engine)
        putString("bridge", s.bridge)
        putInt("port", s.port)
        putString("error", s.error)
        putDouble("since", s.since.toDouble())
        putString("phase", s.phase)
        putInt("progress", s.progress)
        putString("pairCode", s.pairCode)
    }

    private fun prefs() = ctx.getSharedPreferences("dsh-palm", android.content.Context.MODE_PRIVATE)

    private fun defaultEngineCmd(): String =
        prefs().getString("engineCmd", null)
            ?: "proot-distro login ubuntu -- dsh web --host 127.0.0.1 --port 8787 --no-open"

    private fun defaultBridgeCmd(): String =
        prefs().getString("bridgeCmd", null)
            ?: "cd ~ && node dsh-palm-bridge.cjs http://127.0.0.1:8787 {token} {port}"
}
