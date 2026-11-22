package cool.cnb.dshpalm.host

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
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
) {
    companion object {
        private const val TAG = "DshPalmAudio"
        private const val SAMPLE_RATE = 16_000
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
        if (!file.exists()) {
            promise.reject("not_found", "音频文件不存在")
            return
        }
        try {
            val mp = MediaPlayer().apply {
                setDataSource(file.absolutePath)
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
            stopPlaybackInternal(notify = false)
            promise.reject("play_failed", t.message ?: "音频播放失败", t)
        }
    }

    fun stopPlayback(promise: Promise) {
        stopPlaybackInternal(notify = false)
        promise.resolve(true)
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

                val dir = File(context.cacheDir, "tts").apply { mkdirs() }
                val safeId = turnId.replace(Regex("[^a-zA-Z0-9_-]"), "_").take(48).ifBlank { "turn" }
                val ext = if (format.equals("pcm", ignoreCase = true)) "pcm" else "wav"
                val outFile = File(dir, "$safeId-${System.currentTimeMillis()}.$ext")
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
                promise.resolve(Uri.fromFile(outFile).toString())
            } catch (t: Throwable) {
                Log.w(TAG, "synthesizeTtsToFile failed: ${t.message}")
                promise.reject("tts_network_error", t.message ?: "语音合成网络请求失败", t)
            } finally {
                runCatching { conn?.disconnect() }
            }
        }, "dsh-audio-tts").start()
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
        recording.set(false)
        runCatching { recordThread?.join(500) }
        recordThread = null
        recorder = null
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
        if (notify) onPlaybackDone()
    }

    private fun writeWavHeader(raf: RandomAccessFile, dataLen: Int) {
        val totalLen = dataLen + 36
        val byteRate = SAMPLE_RATE * 2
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
        writeIntLE(header, 24, SAMPLE_RATE)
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
