package cool.cnb.dshpalm.host

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.WritableMap
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.pow
import kotlin.math.sqrt
import org.json.JSONObject

/**
 * 轻量原生语音录制（16kHz 16-bit 单声道 PCM WAV）、音频播放（MediaPlayer）
 * 以及系统原生 SpeechRecognizer 实时语音转文字（全模式免 Key 可用）。
 */
class HostAudio(
    private val context: Context,
    private val onPlaybackDone: () -> Unit,
    private val onSpeechEvent: (WritableMap) -> Unit = {},
    private val onAudioAmplitude: (Float) -> Unit = {},
    private val onPlaybackState: (WritableMap) -> Unit = {},
) {
    companion object {
        private const val TAG = "DshPalmAudio"
        private const val SAMPLE_RATE = 16_000
        private const val TTS_PCM_SAMPLE_RATE = 24_000
        private const val MAX_BYTES = 8 * 1024 * 1024 - 44
        private const val MAX_DURATION_MS = 120_000L
    }

    private val recording = AtomicBoolean(false)
    @Volatile private var recorder: AudioRecord? = null
    @Volatile private var recordThread: Thread? = null
    @Volatile private var recordFile: File? = null
    @Volatile private var recordStartMs: Long = 0L
    @Volatile private var dataBytesWritten: Int = 0
    @Volatile private var player: MediaPlayer? = null
    private val pcmPlaying = AtomicBoolean(false)
    @Volatile private var pcmTrack: AudioTrack? = null
    @Volatile private var pcmPlayThread: Thread? = null
    @Volatile private var activeTtsConn: HttpURLConnection? = null
    private val ttsStreamEpoch = AtomicLong(0L)

    private data class WavInfo(
        val audioFormat: Int,
        val channels: Int,
        val sampleRate: Int,
        val bitsPerSample: Int,
        val dataOffset: Long,
        val dataLength: Long,
        val patched: Boolean,
    )

    private val mainHandler = Handler(Looper.getMainLooper())
    private var speechRecognizer: SpeechRecognizer? = null
    @Volatile private var speechListening = false
    @Volatile private var latestPartialSpeech = ""
    @Volatile private var pendingSpeechStopPromise: Promise? = null
    private var speechStopTimeoutRunnable: Runnable? = null

    fun isSpeechRecognitionAvailable(): Boolean =
        runCatching { SpeechRecognizer.isRecognitionAvailable(context) }.getOrDefault(false)

    fun isSpeechDialogAvailable(): Boolean = runCatching {
        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).resolveActivity(context.packageManager) != null
    }.getOrDefault(false)

    fun buildSpeechDialogIntent(localeTag: String?): Intent {
        val lang = localeTag?.trim()?.takeIf { it.isNotEmpty() } ?: Locale.getDefault().toLanguageTag()
        return Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
            putExtra(RecognizerIntent.EXTRA_PROMPT, "请说话，识别后将自动填入输入框")
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
        }
    }

    fun startSpeechRecognition(localeTag: String?, promise: Promise) {
        if (!hasRecordPermission()) {
            promise.reject("permission_denied", "没有麦克风录音权限")
            return
        }
        if (!isSpeechRecognitionAvailable()) {
            promise.reject("speech_unavailable", "系统暂未提供原生语音识别服务")
            return
        }
        mainHandler.post {
            destroySpeechInternal()
            latestPartialSpeech = ""
            speechListening = true
            try {
                val recognizer = SpeechRecognizer.createSpeechRecognizer(context)
                speechRecognizer = recognizer
                recognizer.setRecognitionListener(object : RecognitionListener {
                    override fun onReadyForSpeech(params: Bundle?) {
                        emitSpeech("ready")
                    }

                    override fun onBeginningOfSpeech() {}
                    override fun onRmsChanged(rmsdB: Float) {
                        val normalized = ((rmsdB + 2f) / 12f).coerceIn(0f, 1f)
                        onAudioAmplitude(normalized)
                    }
                    override fun onBufferReceived(buffer: ByteArray?) {}
                    override fun onEndOfSpeech() {
                        emitSpeech("end")
                    }

                    override fun onPartialResults(partialResults: Bundle?) {
                        val list = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        val text = list?.firstOrNull()?.trim().orEmpty()
                        if (text.isNotEmpty()) {
                            latestPartialSpeech = text
                            emitSpeech("partial", text = text)
                        }
                    }

                    override fun onResults(results: Bundle?) {
                        val list = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        val finalText = list?.firstOrNull()?.trim()?.takeIf { it.isNotEmpty() }
                            ?: latestPartialSpeech.trim()
                        finishSpeechResult(finalText)
                    }

                    override fun onError(error: Int) {
                        // 点了停止按钮后系统若报 CLIENT/NO_MATCH 且已有 partial 文本，兜底返回已识别句
                        val stopPromise = pendingSpeechStopPromise
                        val fallback = latestPartialSpeech.trim()
                        if (stopPromise != null && fallback.isNotEmpty()) {
                            finishSpeechResult(fallback)
                            return
                        }
                        val message = mapSpeechError(error)
                        destroySpeechInternal()
                        if (stopPromise != null) {
                            stopPromise.resolve(
                                Arguments.createMap().apply {
                                    putString("text", fallback)
                                },
                            )
                        }
                        emitSpeech("error", text = null, code = error, message = message)
                    }

                    override fun onEvent(eventType: Int, params: Bundle?) {}
                })

                val lang = localeTag?.trim()?.takeIf { it.isNotEmpty() } ?: Locale.getDefault().toLanguageTag()
                val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
                    putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                    putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                    putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
                }
                recognizer.startListening(intent)
                promise.resolve(true)
            } catch (t: Throwable) {
                destroySpeechInternal()
                promise.reject("speech_start_failed", t.message ?: "启动系统语音识别失败", t)
            }
        }
    }

    fun stopSpeechRecognition(promise: Promise) {
        mainHandler.post {
            val recognizer = speechRecognizer
            if (!speechListening || recognizer == null) {
                val text = latestPartialSpeech.trim()
                destroySpeechInternal()
                promise.resolve(Arguments.createMap().apply { putString("text", text) })
                return@post
            }
            pendingSpeechStopPromise?.resolve(
                Arguments.createMap().apply { putString("text", latestPartialSpeech.trim()) },
            )
            pendingSpeechStopPromise = promise
            speechStopTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
            val timeout = Runnable {
                finishSpeechResult(latestPartialSpeech.trim())
            }
            speechStopTimeoutRunnable = timeout
            mainHandler.postDelayed(timeout, 2_200L)
            runCatching { recognizer.stopListening() }.onFailure {
                finishSpeechResult(latestPartialSpeech.trim())
            }
        }
    }

    fun cancelSpeechRecognition(promise: Promise) {
        mainHandler.post {
            destroySpeechInternal()
            promise.resolve(true)
        }
    }

    private fun finishSpeechResult(finalText: String) {
        val stopPromise = pendingSpeechStopPromise
        destroySpeechInternal()
        if (stopPromise != null) {
            stopPromise.resolve(Arguments.createMap().apply { putString("text", finalText) })
        } else {
            emitSpeech("result", text = finalText)
        }
    }

    private fun destroySpeechInternal() {
        speechListening = false
        speechStopTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        speechStopTimeoutRunnable = null
        pendingSpeechStopPromise = null
        val recognizer = speechRecognizer
        speechRecognizer = null
        if (recognizer != null) {
            runCatching { recognizer.cancel() }
            runCatching { recognizer.destroy() }
        }
    }

    private fun emitSpeech(
        type: String,
        text: String? = null,
        code: Int? = null,
        message: String? = null,
    ) {
        val map = Arguments.createMap().apply {
            putString("type", type)
            if (text != null) putString("text", text)
            if (code != null) putInt("code", code)
            if (message != null) putString("message", message)
        }
        onSpeechEvent(map)
    }

    private fun mapSpeechError(code: Int): String = when (code) {
        SpeechRecognizer.ERROR_AUDIO -> "麦克风采集失败，请检查设备权限"
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "需要麦克风权限才能语音输入"
        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "系统语音服务网络超时"
        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "没听清刚才的话，请再试一次"
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "系统语音识别正忙，请稍后重试"
        else -> "语音识别未完成（$code）"
    }

    fun hasRecordPermission(): Boolean =
        context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    fun startRecord(promise: Promise) {
        if (!hasRecordPermission()) {
            promise.reject("permission_denied", "没有麦克风录音权限")
            return
        }
        if (recording.get()) {
            promise.reject("already_recording", "正在录音中")
            return
        }
        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        if (minBuf <= 0) {
            promise.reject("audio_init_failed", "设备不支持 16kHz 录音")
            return
        }
        val bufSize = maxOf(minBuf * 2, 4096)
        val outDir = File(context.cacheDir, "asr").apply { mkdirs() }
        // 清理历史录音临时文件，避免每次语音识别在 cacheDir/asr 永久堆积
        runCatching {
            val now = System.currentTimeMillis()
            outDir.listFiles()?.forEach { old ->
                if (old.isFile && now - old.lastModified() > 2 * 60 * 1000L) {
                    old.delete()
                }
            }
        }
        val outFile = File(outDir, "rec-${System.currentTimeMillis()}.wav")
        val ar = try {
            AudioRecord(
                MediaRecorder.AudioSource.MIC,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufSize,
            )
        } catch (t: Throwable) {
            promise.reject("audio_init_failed", t.message ?: "初始化录音失败", t)
            return
        }
        if (ar.state != AudioRecord.STATE_INITIALIZED) {
            runCatching { ar.release() }
            promise.reject("audio_init_failed", "录音器未就绪")
            return
        }

        recorder = ar
        recordFile = outFile
        dataBytesWritten = 0
        recordStartMs = System.currentTimeMillis()
        recording.set(true)

        val thread = Thread({
            var raf: RandomAccessFile? = null
            try {
                raf = RandomAccessFile(outFile, "rw")
                raf.write(ByteArray(44)) // WAV header 占位
                ar.startRecording()
                val buf = ByteArray(bufSize)
                var lastAmpAt = 0L
                while (recording.get()) {
                    if (System.currentTimeMillis() - recordStartMs >= MAX_DURATION_MS) break
                    if (dataBytesWritten >= MAX_BYTES) break
                    val read = ar.read(buf, 0, minOf(buf.size, MAX_BYTES - dataBytesWritten))
                    if (read > 0) {
                        raf.write(buf, 0, read)
                        dataBytesWritten += read
                        val nowMs = System.currentTimeMillis()
                        if (nowMs - lastAmpAt >= 48L) {
                            lastAmpAt = nowMs
                            val samples = read / 2
                            if (samples > 0) {
                                var sumSq = 0.0
                                var idx = 0
                                while (idx + 1 < read) {
                                    val lo = buf[idx].toInt() and 0xFF
                                    val hi = buf[idx + 1].toInt()
                                    val sample = (hi shl 8) or lo
                                    sumSq += sample.toDouble() * sample.toDouble()
                                    idx += 2
                                }
                                val rms = sqrt(sumSq / samples) / 32768.0
                                val level = (rms * 4.8).coerceIn(0.0, 1.0).pow(0.65).toFloat()
                                onAudioAmplitude(level)
                            }
                        }
                    }
                }
            } catch (t: Throwable) {
                Log.w(TAG, "record loop error: ${t.message}")
            } finally {
                recording.set(false)
                onAudioAmplitude(0f)
                runCatching { ar.stop() }
                runCatching { ar.release() }
                runCatching {
                    if (raf != null) {
                        writeWavHeader(raf, dataBytesWritten)
                        raf.close()
                    }
                }
            }
        }, "dsh-audio-rec")
        recordThread = thread
        thread.start()
        promise.resolve(true)
    }

    fun cancelRecord(promise: Promise) {
        val thread = recordThread
        val file = recordFile
        recording.set(false)
        Thread({
            runCatching { thread?.join(1_500) }
            recordThread = null
            recorder = null
            recordFile = null
            dataBytesWritten = 0
            runCatching { file?.delete() }
            onAudioAmplitude(0f)
            promise.resolve(true)
        }, "dsh-audio-cancel").start()
    }

    fun stopRecord(promise: Promise) {
        val thread = recordThread
        val file = recordFile
        if (!recording.get() && thread == null) {
            promise.resolve(null)
            return
        }
        recording.set(false)
        Thread({
            runCatching { thread?.join(2_000) }
            recordThread = null
            recorder = null
            val durationMs = maxOf(0L, System.currentTimeMillis() - recordStartMs)
            if (file == null || !file.exists() || dataBytesWritten <= 0) {
                runCatching { file?.delete() }
                promise.resolve(null)
                return@Thread
            }
            val map: WritableMap = Arguments.createMap().apply {
                putString("path", file.absolutePath)
                putString("uri", Uri.fromFile(file).toString())
                putInt("bytes", file.length().toInt())
                putInt("durationMs", durationMs.toInt())
            }
            promise.resolve(map)
        }, "dsh-audio-stop").start()
    }

    fun playFile(pathOrUri: String, promise: Promise) {
        stopPlaybackInternal(notify = false)
        val file = if (pathOrUri.startsWith("file://")) {
            File(Uri.parse(pathOrUri).path ?: "")
        } else {
            File(pathOrUri)
        }
        if (!file.exists() || file.length() <= 0L) {
            promise.reject("not_found", "音频文件不存在或为空")
            return
        }
        val wavInfo = runCatching { inspectAndRepairWavFile(file) }.getOrNull()
        var mp: MediaPlayer? = null
        try {
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
            mp = MediaPlayer().apply {
                setAudioAttributes(attrs)
                FileInputStream(file).use { fis ->
                    setDataSource(fis.fd)
                }
                setOnCompletionListener {
                    stopPlaybackInternal(notify = true)
                }
                setOnErrorListener { _, _, _ ->
                    stopPlaybackInternal(notify = true)
                    true
                }
                prepare()
                start()
            }
            player = mp
            promise.resolve(true)
        } catch (t: Throwable) {
            runCatching { mp?.release() }
            stopPlaybackInternal(notify = false)
            Log.w(TAG, "MediaPlayer failed (${t.message}), trying AudioTrack fallback wav=$wavInfo")
            if (wavInfo != null && playWavWithAudioTrack(file, wavInfo)) {
                promise.resolve(true)
                return
            }
            val detail = t.message?.takeIf { it.isNotBlank() } ?: "无法解码该音频"
            promise.reject("play_failed", "音频播放失败（$detail）", t)
        }
    }

    fun stopPlayback(promise: Promise) {
        ttsStreamEpoch.incrementAndGet()
        val conn = activeTtsConn
        activeTtsConn = null
        runCatching { conn?.disconnect() }
        stopPlaybackInternal(notify = false)
        promise.resolve(true)
    }

    private fun emitPlaybackState(state: String, turnId: String) {
        onPlaybackState(
            Arguments.createMap().apply {
                putString("state", state)
                putString("turnId", turnId)
            },
        )
    }

    /**
     * 原生 RFC-7578 multipart/form-data 音频上传（用于 DeepSeek /v1/tools/asr 与 OpenAI 兼容 /audio/transcriptions）。
     * 直接在后台线程流式读取本地 WAV 文件，绕开 React Native 0.88 FormDataPart 实现异常。
     */
    fun uploadAudioMultipart(
        endpoint: String,
        authHeader: String?,
        fileUri: String,
        fileName: String,
        mimeType: String,
        model: String?,
        timeoutMs: Int,
        promise: Promise,
    ) {
        val file = if (fileUri.startsWith("file://")) {
            File(Uri.parse(fileUri).path ?: "")
        } else {
            File(fileUri)
        }
        if (!file.exists() || !file.isFile) {
            promise.reject("not_found", "录音文件不存在，无法上传识别")
            return
        }
        if (file.length() > 8L * 1024L * 1024L) {
            promise.reject("too_large", "录音超过 8 MiB 上限")
            return
        }

        Thread({
            var conn: HttpURLConnection? = null
            try {
                val boundary = "----DshPalmAsr${UUID.randomUUID().toString().replace("-", "")}"
                val safeName = fileName.replace("\"", "").ifBlank { "recording.wav" }
                val safeMime = mimeType.ifBlank { "audio/wav" }
                val timeout = timeoutMs.coerceIn(5_000, 120_000)

                val fileHeader = buildString {
                    append("--").append(boundary).append("\r\n")
                    append("Content-Disposition: form-data; name=\"file\"; filename=\"").append(safeName).append("\"\r\n")
                    append("Content-Type: ").append(safeMime).append("\r\n\r\n")
                }.toByteArray(Charsets.UTF_8)

                val modelPart = if (!model.isNullOrBlank()) {
                    buildString {
                        append("\r\n--").append(boundary).append("\r\n")
                        append("Content-Disposition: form-data; name=\"model\"\r\n\r\n")
                        append(model.trim())
                    }.toByteArray(Charsets.UTF_8)
                } else {
                    ByteArray(0)
                }

                val closing = "\r\n--$boundary--\r\n".toByteArray(Charsets.UTF_8)
                val totalLength = fileHeader.size.toLong() + file.length() + modelPart.size.toLong() + closing.size.toLong()

                conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    doOutput = true
                    doInput = true
                    useCaches = false
                    connectTimeout = minOf(timeout, 15_000)
                    readTimeout = timeout
                    setFixedLengthStreamingMode(totalLength)
                    setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
                    setRequestProperty("Accept", "application/json")
                    if (!authHeader.isNullOrBlank()) {
                        setRequestProperty("Authorization", authHeader)
                    }
                }

                BufferedOutputStream(conn.outputStream).use { out ->
                    out.write(fileHeader)
                    FileInputStream(file).use { input ->
                        val buf = ByteArray(16 * 1024)
                        while (true) {
                            val read = input.read(buf)
                            if (read <= 0) break
                            out.write(buf, 0, read)
                        }
                    }
                    if (modelPart.isNotEmpty()) out.write(modelPart)
                    out.write(closing)
                    out.flush()
                }

                val status = conn.responseCode
                val stream = if (status in 200..299) conn.inputStream else conn.errorStream
                val raw = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
                if (status !in 200..299) {
                    val detail = extractApiErrorDetail(raw)
                    promise.reject("asr_http_$status", "语音识别失败（HTTP $status）：$detail")
                    return@Thread
                }
                promise.resolve(raw)
            } catch (t: Throwable) {
                Log.w(TAG, "uploadAudioMultipart failed: ${t.message}")
                promise.reject("asr_network_error", t.message ?: "语音识别网络请求失败", t)
            } finally {
                runCatching { conn?.disconnect() }
            }
        }, "dsh-audio-asr").start()
    }

    /**
     * 原生 DeepSeek /v1/tools/tts 请求：将返回的 WAV 音频直接流式落盘到 cache/tts 目录，
     * 避免 React Native fetch arrayBuffer() 二进制解码异常。
     */
    fun synthesizeTtsToFile(
        endpoint: String,
        authHeader: String?,
        text: String,
        voiceId: String,
        format: String,
        turnId: String,
        timeoutMs: Int,
        promise: Promise,
    ) {
        Thread({
            var conn: HttpURLConnection? = null
            try {
                val timeout = timeoutMs.coerceIn(5_000, 120_000)
                val payload = JSONObject().apply {
                    put("text", text)
                    put("voice_id", voiceId.ifBlank { "stella" })
                    put("format", format.ifBlank { "wav" })
                    put("filter_markdown", true)
                }.toString().toByteArray(Charsets.UTF_8)

                conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    doOutput = true
                    doInput = true
                    useCaches = false
                    connectTimeout = minOf(timeout, 15_000)
                    readTimeout = timeout
                    setFixedLengthStreamingMode(payload.size)
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                    if (!authHeader.isNullOrBlank()) {
                        setRequestProperty("Authorization", authHeader)
                    }
                }
                activeTtsConn = conn

                conn.outputStream.use { out ->
                    out.write(payload)
                    out.flush()
                }

                val status = conn.responseCode
                if (status !in 200..299) {
                    val raw = conn.errorStream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
                    val detail = extractApiErrorDetail(raw)
                    promise.reject("tts_http_$status", "语音合成失败（HTTP $status）：$detail")
                    return@Thread
                }

                val contentType = conn.contentType.orEmpty()
                val dir = File(context.cacheDir, "tts").apply { mkdirs() }
                pruneOldTtsCache(dir)
                val safeId = turnId.replace(Regex("[^a-zA-Z0-9_-]"), "_").take(48).ifBlank { "turn" }
                val outFile = File(dir, "$safeId-${System.currentTimeMillis()}.wav")
                var totalBytes = 0L
                conn.inputStream.use { input ->
                    FileOutputStream(outFile).use { output ->
                        val buf = ByteArray(16 * 1024)
                        while (true) {
                            val read = input.read(buf)
                            if (read <= 0) break
                            output.write(buf, 0, read)
                            totalBytes += read
                        }
                    }
                }
                if (totalBytes <= 44L) {
                    runCatching { outFile.delete() }
                    promise.reject("tts_empty", "语音合成返回音频为空")
                    return@Thread
                }

                val head = ByteArray(minOf(totalBytes, 64L).toInt())
                FileInputStream(outFile).use { it.read(head) }
                val headTrim = String(head, Charsets.UTF_8).trimStart()
                if (
                    contentType.contains("application/json", ignoreCase = true) ||
                    headTrim.startsWith("{") ||
                    headTrim.startsWith("<!DOCTYPE", ignoreCase = true) ||
                    headTrim.startsWith("<html", ignoreCase = true)
                ) {
                    val errRaw = runCatching { outFile.readText(Charsets.UTF_8).take(512) }.getOrDefault(headTrim)
                    runCatching { outFile.delete() }
                    val detail = extractApiErrorDetail(errRaw)
                    promise.reject("tts_invalid_body", "语音合成返回异常内容：$detail")
                    return@Thread
                }

                val isRiff = head.size >= 12 &&
                    head[0] == 'R'.code.toByte() &&
                    head[1] == 'I'.code.toByte() &&
                    head[2] == 'F'.code.toByte() &&
                    head[3] == 'F'.code.toByte() &&
                    head[8] == 'W'.code.toByte() &&
                    head[9] == 'A'.code.toByte() &&
                    head[10] == 'V'.code.toByte() &&
                    head[11] == 'E'.code.toByte()

                val wavInfo = if (isRiff) {
                    runCatching { inspectAndRepairWavFile(outFile) }.getOrNull()
                } else if (
                    format.equals("pcm", ignoreCase = true) ||
                    contentType.contains("audio/pcm", ignoreCase = true)
                ) {
                    wrapRawPcmAsWav(outFile, sampleRate = 24_000)
                    runCatching { inspectAndRepairWavFile(outFile) }.getOrNull()
                } else {
                    null
                }

                Log.i(TAG, "synthesizeTtsToFile ok bytes=${outFile.length()} ct=$contentType wav=$wavInfo")
                promise.resolve(Uri.fromFile(outFile).toString())
            } catch (t: Throwable) {
                Log.w(TAG, "synthesizeTtsToFile failed: ${t.message}")
                promise.reject("tts_network_error", t.message ?: "语音合成网络请求失败", t)
            } finally {
                if (activeTtsConn === conn) activeTtsConn = null
                runCatching { conn?.disconnect() }
            }
        }, "dsh-audio-tts").start()
    }

    /**
     * 低延迟流式 DeepSeek TTS：
     *  - 若本地已有同一文本+音色的 WAV 缓存，0ms 直接秒播；
     *  - 否则以 `format: "pcm"` + `filter_markdown: true` 发起流式请求，收到首包（约 4KB / 80ms 音频）
     *    立刻启动 24kHz 16-bit 单声道 AudioTrack(MODE_STREAM) 边下边播，同时在后台落盘 WAV 缓存供二次秒播。
     *  - 仅在真正开始出声时向 JS 派发 `dshPalmAudioPlaybackState(playing)`，彻底消除“长时间无声却显示播放中”的割裂感。
     */
    fun streamTtsAndPlay(
        endpoint: String,
        authHeader: String?,
        text: String,
        voiceId: String,
        turnId: String,
        cacheKey: String,
        timeoutMs: Int,
        promise: Promise,
    ) {
        val myEpoch = ttsStreamEpoch.incrementAndGet()
        val prevConn = activeTtsConn
        activeTtsConn = null
        runCatching { prevConn?.disconnect() }
        stopPlaybackInternal(notify = false)

        Thread({
            var conn: HttpURLConnection? = null
            var promiseSettled = false
            var tmpPcmFile: File? = null
            var tmpOut: BufferedOutputStream? = null
            var track: AudioTrack? = null
            var totalPcmBytes = 0L
            var completedNaturally = false

            fun resolveOnce(value: Boolean) {
                if (!promiseSettled) {
                    promiseSettled = true
                    promise.resolve(value)
                }
            }

            fun rejectOnce(code: String, message: String, cause: Throwable? = null) {
                if (!promiseSettled) {
                    promiseSettled = true
                    if (cause != null) promise.reject(code, message, cause)
                    else promise.reject(code, message)
                }
            }

            try {
                val dir = File(context.cacheDir, "tts").apply { mkdirs() }
                val safeCacheKey = cacheKey.replace(Regex("[^a-zA-Z0-9_-]"), "_").take(64).ifBlank { "tts" }
                val cachedWav = File(dir, "tts_$safeCacheKey.wav")
                if (cachedWav.exists() && cachedWav.length() > 44L) {
                    val wavInfo = runCatching { inspectAndRepairWavFile(cachedWav) }.getOrNull()
                    if (wavInfo != null && ttsStreamEpoch.get() == myEpoch) {
                        cachedWav.setLastModified(System.currentTimeMillis())
                        if (playWavWithAudioTrack(cachedWav, wavInfo)) {
                            Log.i(TAG, "streamTtsAndPlay cache hit key=$safeCacheKey bytes=${cachedWav.length()}")
                            emitPlaybackState("playing", turnId)
                            resolveOnce(true)
                            return@Thread
                        }
                    }
                }

                if (ttsStreamEpoch.get() != myEpoch) {
                    resolveOnce(false)
                    return@Thread
                }

                val timeout = timeoutMs.coerceIn(5_000, 120_000)
                val payload = JSONObject().apply {
                    put("text", text)
                    put("voice_id", voiceId.ifBlank { "stella" })
                    put("format", "pcm")
                    put("filter_markdown", true)
                }.toString().toByteArray(Charsets.UTF_8)

                conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    doOutput = true
                    doInput = true
                    useCaches = false
                    connectTimeout = minOf(timeout, 15_000)
                    readTimeout = timeout
                    setFixedLengthStreamingMode(payload.size)
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                    if (!authHeader.isNullOrBlank()) {
                        setRequestProperty("Authorization", authHeader)
                    }
                }
                activeTtsConn = conn

                conn.outputStream.use { out ->
                    out.write(payload)
                    out.flush()
                }

                if (ttsStreamEpoch.get() != myEpoch) {
                    resolveOnce(false)
                    return@Thread
                }

                val status = conn.responseCode
                if (status !in 200..299) {
                    val raw = conn.errorStream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
                    val detail = extractApiErrorDetail(raw)
                    rejectOnce("tts_http_$status", "语音合成失败（HTTP $status）：$detail")
                    return@Thread
                }

                val contentType = conn.contentType.orEmpty()
                if (
                    contentType.contains("application/json", ignoreCase = true) ||
                    contentType.contains("text/html", ignoreCase = true)
                ) {
                    val raw = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText().take(512) }
                    val detail = extractApiErrorDetail(raw)
                    rejectOnce("tts_invalid_body", "语音合成返回异常内容：$detail")
                    return@Thread
                }

                val minBuf = AudioTrack.getMinBufferSize(
                    TTS_PCM_SAMPLE_RATE,
                    AudioFormat.CHANNEL_OUT_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                )
                if (minBuf <= 0) {
                    rejectOnce("tts_track_init", "设备音频输出通道不可用")
                    return@Thread
                }

                val prebufferTarget = 4096
                val prebuffer = ByteArray(prebufferTarget * 2)
                var preLen = 0
                val readBuf = ByteArray(4096)

                conn.inputStream.use { input ->
                    // 先攒齐首包（约 4KB / ~85ms 音频，或极短句子的全部音频），验证不是错误 JSON 后立刻开播
                    while (preLen < prebufferTarget && ttsStreamEpoch.get() == myEpoch) {
                        val n = input.read(prebuffer, preLen, prebuffer.size - preLen)
                        if (n <= 0) break
                        preLen += n
                    }

                    if (ttsStreamEpoch.get() != myEpoch) {
                        resolveOnce(false)
                        return@Thread
                    }
                    if (preLen <= 0) {
                        rejectOnce("tts_empty", "语音合成返回音频为空")
                        return@Thread
                    }

                    val headTrim = String(prebuffer, 0, minOf(preLen, 64), Charsets.UTF_8).trimStart()
                    if (
                        headTrim.startsWith("{") ||
                        headTrim.startsWith("<!DOCTYPE", ignoreCase = true) ||
                        headTrim.startsWith("<html", ignoreCase = true)
                    ) {
                        val rest = runCatching { input.bufferedReader(Charsets.UTF_8).readText().take(512) }.getOrDefault("")
                        val detail = extractApiErrorDetail(headTrim + rest)
                        rejectOnce("tts_invalid_body", "语音合成返回异常内容：$detail")
                        return@Thread
                    }

                    // 若服务端忽略 format=pcm 仍返回了 RIFF/WAVE 头，跳过 WAV 头直接播内部 PCM
                    var startOffset = 0
                    if (
                        preLen >= 44 &&
                        prebuffer[0] == 'R'.code.toByte() &&
                        prebuffer[1] == 'I'.code.toByte() &&
                        prebuffer[2] == 'F'.code.toByte() &&
                        prebuffer[3] == 'F'.code.toByte() &&
                        prebuffer[8] == 'W'.code.toByte() &&
                        prebuffer[9] == 'A'.code.toByte() &&
                        prebuffer[10] == 'V'.code.toByte() &&
                        prebuffer[11] == 'E'.code.toByte()
                    ) {
                        startOffset = 44
                    }

                    val builtTrack = AudioTrack.Builder()
                        .setAudioAttributes(
                            AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_MEDIA)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build(),
                        )
                        .setAudioFormat(
                            AudioFormat.Builder()
                                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                                .setSampleRate(TTS_PCM_SAMPLE_RATE)
                                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                                .build(),
                        )
                        .setBufferSizeInBytes(maxOf(minBuf * 2, 16 * 1024))
                        .setTransferMode(AudioTrack.MODE_STREAM)
                        .build()

                    track = builtTrack
                    pcmTrack = builtTrack
                    pcmPlayThread = Thread.currentThread()
                    pcmPlaying.set(true)
                    builtTrack.play()

                    // 真正开始出声，立刻通知 JS 将按钮从「加载中…」切为「停止」
                    emitPlaybackState("playing", turnId)
                    resolveOnce(true)

                    tmpPcmFile = File(dir, "tts_${safeCacheKey}_${myEpoch}.pcm.tmp")
                    tmpOut = runCatching { BufferedOutputStream(FileOutputStream(tmpPcmFile!!), 16 * 1024) }.getOrNull()

                    var carryByte = 0.toByte()
                    var hasCarry = false

                    fun writePcmChunk(src: ByteArray, offset: Int, length: Int) {
                        if (length <= 0) return
                        val chunk: ByteArray
                        val total: Int
                        if (hasCarry) {
                            chunk = ByteArray(length + 1)
                            chunk[0] = carryByte
                            System.arraycopy(src, offset, chunk, 1, length)
                            total = length + 1
                            hasCarry = false
                        } else {
                            chunk = if (offset == 0 && length == src.size) src else src.copyOfRange(offset, offset + length)
                            total = length
                        }
                        val usable = total - (total and 1)
                        if (total and 1 == 1) {
                            carryByte = chunk[total - 1]
                            hasCarry = true
                        }
                        if (usable > 0) {
                            val written = builtTrack.write(chunk, 0, usable, AudioTrack.WRITE_BLOCKING)
                            if (written > 0) {
                                totalPcmBytes += written
                                runCatching { tmpOut?.write(chunk, 0, written) }
                            }
                        }
                    }

                    writePcmChunk(prebuffer, startOffset, preLen - startOffset)

                    while (pcmPlaying.get() && ttsStreamEpoch.get() == myEpoch) {
                        val n = input.read(readBuf)
                        if (n <= 0) break
                        writePcmChunk(readBuf, 0, n)
                    }

                    completedNaturally = pcmPlaying.get() && ttsStreamEpoch.get() == myEpoch && totalPcmBytes > 0L
                }

                runCatching { tmpOut?.flush() }
                runCatching { tmpOut?.close() }
                tmpOut = null

                if (completedNaturally && tmpPcmFile != null && totalPcmBytes > 0L) {
                    val finishedTmp = tmpPcmFile!!
                    runCatching {
                        wrapRawPcmAsWav(finishedTmp, sampleRate = TTS_PCM_SAMPLE_RATE)
                        if (cachedWav.exists()) cachedWav.delete()
                        if (!finishedTmp.renameTo(cachedWav)) {
                            finishedTmp.copyTo(cachedWav, overwrite = true)
                            finishedTmp.delete()
                        }
                        pruneOldTtsCache(dir)
                    }
                    tmpPcmFile = null
                }

                if (completedNaturally && track != null) {
                    // MODE_STREAM 下调用 stop() 让 AudioTrack 播放完环形缓冲区剩余尾音，避免截断最后几个字
                    runCatching { track!!.stop() }
                    val totalFrames = (totalPcmBytes / 2L).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
                    val drainDeadline = System.currentTimeMillis() + 2_500L
                    while (
                        pcmPlaying.get() &&
                        ttsStreamEpoch.get() == myEpoch &&
                        System.currentTimeMillis() < drainDeadline
                    ) {
                        val headPos = runCatching { track!!.playbackHeadPosition }.getOrDefault(totalFrames)
                        if (headPos >= totalFrames - 240) break
                        try {
                            Thread.sleep(30L)
                        } catch (_: InterruptedException) {
                            break
                        }
                    }
                    Log.i(TAG, "streamTtsAndPlay finished naturally bytes=$totalPcmBytes key=$safeCacheKey")
                }
            } catch (t: Throwable) {
                if (ttsStreamEpoch.get() == myEpoch) {
                    Log.w(TAG, "streamTtsAndPlay failed: ${t.message}")
                    rejectOnce("tts_network_error", t.message ?: "语音合成网络请求失败", t)
                } else {
                    resolveOnce(false)
                }
            } finally {
                runCatching { tmpOut?.close() }
                runCatching { tmpPcmFile?.delete() }
                if (activeTtsConn === conn) activeTtsConn = null
                runCatching { conn?.disconnect() }
                if (track != null && pcmTrack === track) {
                    pcmPlaying.set(false)
                    pcmTrack = null
                    if (pcmPlayThread === Thread.currentThread()) pcmPlayThread = null
                    runCatching { track!!.release() }
                }
                if (completedNaturally && ttsStreamEpoch.get() == myEpoch) {
                    emitPlaybackState("ended", turnId)
                    onPlaybackDone()
                } else if (!promiseSettled) {
                    resolveOnce(false)
                }
            }
        }, "dsh-audio-tts-stream").start()
    }

    private fun extractApiErrorDetail(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return "服务返回空错误"
        return runCatching {
            val obj = JSONObject(trimmed)
            val errObj = obj.optJSONObject("error")
            errObj?.optString("message")?.takeIf { it.isNotBlank() }
                ?: obj.optString("message").takeIf { it.isNotBlank() }
                ?: trimmed.take(200)
        }.getOrDefault(trimmed.take(200))
    }

    fun release() {
        ttsStreamEpoch.incrementAndGet()
        recording.set(false)
        runCatching { recordThread?.join(500) }
        recordThread = null
        recorder = null
        val conn = activeTtsConn
        activeTtsConn = null
        runCatching { conn?.disconnect() }
        mainHandler.post { destroySpeechInternal() }
        stopPlaybackInternal(notify = false)
    }

    private fun stopPlaybackInternal(notify: Boolean) {
        val current = player
        player = null
        if (current != null) {
            runCatching {
                if (current.isPlaying) current.stop()
            }
            runCatching { current.release() }
        }
        pcmPlaying.set(false)
        val track = pcmTrack
        pcmTrack = null
        if (track != null) {
            runCatching { track.pause() }
            runCatching { track.flush() }
            runCatching { track.stop() }
            runCatching { track.release() }
        }
        val playThread = pcmPlayThread
        pcmPlayThread = null
        if (playThread != null && playThread !== Thread.currentThread()) {
            runCatching { playThread.interrupt() }
        }
        if (notify) onPlaybackDone()
    }

    /**
     * 解析 WAV 头并原地修复流式占位长度（如 0xFFFFFFFF / 0x7FFFFFFF / 0）。
     * 逐 chunk 扫描以兼容扩展 fmt 与 LIST / fact / JUNK 等前置元数据块。
     */
    private fun inspectAndRepairWavFile(file: File): WavInfo? {
        val fileLen = file.length()
        if (fileLen < 44L) return null
        val scanLen = minOf(fileLen, 8192L).toInt()
        val head = ByteArray(scanLen)
        RandomAccessFile(file, "rw").use { raf ->
            val read = raf.read(head)
            if (read < 44) return null
            if (
                head[0] != 'R'.code.toByte() ||
                head[1] != 'I'.code.toByte() ||
                head[2] != 'F'.code.toByte() ||
                head[3] != 'F'.code.toByte() ||
                head[8] != 'W'.code.toByte() ||
                head[9] != 'A'.code.toByte() ||
                head[10] != 'V'.code.toByte() ||
                head[11] != 'E'.code.toByte()
            ) {
                return null
            }

            var audioFormat = 1
            var channels = 1
            var sampleRate = 24_000
            var bitsPerSample = 16
            var dataSizeOffset = -1L
            var dataPayloadOffset = -1L
            var declaredDataSize = 0L

            var offset = 12
            while (offset + 8 <= read) {
                val id = String(head, offset, 4, Charsets.US_ASCII)
                val chunkSize = readUInt32LE(head, offset + 4)
                if (id == "fmt " && offset + 24 <= read && chunkSize >= 16L) {
                    audioFormat = readUInt16LE(head, offset + 8)
                    channels = readUInt16LE(head, offset + 10)
                    sampleRate = readUInt32LE(head, offset + 12).toInt()
                    bitsPerSample = readUInt16LE(head, offset + 22)
                } else if (id == "data") {
                    dataSizeOffset = (offset + 4).toLong()
                    dataPayloadOffset = (offset + 8).toLong()
                    declaredDataSize = chunkSize
                    break
                }
                if (chunkSize == 0xFFFFFFFFL || chunkSize == 0x7FFFFFFFL || chunkSize > fileLen) {
                    break
                }
                val step = 8L + chunkSize + (chunkSize and 1L)
                if (step <= 8L || offset + step > Int.MAX_VALUE) break
                offset += step.toInt()
            }

            if (dataSizeOffset < 0L || dataPayloadOffset < 0L || fileLen < dataPayloadOffset) {
                return null
            }

            val declaredRiffSize = readUInt32LE(head, 4)
            val expectedRiffSize = (fileLen - 8L).coerceAtLeast(0L).coerceAtMost(0xFFFFFFFEL)
            val expectedDataSize = (fileLen - dataPayloadOffset).coerceAtLeast(0L).coerceAtMost(0xFFFFFFFEL)
            val riffBad = declaredRiffSize == 0L ||
                declaredRiffSize == 0xFFFFFFFFL ||
                declaredRiffSize == 0x7FFFFFFFL ||
                declaredRiffSize != expectedRiffSize
            val dataBad = declaredDataSize == 0L ||
                declaredDataSize == 0xFFFFFFFFL ||
                declaredDataSize == 0x7FFFFFFFL ||
                declaredDataSize != expectedDataSize

            var patched = false
            if (riffBad || dataBad) {
                val lenBuf = ByteArray(4)
                writeIntLE(lenBuf, 0, expectedRiffSize.toInt())
                raf.seek(4L)
                raf.write(lenBuf)
                writeIntLE(lenBuf, 0, expectedDataSize.toInt())
                raf.seek(dataSizeOffset)
                raf.write(lenBuf)
                patched = true
            }

            return WavInfo(
                audioFormat = audioFormat,
                channels = channels,
                sampleRate = sampleRate,
                bitsPerSample = bitsPerSample,
                dataOffset = dataPayloadOffset,
                dataLength = expectedDataSize,
                patched = patched,
            )
        }
    }

    /** 若服务端返回裸 PCM，补齐标准 44 字节 RIFF WAV 头 */
    private fun wrapRawPcmAsWav(file: File, sampleRate: Int = 24_000) {
        val pcmLen = file.length()
        if (pcmLen <= 0L || pcmLen > Int.MAX_VALUE - 44L) return
        val tmp = File(file.parentFile, "${file.name}.wrap")
        try {
            RandomAccessFile(tmp, "rw").use { raf ->
                raf.write(ByteArray(44))
                FileInputStream(file).use { input ->
                    val buf = ByteArray(16 * 1024)
                    while (true) {
                        val read = input.read(buf)
                        if (read <= 0) break
                        raf.write(buf, 0, read)
                    }
                }
                writeWavHeaderWithRate(raf, pcmLen.toInt(), sampleRate)
            }
            if (file.delete()) {
                tmp.renameTo(file)
            } else {
                tmp.copyTo(file, overwrite = true)
                tmp.delete()
            }
        } catch (t: Throwable) {
            runCatching { tmp.delete() }
            Log.w(TAG, "wrapRawPcmAsWav failed: ${t.message}")
        }
    }

    /** MediaPlayer.prepare 失败时的 AudioTrack PCM 直出兜底播放 */
    private fun playWavWithAudioTrack(file: File, info: WavInfo): Boolean {
        val isPcm = info.audioFormat == 1
        val isFloat = info.audioFormat == 3 && info.bitsPerSample == 32
        if (!isPcm && !isFloat) return false
        if (info.sampleRate !in 8_000..96_000) return false
        val channelMask = when (info.channels) {
            1 -> AudioFormat.CHANNEL_OUT_MONO
            2 -> AudioFormat.CHANNEL_OUT_STEREO
            else -> return false
        }
        val encoding = when {
            isFloat -> AudioFormat.ENCODING_PCM_FLOAT
            info.bitsPerSample == 8 -> AudioFormat.ENCODING_PCM_8BIT
            info.bitsPerSample == 16 || info.bitsPerSample == 24 || info.bitsPerSample == 32 ->
                AudioFormat.ENCODING_PCM_16BIT
            else -> return false
        }
        val minBuf = AudioTrack.getMinBufferSize(info.sampleRate, channelMask, encoding)
        if (minBuf <= 0) return false

        val track = try {
            AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build(),
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setEncoding(encoding)
                        .setSampleRate(info.sampleRate)
                        .setChannelMask(channelMask)
                        .build(),
                )
                .setBufferSizeInBytes(maxOf(minBuf * 2, 16 * 1024))
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build()
        } catch (t: Throwable) {
            Log.w(TAG, "AudioTrack init failed: ${t.message}")
            return false
        }

        pcmTrack = track
        pcmPlaying.set(true)
        try {
            track.play()
        } catch (t: Throwable) {
            pcmPlaying.set(false)
            pcmTrack = null
            runCatching { track.release() }
            Log.w(TAG, "AudioTrack play failed: ${t.message}")
            return false
        }

        val thread = Thread({
            var completedNaturally = false
            try {
                FileInputStream(file).use { fis ->
                    var skipped = 0L
                    while (skipped < info.dataOffset) {
                        val s = fis.skip(info.dataOffset - skipped)
                        if (s <= 0L) break
                        skipped += s
                    }
                    var remaining = info.dataLength
                    // 12 KiB 缓冲区同时被 2/3/4/6/8/12 整除，保证单/双声道 8/16/24/32-bit 帧对齐
                    val frameBytes = maxOf(1, (info.bitsPerSample / 8) * info.channels)
                    val rawBuf = ByteArray(12 * 1024)
                    var carry = 0
                    while (pcmPlaying.get() && remaining > 0L) {
                        val space = rawBuf.size - carry
                        val want = minOf(space.toLong(), remaining).toInt()
                        if (want <= 0) break
                        val read = fis.read(rawBuf, carry, want)
                        if (read <= 0) break
                        remaining -= read
                        val total = carry + read
                        val usable = total - (total % frameBytes)
                        if (usable > 0) {
                            if (isFloat) {
                                val floats = usable / 4
                                val outFloat = FloatArray(floats)
                                var sIdx = 0
                                for (i in 0 until floats) {
                                    val bits = (rawBuf[sIdx].toInt() and 0xFF) or
                                        ((rawBuf[sIdx + 1].toInt() and 0xFF) shl 8) or
                                        ((rawBuf[sIdx + 2].toInt() and 0xFF) shl 16) or
                                        ((rawBuf[sIdx + 3].toInt() and 0xFF) shl 24)
                                    outFloat[i] = Float.fromBits(bits)
                                    sIdx += 4
                                }
                                track.write(outFloat, 0, floats, AudioTrack.WRITE_BLOCKING)
                            } else if (isPcm && info.bitsPerSample == 24) {
                                val samples = usable / 3
                                val out16 = ByteArray(samples * 2)
                                var sIdx = 0
                                var oIdx = 0
                                while (sIdx + 2 < usable) {
                                    out16[oIdx] = rawBuf[sIdx + 1]
                                    out16[oIdx + 1] = rawBuf[sIdx + 2]
                                    sIdx += 3
                                    oIdx += 2
                                }
                                if (oIdx > 0) track.write(out16, 0, oIdx)
                            } else if (isPcm && info.bitsPerSample == 32) {
                                val samples = usable / 4
                                val out16 = ByteArray(samples * 2)
                                var sIdx = 0
                                var oIdx = 0
                                while (sIdx + 3 < usable) {
                                    out16[oIdx] = rawBuf[sIdx + 2]
                                    out16[oIdx + 1] = rawBuf[sIdx + 3]
                                    sIdx += 4
                                    oIdx += 2
                                }
                                if (oIdx > 0) track.write(out16, 0, oIdx)
                            } else {
                                track.write(rawBuf, 0, usable)
                            }
                        }
                        carry = total - usable
                        if (carry > 0) {
                            System.arraycopy(rawBuf, usable, rawBuf, 0, carry)
                        }
                    }
                    completedNaturally = pcmPlaying.get()
                }
            } catch (t: Throwable) {
                Log.w(TAG, "AudioTrack stream error: ${t.message}")
            } finally {
                if (completedNaturally) {
                    stopPlaybackInternal(notify = true)
                }
            }
        }, "dsh-audio-pcm-play")
        pcmPlayThread = thread
        thread.start()
        return true
    }

    private fun pruneOldTtsCache(dir: File) {
        runCatching {
            val files = dir.listFiles()?.filter { it.isFile }?.sortedByDescending { it.lastModified() } ?: return
            val cutoff = System.currentTimeMillis() - 30 * 60 * 1000L
            files.forEachIndexed { index, f ->
                if (index >= 12 || f.lastModified() < cutoff) {
                    runCatching { f.delete() }
                }
            }
        }
    }

    private fun readUInt16LE(buf: ByteArray, offset: Int): Int {
        return (buf[offset].toInt() and 0xFF) or ((buf[offset + 1].toInt() and 0xFF) shl 8)
    }

    private fun readUInt32LE(buf: ByteArray, offset: Int): Long {
        return (buf[offset].toLong() and 0xFFL) or
            ((buf[offset + 1].toLong() and 0xFFL) shl 8) or
            ((buf[offset + 2].toLong() and 0xFFL) shl 16) or
            ((buf[offset + 3].toLong() and 0xFFL) shl 24)
    }

    private fun writeWavHeader(raf: RandomAccessFile, dataLen: Int) {
        writeWavHeaderWithRate(raf, dataLen, SAMPLE_RATE)
    }

    private fun writeWavHeaderWithRate(raf: RandomAccessFile, dataLen: Int, sampleRate: Int) {
        val totalLen = dataLen + 36
        val byteRate = sampleRate * 2
        val header = ByteArray(44)
        header[0] = 'R'.code.toByte()
        header[1] = 'I'.code.toByte()
        header[2] = 'F'.code.toByte()
        header[3] = 'F'.code.toByte()
        writeIntLE(header, 4, totalLen)
        header[8] = 'W'.code.toByte()
        header[9] = 'A'.code.toByte()
        header[10] = 'V'.code.toByte()
        header[11] = 'E'.code.toByte()
        header[12] = 'f'.code.toByte()
        header[13] = 'm'.code.toByte()
        header[14] = 't'.code.toByte()
        header[15] = ' '.code.toByte()
        writeIntLE(header, 16, 16)
        writeShortLE(header, 20, 1) // PCM
        writeShortLE(header, 22, 1) // Mono
        writeIntLE(header, 24, sampleRate)
        writeIntLE(header, 28, byteRate)
        writeShortLE(header, 32, 2) // Block align
        writeShortLE(header, 34, 16) // Bits per sample
        header[36] = 'd'.code.toByte()
        header[37] = 'a'.code.toByte()
        header[38] = 't'.code.toByte()
        header[39] = 'a'.code.toByte()
        writeIntLE(header, 40, dataLen)
        raf.seek(0)
        raf.write(header)
    }

    private fun writeIntLE(buf: ByteArray, offset: Int, value: Int) {
        buf[offset] = (value and 0xff).toByte()
        buf[offset + 1] = ((value ushr 8) and 0xff).toByte()
        buf[offset + 2] = ((value ushr 16) and 0xff).toByte()
        buf[offset + 3] = ((value ushr 24) and 0xff).toByte()
    }

    private fun writeShortLE(buf: ByteArray, offset: Int, value: Int) {
        buf[offset] = (value and 0xff).toByte()
        buf[offset + 1] = ((value ushr 8) and 0xff).toByte()
    }
}
