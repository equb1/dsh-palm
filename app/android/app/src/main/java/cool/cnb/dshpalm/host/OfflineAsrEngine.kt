package cool.cnb.dshpalm.host

import android.content.ComponentCallbacks2
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import com.k2fsa.sherpa.onnx.OfflineSenseVoiceModelConfig
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.lang.ref.WeakReference
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 本地离线语音识别引擎（sherpa-onnx + SenseVoice int8）。
 *
 * 关键设计：
 * - 模型文件存放在 ctx.noBackupFilesDir/models/sensevoice-onnx，天然排除在 Android Auto Backup 外；
 * - 按需从双镜像下载并校验 SHA-256；
 * - 仅在转写时懒加载 ONNX Runtime 会话，空闲 5 分钟或收到 onTrimMemory 时自动卸载释放内存；
 * - 支持直接解码 HostAudio 录制的 16kHz 16-bit 单声道 PCM WAV 文件。
 */
class OfflineAsrEngine(
    private val ctx: Context,
    private val onProgress: (WritableMap) -> Unit,
) {
    private val prefs by lazy {
        ctx.getSharedPreferences("dsh-palm", Context.MODE_PRIVATE)
    }
    private val mainHandler = Handler(Looper.getMainLooper())
    private val downloadExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "dsh-offline-asr-dl").apply { isDaemon = true }
    }
    private val idleScheduler = Executors.newSingleThreadScheduledExecutor { r ->
        Thread(r, "dsh-offline-asr-idle").apply { isDaemon = true }
    }
    private val recognizerLock = Any()

    @Volatile private var recognizer: OfflineRecognizer? = null
    @Volatile private var idleUnloadTask: ScheduledFuture<*>? = null
    private val decoding = AtomicBoolean(false)
    private val downloading = AtomicBoolean(false)
    private val cancelRequested = AtomicBoolean(false)

    @Volatile private var progressPct = 0
    @Volatile private var bytesDownloaded = 0L
    @Volatile private var totalBytes = EXPECTED_MODEL_BYTES
    @Volatile private var lastError: String? = null

    init {
        activeInstance = WeakReference(this)
    }

    private fun modelDir(): File = File(ctx.noBackupFilesDir, "models/sensevoice-onnx")
    private fun modelFile(): File = File(modelDir(), MODEL_FILE_NAME)
    private fun tokensFile(): File = File(modelDir(), TOKENS_FILE_NAME)

    fun isInstalled(): Boolean {
        val m = modelFile()
        val t = tokensFile()
        return m.isFile && m.length() >= 150_000_000L && t.isFile && t.length() >= 100_000L
    }

    fun isEnabled(): Boolean = prefs.getBoolean(PREF_ENABLED, false)

    fun setEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(PREF_ENABLED, enabled).apply()
        if (!enabled) {
            unloadRecognizer()
        }
        emitStatus()
    }

    fun statusMap(): WritableMap {
        val installed = isInstalled()
        val enabled = isEnabled()
        return Arguments.createMap().apply {
            putBoolean("installed", installed)
            putBoolean("enabled", enabled)
            putBoolean("readyForUse", installed && enabled)
            putBoolean("downloading", downloading.get())
            putInt("progress", if (installed && !downloading.get()) 100 else progressPct)
            putDouble("bytesDownloaded", (if (installed && !downloading.get()) modelFile().length() else bytesDownloaded).toDouble())
            putDouble("totalBytes", totalBytes.toDouble())
            putBoolean("loaded", recognizer != null)
            putString("error", lastError)
        }
    }

    private fun emitStatus() {
        mainHandler.post {
            runCatching { onProgress(statusMap()) }
        }
    }

    fun startDownload(): Boolean {
        if (isInstalled()) {
            setEnabled(true)
            return true
        }
        if (!downloading.compareAndSet(false, true)) {
            return false
        }
        cancelRequested.set(false)
        lastError = null
        progressPct = 0
        bytesDownloaded = 0L
        totalBytes = EXPECTED_MODEL_BYTES
        emitStatus()

        downloadExecutor.execute {
            try {
                val dir = modelDir().apply { mkdirs() }
                val tokensTmp = File(dir, "$TOKENS_FILE_NAME.tmp")
                val modelTmp = File(dir, "$MODEL_FILE_NAME.tmp")
                runCatching { tokensTmp.delete() }
                runCatching { modelTmp.delete() }

                downloadWithMirrors(
                    urls = TOKENS_URLS,
                    dest = tokensTmp,
                    expectedBytes = null,
                    expectedSha256 = null,
                    reportProgress = false,
                )
                if (cancelRequested.get()) {
                    throw IllegalStateException("已取消下载")
                }

                downloadWithMirrors(
                    urls = MODEL_URLS,
                    dest = modelTmp,
                    expectedBytes = EXPECTED_MODEL_BYTES,
                    expectedSha256 = EXPECTED_MODEL_SHA256,
                    reportProgress = true,
                )
                if (cancelRequested.get()) {
                    throw IllegalStateException("已取消下载")
                }

                val targetTokens = tokensFile()
                val targetModel = modelFile()
                targetTokens.delete()
                targetModel.delete()
                if (!tokensTmp.renameTo(targetTokens) || !modelTmp.renameTo(targetModel)) {
                    throw IllegalStateException("模型文件落盘重命名失败")
                }

                prefs.edit().putBoolean(PREF_ENABLED, true).apply()
                progressPct = 100
                bytesDownloaded = targetModel.length()
                lastError = null
            } catch (t: Throwable) {
                lastError = if (cancelRequested.get()) "已取消下载" else (t.message ?: "模型下载失败")
                runCatching { File(modelDir(), "$TOKENS_FILE_NAME.tmp").delete() }
                runCatching { File(modelDir(), "$MODEL_FILE_NAME.tmp").delete() }
            } finally {
                downloading.set(false)
                emitStatus()
            }
        }
        return true
    }

    fun cancelDownload() {
        cancelRequested.set(true)
    }

    fun deleteModel(): Boolean {
        cancelDownload()
        unloadRecognizer()
        prefs.edit().putBoolean(PREF_ENABLED, false).apply()
        lastError = null
        progressPct = 0
        bytesDownloaded = 0L
        val deleted = runCatching { modelDir().deleteRecursively() }.getOrDefault(false)
        emitStatus()
        return deleted || !isInstalled()
    }

    private fun downloadWithMirrors(
        urls: List<String>,
        dest: File,
        expectedBytes: Long?,
        expectedSha256: String?,
        reportProgress: Boolean,
    ) {
        var lastEx: Throwable? = null
        for (url in urls) {
            if (cancelRequested.get()) throw IllegalStateException("已取消下载")
            try {
                downloadSingleUrl(url, dest, expectedBytes, expectedSha256, reportProgress)
                return
            } catch (t: Throwable) {
                lastEx = t
                runCatching { dest.delete() }
            }
        }
        throw lastEx ?: IllegalStateException("所有镜像源下载失败")
    }

    private fun downloadSingleUrl(
        urlString: String,
        dest: File,
        expectedBytes: Long?,
        expectedSha256: String?,
        reportProgress: Boolean,
    ) {
        var currentUrl = urlString
        var conn: HttpURLConnection? = null
        try {
            for (hop in 0..5) {
                conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    connectTimeout = 20_000
                    readTimeout = 45_000
                    setRequestProperty("User-Agent", "Crabstack-Android/1.0")
                }
                val code = conn.responseCode
                if (code in 300..399) {
                    val loc = conn.getHeaderField("Location") ?: break
                    currentUrl = URL(URL(currentUrl), loc).toString()
                    conn.disconnect()
                    continue
                }
                if (code !in 200..299) {
                    throw IllegalStateException("HTTP $code")
                }
                break
            }
            val activeConn = conn ?: throw IllegalStateException("无法建立连接")
            val contentLen = activeConn.contentLengthLong
            if (reportProgress && contentLen > 0L) {
                totalBytes = contentLen
            }

            val digest = if (expectedSha256 != null) MessageDigest.getInstance("SHA-256") else null
            val buffer = ByteArray(64 * 1024)
            var total = 0L
            var lastEmitAt = 0L
            var lastPct = -1

            BufferedInputStream(activeConn.inputStream).use { input ->
                FileOutputStream(dest).use { output ->
                    while (true) {
                        if (cancelRequested.get()) {
                            throw IllegalStateException("已取消下载")
                        }
                        val n = input.read(buffer)
                        if (n <= 0) break
                        output.write(buffer, 0, n)
                        digest?.update(buffer, 0, n)
                        total += n
                        if (reportProgress) {
                            bytesDownloaded = total
                            val pct = ((total * 100L) / totalBytes.coerceAtLeast(1L)).toInt().coerceIn(0, 99)
                            val now = System.currentTimeMillis()
                            if (pct != lastPct || now - lastEmitAt >= 200L) {
                                lastPct = pct
                                lastEmitAt = now
                                progressPct = pct
                                emitStatus()
                            }
                        }
                    }
                    output.flush()
                }
            }

            if (expectedBytes != null && total != expectedBytes) {
                throw IllegalStateException("文件大小不匹配（实收 $total，预期 $expectedBytes）")
            }
            if (digest != null && expectedSha256 != null) {
                val actualHash = digest.digest().joinToString("") { "%02x".format(it) }
                if (!actualHash.equals(expectedSha256, ignoreCase = true)) {
                    throw IllegalStateException("SHA-256 校验失败")
                }
            }
        } finally {
            runCatching { conn?.disconnect() }
        }
    }

    private fun ensureRecognizer(): OfflineRecognizer {
        synchronized(recognizerLock) {
            recognizer?.let {
                scheduleIdleUnload()
                return it
            }
            if (!isInstalled()) {
                throw IllegalStateException("尚未下载离线语音模型")
            }
            val senseVoice = OfflineSenseVoiceModelConfig(
                model = modelFile().absolutePath,
                language = "auto",
                useInverseTextNormalization = true,
            )
            val modelConfig = OfflineModelConfig(
                senseVoice = senseVoice,
                tokens = tokensFile().absolutePath,
                numThreads = 2,
                debug = false,
                modelType = "sense-voice",
            )
            val config = OfflineRecognizerConfig(
                featConfig = FeatureConfig(sampleRate = 16_000, featureDim = 80),
                modelConfig = modelConfig,
                decodingMethod = "greedy_search",
            )
            val created = OfflineRecognizer(null, config)
            recognizer = created
            scheduleIdleUnload()
            emitStatus()
            return created
        }
    }

    private fun scheduleIdleUnload() {
        idleUnloadTask?.cancel(false)
        idleUnloadTask = idleScheduler.schedule({
            if (!decoding.get()) {
                unloadRecognizer()
            } else {
                scheduleIdleUnload()
            }
        }, IDLE_UNLOAD_MINUTES, TimeUnit.MINUTES)
    }

    fun unloadRecognizer() {
        idleUnloadTask?.cancel(false)
        idleUnloadTask = null
        val target: OfflineRecognizer?
        synchronized(recognizerLock) {
            if (decoding.get()) return
            target = recognizer
            recognizer = null
        }
        if (target != null) {
            runCatching { target.release() }
            emitStatus()
        }
    }

    fun handleTrimMemory(level: Int) {
        if (
            level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND ||
            level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW
        ) {
            unloadRecognizer()
        }
    }

    fun transcribeWavFile(fileUriOrPath: String): String {
        val wavData = readWavSamples(fileUriOrPath)
        decoding.set(true)
        return try {
            val rec = ensureRecognizer()
            val stream = rec.createStream()
            try {
                stream.acceptWaveform(wavData.samples, wavData.sampleRate)
                rec.decode(stream)
                val result = rec.getResult(stream)
                result.text.trim()
            } finally {
                runCatching { stream.release() }
            }
        } finally {
            decoding.set(false)
            scheduleIdleUnload()
        }
    }

    private data class WavSamples(val sampleRate: Int, val samples: FloatArray)

    private fun readWavSamples(fileUriOrPath: String): WavSamples {
        val bytes = when {
            fileUriOrPath.startsWith("content://") -> {
                ctx.contentResolver.openInputStream(Uri.parse(fileUriOrPath))?.use { it.readBytes() }
                    ?: throw IllegalStateException("无法打开录音文件")
            }
            fileUriOrPath.startsWith("file://") -> {
                val path = Uri.parse(fileUriOrPath).path
                    ?: throw IllegalStateException("无效录音路径")
                FileInputStream(File(path)).use { it.readBytes() }
            }
            else -> FileInputStream(File(fileUriOrPath)).use { it.readBytes() }
        }
        if (bytes.size < 44) throw IllegalStateException("录音文件过短")

        val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        if (bytes[0] != 'R'.code.toByte() || bytes[1] != 'I'.code.toByte() ||
            bytes[2] != 'F'.code.toByte() || bytes[3] != 'F'.code.toByte()
        ) {
            throw IllegalStateException("不支持的音频格式（需要 WAV PCM）")
        }

        var sampleRate = 16_000
        var channels = 1
        var bitsPerSample = 16
        var dataOffset = 44
        var dataLength = (bytes.size - 44).coerceAtLeast(0)

        var pos = 12
        while (pos + 8 <= bytes.size) {
            val id = String(bytes, pos, 4, Charsets.US_ASCII)
            val chunkSize = bb.getInt(pos + 4).toLong() and 0xFFFFFFFFL
            val chunkStart = pos + 8
            if (id == "fmt " && chunkStart + 16 <= bytes.size) {
                channels = (bb.getShort(chunkStart + 2).toInt() and 0xFFFF).coerceAtLeast(1)
                sampleRate = bb.getInt(chunkStart + 4).coerceAtLeast(8_000)
                bitsPerSample = (bb.getShort(chunkStart + 14).toInt() and 0xFFFF).coerceAtLeast(8)
            } else if (id == "data") {
                dataOffset = chunkStart
                val available = (bytes.size - chunkStart).coerceAtLeast(0)
                dataLength = if (chunkSize <= 0L || chunkSize > available) available else chunkSize.toInt()
                break
            }
            val next = chunkStart + chunkSize + (chunkSize % 2L)
            if (next <= pos || next > Int.MAX_VALUE.toLong()) break
            pos = next.toInt()
        }

        if (bitsPerSample != 16) {
            throw IllegalStateException("仅支持 16-bit PCM WAV（当前 $bitsPerSample bit）")
        }

        val frameBytes = channels * 2
        val totalFrames = (dataLength / frameBytes).coerceAtLeast(0)
        val out = FloatArray(totalFrames)
        var cursor = dataOffset
        for (i in 0 until totalFrames) {
            var sum = 0f
            for (ch in 0 until channels) {
                val sample = bb.getShort(cursor)
                sum += sample / 32768.0f
                cursor += 2
            }
            out[i] = sum / channels
        }
        return WavSamples(sampleRate, out)
    }

    fun shutdown() {
        cancelDownload()
        unloadRecognizer()
        if (activeInstance?.get() === this) activeInstance = null
        runCatching { downloadExecutor.shutdownNow() }
        runCatching { idleScheduler.shutdownNow() }
    }

    companion object {
        private const val MODEL_FILE_NAME = "model.int8.onnx"
        private const val TOKENS_FILE_NAME = "tokens.txt"
        private const val PREF_ENABLED = "offlineAsrEnabled"
        private const val IDLE_UNLOAD_MINUTES = 5L
        private const val EXPECTED_MODEL_BYTES = 239_233_841L
        private const val EXPECTED_MODEL_SHA256 =
            "c45ba1d6a13329c4aca1dc118cabdc643ca09cb8192abb979648dd68f9917323"

        private val MODEL_URLS = listOf(
            "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx",
            "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx",
        )
        private val TOKENS_URLS = listOf(
            "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt",
            "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt",
        )

        @Volatile private var activeInstance: WeakReference<OfflineAsrEngine>? = null

        fun onTrimMemory(level: Int) {
            activeInstance?.get()?.handleTrimMemory(level)
        }
    }
}
