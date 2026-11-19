package cool.cnb.dshpalm.host

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.net.Uri
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.WritableMap
import java.io.File
import java.io.RandomAccessFile
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 轻量原生语音录制（16kHz 16-bit 单声道 PCM WAV）与音频播放（MediaPlayer）。
 *
 * 用于对接 DeepSeek /v1/tools/asr 与 /v1/tools/tts，不引入第三方重型音视频 SDK。
 * 受服务端限制约束：单次录音上限 8 MiB / 120 秒。
 */
class HostAudio(
    private val context: Context,
    private val onPlaybackDone: () -> Unit,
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
                while (recording.get()) {
                    if (System.currentTimeMillis() - recordStartMs >= MAX_DURATION_MS) break
                    if (dataBytesWritten >= MAX_BYTES) break
                    val read = ar.read(buf, 0, minOf(buf.size, MAX_BYTES - dataBytesWritten))
                    if (read > 0) {
                        raf.write(buf, 0, read)
                        dataBytesWritten += read
                    }
                }
            } catch (t: Throwable) {
                Log.w(TAG, "record loop error: ${t.message}")
            } finally {
                recording.set(false)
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

    fun release() {
        recording.set(false)
        runCatching { recordThread?.join(500) }
        recordThread = null
        recorder = null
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
