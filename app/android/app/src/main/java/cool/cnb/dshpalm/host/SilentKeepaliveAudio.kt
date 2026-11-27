package cool.cnb.dshpalm.host

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack

/**
 * 后台活跃任务防冻结保活音轨（严格按需、零音量、绝不申请 AudioFocus）：
 *
 * 国产 Android 14/15/16 ROM（ColorOS Hans / HyperOS Millet / OriginOS Pem）的
 * Cgroup v2 Freezer 在 App 退后台数秒后，即便持有 specialUse 前台服务，仍可能对整个
 * uid_<uid>/pid_<app>（连带其派生的 proot/node 子进程）写入 cgroup.freeze=1。
 * 仅有 AudioFlinger 活跃播放会话时，内核与 ROM 冻结守护会稳定豁免该进程树。
 *
 * 严格约束：
 * 1. 仅在「后台持续运行开启 + 有活跃生成任务 + App 处于后台」时启动；
 * 2. 切回前台或任务结束瞬间立即 stop() + release()，空闲零耗电；
 * 3. 使用 MODE_STATIC 循环播放 1 秒全零 PCM（8kHz 单声道 16KB），几乎零 CPU 占用；
 * 4. 绝不调用 requestAudioFocus 且 volume=0f，绝不打断或压低用户的音乐/视频/通话。
 */
object SilentKeepaliveAudio {

    private const val SAMPLE_RATE = 8000
    private const val FRAME_COUNT = SAMPLE_RATE // 1 秒全零静音缓冲（16KB）

    private var track: AudioTrack? = null

    @Synchronized
    fun isPlaying(): Boolean = runCatching {
        track?.playState == AudioTrack.PLAYSTATE_PLAYING
    }.getOrDefault(false)

    @Synchronized
    fun start(): Boolean {
        if (isPlaying()) return true
        stopInternal()
        return runCatching {
            val bufferBytes = FRAME_COUNT * 2 // 16-bit mono
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            val format = AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(SAMPLE_RATE)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .build()
            val audioTrack = AudioTrack.Builder()
                .setAudioAttributes(attrs)
                .setAudioFormat(format)
                .setBufferSizeInBytes(bufferBytes)
                .setTransferMode(AudioTrack.MODE_STATIC)
                .build()
            val silence = ShortArray(FRAME_COUNT) // 默认全 0
            audioTrack.write(silence, 0, silence.size)
            audioTrack.setLoopPoints(0, FRAME_COUNT, -1)
            audioTrack.setVolume(0.0f)
            audioTrack.play()
            track = audioTrack
            HostRuntime.note("[keepalive] 后台防冻结静音保活已启动（无焦点抢占）")
            true
        }.getOrElse { err ->
            stopInternal()
            HostRuntime.note("[keepalive] 静音保活启动跳过: ${err.message}")
            false
        }
    }

    @Synchronized
    fun stop() {
        val hadTrack = track != null
        stopInternal()
        if (hadTrack) {
            HostRuntime.note("[keepalive] 后台防冻结静音保活已释放")
        }
    }

    private fun stopInternal() {
        val t = track ?: return
        track = null
        runCatching {
            if (t.playState == AudioTrack.PLAYSTATE_PLAYING) {
                t.pause()
                t.flush()
                t.stop()
            }
        }
        runCatching { t.release() }
    }
}
