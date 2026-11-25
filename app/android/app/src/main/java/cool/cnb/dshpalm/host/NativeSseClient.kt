package cool.cnb.dshpalm.host

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * 原生后台 SSE 通道（HttpURLConnection + 后台线程池）。
 *
 * 脱离 Activity 生命周期与 RN XMLHttpRequest / JS 定时器节流：
 * 切后台或锁屏期间，只要持有 HostService 前台通知与 WakeLock，socket 读阻塞仍在
 * 原生线程持续推进分片，并通过 idleTimeoutMs 控制真实空闲超时。
 */
class NativeSseClient(
    private val emit: (WritableMap) -> Unit,
    private val onActivity: () -> Unit = {},
) {
    private data class ActiveRequest(
        val aborted: AtomicBoolean = AtomicBoolean(false),
        @Volatile var conn: HttpURLConnection? = null,
    )

    private val executor = Executors.newCachedThreadPool { r ->
        Thread(r, "dsh-palm-sse").apply { isDaemon = true }
    }
    private val requests = ConcurrentHashMap<String, ActiveRequest>()
    private val lastActivityAt = AtomicLong(0L)

    fun start(
        id: String,
        urlString: String,
        headersJson: String,
        body: String,
        idleTimeoutMs: Int,
    ) {
        val state = ActiveRequest()
        requests.put(id, state)?.let { prev ->
            prev.aborted.set(true)
            runCatching { prev.conn?.disconnect() }
        }
        val safeIdle = idleTimeoutMs.coerceIn(5_000, 600_000)

        executor.execute {
            var conn: HttpURLConnection? = null
            try {
                if (state.aborted.get()) {
                    emitEnd(id, 0, "aborted", null)
                    return@execute
                }
                val url = URL(urlString)
                conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    doInput = true
                    doOutput = true
                    useCaches = false
                    connectTimeout = safeIdle.coerceAtMost(20_000)
                    readTimeout = safeIdle
                    setRequestProperty("Accept", "text/event-stream")
                }
                state.conn = conn

                runCatching {
                    val parsed = JSONObject(headersJson)
                    val keys = parsed.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        val v = parsed.optString(k, "")
                        if (k.isNotEmpty()) conn.setRequestProperty(k, v)
                    }
                }

                val payloadBytes = body.toByteArray(StandardCharsets.UTF_8)
                conn.setFixedLengthStreamingMode(payloadBytes.size)
                conn.outputStream.use { out ->
                    out.write(payloadBytes)
                    out.flush()
                }

                val status = conn.responseCode
                val statusText = conn.responseMessage ?: ""
                if (state.aborted.get()) {
                    emitEnd(id, 0, "aborted", null)
                    return@execute
                }

                if (status in 200..299) {
                    val stream = conn.inputStream
                    BufferedReader(InputStreamReader(stream, StandardCharsets.UTF_8)).use { reader ->
                        val chunkBuilder = StringBuilder(512)
                        while (!state.aborted.get()) {
                            val line = reader.readLine() ?: break
                            chunkBuilder.append(line).append('\n')
                            // 空行标志着 SSE 事件边界或缓冲区积累足够时立即吐出，兼顾首字低延迟与跨线程频率
                            if (line.isEmpty() || chunkBuilder.length >= 256) {
                                emitData(id, chunkBuilder.toString())
                                chunkBuilder.setLength(0)
                                notifyActivity()
                            }
                        }
                        if (!state.aborted.get() && chunkBuilder.isNotEmpty()) {
                            emitData(id, chunkBuilder.toString())
                            notifyActivity()
                        }
                    }
                    if (state.aborted.get()) {
                        emitEnd(id, 0, "aborted", null)
                    } else {
                        emitEnd(id, status, statusText, null)
                    }
                } else {
                    val errStream = conn.errorStream ?: conn.inputStream
                    val errorText = runCatching {
                        errStream?.bufferedReader(StandardCharsets.UTF_8)?.use { it.readText() } ?: ""
                    }.getOrDefault("")
                    if (state.aborted.get()) {
                        emitEnd(id, 0, "aborted", null)
                    } else {
                        emitEnd(id, status, statusText, errorText)
                    }
                }
            } catch (_: SocketTimeoutException) {
                if (state.aborted.get()) {
                    emitEnd(id, 0, "aborted", null)
                } else {
                    emitError(id, "timeout", "模型响应超时（${safeIdle / 1000} 秒未收到分片）")
                }
            } catch (t: Throwable) {
                if (state.aborted.get()) {
                    emitEnd(id, 0, "aborted", null)
                } else {
                    emitError(id, "offline", t.message ?: t.javaClass.simpleName)
                }
            } finally {
                requests.remove(id, state)
                runCatching { conn?.disconnect() }
            }
        }
    }

    fun abort(id: String) {
        val state = requests.remove(id) ?: return
        state.aborted.set(true)
        executor.execute {
            runCatching { state.conn?.disconnect() }
        }
    }

    fun shutdown() {
        val keys = requests.keys.toList()
        for (k in keys) abort(k)
    }

    private fun notifyActivity() {
        val now = System.currentTimeMillis()
        val prev = lastActivityAt.get()
        if (now - prev >= 10_000L && lastActivityAt.compareAndSet(prev, now)) {
            runCatching { onActivity() }
        }
    }

    private fun emitData(id: String, data: String) {
        emit(
            Arguments.createMap().apply {
                putString("id", id)
                putString("type", "data")
                putString("data", data)
            },
        )
    }

    private fun emitEnd(id: String, status: Int, statusText: String, errorText: String?) {
        emit(
            Arguments.createMap().apply {
                putString("id", id)
                putString("type", "end")
                putInt("status", status)
                putString("statusText", statusText)
                if (errorText != null) putString("errorText", errorText)
            },
        )
    }

    private fun emitError(id: String, code: String, message: String) {
        emit(
            Arguments.createMap().apply {
                putString("id", id)
                putString("type", "error")
                putString("code", code)
                putString("message", message)
            },
        )
    }
}
