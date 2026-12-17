package cool.cnb.dshpalm.host

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import androidx.core.content.FileProvider
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.WritableMap
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 原生应用内 APK 完整安装包下载与安装器：
 *  - 支持多跳 HTTPS 重定向（EAS Artifact / GitHub Release CDN）；
 *  - 实时通过 `dshPalmApkDownloadProgress` 推送下载进度、字节数与校验阶段；
 *  - 校验 ZIP/APK 魔数与可选 SHA-256，防止误下 HTML 错误页；
 *  - 通过独立 FileProvider (`${applicationId}.apkprovider`) 调起系统安装界面；
 *  - Android 8+ 若尚未开启「允许安装未知应用」权限，自动跳转授权页并保留已下 APK，授权后一键直接安装。
 */
class AppApkUpdater(
    private val ctx: Context,
    private val onProgress: (WritableMap) -> Unit,
) {
    companion object {
        private const val TAG = "DshPalmApkUpdater"
        private const val MIN_FREE_BYTES = 350_000_000L
        private const val STALE_APK_AGE_MS = 24L * 60L * 60L * 1000L
        private const val STALE_PART_AGE_MS = 60L * 60L * 1000L

        /**
         * 启动或更新前清理 cacheDir/apk 中已完成安装或超过 24h 的旧安装包，
         * 防止每次应用内更新在缓存里永久残留 ~180 MB APK。
         */
        fun pruneStaleApks(ctx: Context): Long {
            val dir = File(ctx.cacheDir, "apk")
            if (!dir.isDirectory) return 0L
            val now = System.currentTimeMillis()
            val installedVersion = runCatching {
                val info = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
                info.versionName ?: ""
            }.getOrDefault("")
            var freed = 0L
            dir.listFiles()?.forEach { f ->
                if (!f.isFile) return@forEach
                val ageMs = now - f.lastModified()
                val shouldDelete = when {
                    f.name.endsWith(".part") -> ageMs > STALE_PART_AGE_MS
                    f.name.endsWith(".apk") -> {
                        val ver = f.name.removePrefix("crabstack-").removeSuffix(".apk")
                        ageMs > STALE_APK_AGE_MS ||
                            (installedVersion.isNotBlank() && compareSemver(ver, installedVersion) <= 0)
                    }
                    else -> ageMs > STALE_APK_AGE_MS
                }
                if (shouldDelete) {
                    val sz = f.length()
                    if (runCatching { f.delete() }.getOrDefault(false)) {
                        freed += sz
                    }
                }
            }
            if (freed > 0L) {
                Log.i(TAG, "Pruned stale APK cache: ${freed / (1024 * 1024)} MB")
            }
            return freed
        }

        private fun compareSemver(a: String, b: String): Int {
            val pa = a.split('.').mapNotNull { it.takeWhile(Char::isDigit).toIntOrNull() }
            val pb = b.split('.').mapNotNull { it.takeWhile(Char::isDigit).toIntOrNull() }
            if (pa.isEmpty() || pb.isEmpty()) return a.compareTo(b)
            val maxLen = maxOf(pa.size, pb.size)
            for (i in 0 until maxLen) {
                val va = pa.getOrElse(i) { 0 }
                val vb = pb.getOrElse(i) { 0 }
                if (va != vb) return va.compareTo(vb)
            }
            return 0
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val downloading = AtomicBoolean(false)
    private val cancelRequested = AtomicBoolean(false)
    @Volatile private var activeConn: HttpURLConnection? = null

    private fun apkDir(): File = File(ctx.cacheDir, "apk").apply { mkdirs() }

    private fun emitProgress(
        phase: String,
        progress: Int,
        bytesDownloaded: Long,
        totalBytes: Long,
        version: String,
    ) {
        mainHandler.post {
            runCatching {
                onProgress(
                    Arguments.createMap().apply {
                        putString("phase", phase)
                        putInt("progress", progress.coerceIn(0, 100))
                        putDouble("bytesDownloaded", bytesDownloaded.toDouble())
                        putDouble("totalBytes", totalBytes.toDouble())
                        putString("version", version)
                    },
                )
            }
        }
    }

    fun canInstallPackages(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            runCatching { ctx.packageManager.canRequestPackageInstalls() }.getOrDefault(false)
        } else {
            true
        }
    }

    fun openInstallPermissionSettings(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
        return runCatching {
            val intent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${ctx.packageName}"),
            ).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            ctx.startActivity(intent)
            true
        }.getOrDefault(false)
    }

    fun downloadAndInstall(
        apkUrl: String,
        version: String,
        expectedSha256: String?,
        promise: Promise,
    ) {
        if (!downloading.compareAndSet(false, true)) {
            promise.resolve(
                Arguments.createMap().apply {
                    putBoolean("ok", false)
                    putString("error", "已有安装包正在下载中，请稍候")
                },
            )
            return
        }
        cancelRequested.set(false)
        val safeVer = version.replace(Regex("[^a-zA-Z0-9._-]"), "_").take(32).ifBlank { "latest" }
        emitProgress("正在连接下载服务器…", 0, 0L, 0L, version)

        Thread({
            var conn: HttpURLConnection? = null
            val dir = apkDir()
            val partFile = File(dir, "crabstack-$safeVer.apk.part")
            val finalFile = File(dir, "crabstack-$safeVer.apk")
            try {
                if (dir.usableSpace in 1L until MIN_FREE_BYTES) {
                    throw IllegalStateException("手机可用存储空间不足（安装更新包建议预留 350 MB 以上）")
                }

                // 清理旧版本残留安装包
                dir.listFiles()?.forEach { f ->
                    if (f.name != finalFile.name && f.name != partFile.name) {
                        runCatching { f.delete() }
                    }
                }
                runCatching { partFile.delete() }

                var currentUrl = apkUrl.trim()
                var responseCode = 0
                for (hop in 0..8) {
                    if (cancelRequested.get()) throw IllegalStateException("已取消下载")
                    conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                        instanceFollowRedirects = false
                        connectTimeout = 15_000
                        readTimeout = 60_000
                        setRequestProperty("User-Agent", "Crabstack-Android/1.0")
                    }
                    activeConn = conn
                    responseCode = conn.responseCode
                    if (responseCode in 300..399) {
                        val loc = conn.getHeaderField("Location") ?: break
                        currentUrl = URL(URL(currentUrl), loc).toString()
                        conn.disconnect()
                        continue
                    }
                    if (responseCode !in 200..299) {
                        throw IllegalStateException("安装包下载失败（HTTP $responseCode）")
                    }
                    break
                }
                val active = conn ?: throw IllegalStateException("无法连接安装包下载服务")
                val totalBytes = active.contentLengthLong.coerceAtLeast(0L)
                val sha = expectedSha256?.trim()?.lowercase()?.takeIf { it.length == 64 }
                val digest = if (sha != null) MessageDigest.getInstance("SHA-256") else null

                var downloaded = 0L
                var lastPct = -1
                var lastEmitAt = 0L
                val buf = ByteArray(64 * 1024)
                val headBytes = ByteArray(4)
                var headCount = 0

                emitProgress("正在下载安装包…", 1, 0L, totalBytes, version)

                BufferedInputStream(active.inputStream).use { input ->
                    FileOutputStream(partFile).use { output ->
                        while (true) {
                            if (cancelRequested.get()) throw IllegalStateException("已取消下载")
                            val n = input.read(buf)
                            if (n <= 0) break
                            if (headCount < 4) {
                                val take = minOf(4 - headCount, n)
                                System.arraycopy(buf, 0, headBytes, headCount, take)
                                headCount += take
                            }
                            output.write(buf, 0, n)
                            digest?.update(buf, 0, n)
                            downloaded += n
                            val pct = if (totalBytes > 0L) {
                                ((downloaded * 100L) / totalBytes).toInt().coerceIn(1, 99)
                            } else {
                                50
                            }
                            val now = System.currentTimeMillis()
                            if (pct != lastPct || now - lastEmitAt >= 180L) {
                                lastPct = pct
                                lastEmitAt = now
                                emitProgress("正在下载安装包…", pct, downloaded, totalBytes, version)
                            }
                        }
                        output.flush()
                    }
                }

                // 验证 APK (ZIP) 魔数 PK\x03\x04
                if (
                    headCount < 4 ||
                    headBytes[0] != 0x50.toByte() ||
                    headBytes[1] != 0x4B.toByte() ||
                    headBytes[2] != 0x03.toByte() ||
                    headBytes[3] != 0x04.toByte()
                ) {
                    throw IllegalStateException("下载内容不是有效的 Android 安装包")
                }

                if (digest != null && sha != null) {
                    emitProgress("正在校验安装包完整性…", 99, downloaded, totalBytes, version)
                    val actual = digest.digest().joinToString("") { "%02x".format(it) }
                    if (!actual.equals(sha, ignoreCase = true)) {
                        throw IllegalStateException("安装包完整性校验未通过，请重试下载")
                    }
                }

                if (finalFile.exists()) finalFile.delete()
                if (!partFile.renameTo(finalFile)) {
                    partFile.copyTo(finalFile, overwrite = true)
                    partFile.delete()
                }
                emitProgress("下载完成，准备安装…", 100, downloaded, downloaded, version)
                resolveInstallLaunch(finalFile, promise)
            } catch (t: Throwable) {
                runCatching { partFile.delete() }
                val cancelled = cancelRequested.get()
                Log.w(TAG, "downloadAndInstall failed: ${t.message}")
                promise.resolve(
                    Arguments.createMap().apply {
                        putBoolean("ok", false)
                        putBoolean("cancelled", cancelled)
                        putString("error", if (cancelled) "已取消下载" else (t.message ?: "安装包下载失败"))
                    },
                )
            } finally {
                if (activeConn === conn) activeConn = null
                runCatching { conn?.disconnect() }
                downloading.set(false)
            }
        }, "dsh-apk-download").start()
    }

    fun installLocalApk(apkPath: String, promise: Promise) {
        val file = File(apkPath)
        if (!file.isFile || file.length() < 1024L) {
            promise.resolve(
                Arguments.createMap().apply {
                    putBoolean("ok", false)
                    putString("error", "未找到已下载的安装包，请重新下载")
                },
            )
            return
        }
        resolveInstallLaunch(file, promise)
    }

    private fun resolveInstallLaunch(apkFile: File, promise: Promise) {
        if (!canInstallPackages()) {
            openInstallPermissionSettings()
            promise.resolve(
                Arguments.createMap().apply {
                    putBoolean("ok", true)
                    putBoolean("launchedInstaller", false)
                    putBoolean("needsPermission", true)
                    putString("apkPath", apkFile.absolutePath)
                },
            )
            return
        }
        try {
            val contentUri = FileProvider.getUriForFile(
                ctx,
                "${ctx.packageName}.apkprovider",
                apkFile,
            )
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(contentUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            ctx.startActivity(intent)
            promise.resolve(
                Arguments.createMap().apply {
                    putBoolean("ok", true)
                    putBoolean("launchedInstaller", true)
                    putBoolean("needsPermission", false)
                    putString("apkPath", apkFile.absolutePath)
                },
            )
        } catch (t: Throwable) {
            Log.w(TAG, "launch installer failed: ${t.message}")
            promise.resolve(
                Arguments.createMap().apply {
                    putBoolean("ok", false)
                    putString("apkPath", apkFile.absolutePath)
                    putString("error", "无法拉起系统安装器：${t.message ?: "请尝试使用浏览器下载安装"}")
                },
            )
        }
    }

    fun cancelDownload() {
        cancelRequested.set(true)
        val conn = activeConn
        activeConn = null
        runCatching { conn?.disconnect() }
    }

    fun shutdown() {
        cancelDownload()
    }
}
