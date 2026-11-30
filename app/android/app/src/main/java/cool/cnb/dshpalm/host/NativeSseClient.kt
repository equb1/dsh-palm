package cool.cnb.dshpalm.host

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.net.SocketTimeoutException
import java.nio.charset.StandardCharsets
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * 原生后台 SSE 通道（OkHttp + HTTP/2 20s 心跳 + 切网瞬时感知）。
 *
 * 脱离 Activity 生命周期与 RN XMLHttpRequest / JS 定时器节流：
 * - 复用 RN 内置 OkHttp，每 20 秒发 HTTP/2 PING 防止运营商 NAT 或锁屏休眠掐断空闲长连接；
 * - 切后台或锁屏期间，只要持有 HostService 前台通知与 WakeLock，socket 读阻塞仍在原生线程持续推进；
 * - 监听 Wi-Fi ↔ 5G 切网回调，主动中断静默半开的僵尸流并上报 offline，让上层秒级触发后台断点续写，
 *   不再干等 60~180 秒 readTimeout。
 */
class NativeSseClient(
    private val emit: (WritableMap) -> Unit,
    private val onActivity: () -> Unit = {},
) {
    private data class ActiveRequest(
        val aborted: AtomicBoolean = AtomicBoolean(false),
        val networkReset: AtomicBoolean = AtomicBoolean(false),
        @Volatile var call: Call? = null,
        val lastReadAt: AtomicLong = AtomicLong(System.currentTimeMillis()),
    )

    private val baseClient: OkHttpClient = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .protocols(listOf(Protocol.HTTP_2, Protocol.HTTP_1_1))
        .connectTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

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
            runCatching { prev.call?.cancel() }
        }
        val safeIdle = idleTimeoutMs.coerceIn(5_000, 600_000)

        executor.execute {
            try {
                if (state.aborted.get()) {
                    emitEnd(id, 0, "aborted", null)
                    return@execute
                }

                var contentType = "application/json; charset=utf-8"
                val reqBuilder = Request.Builder()
                    .url(urlString)
                    .header("Accept", "text/event-stream")
                    .header("Cache-Control", "no-cache")

                runCatching {
                    val parsed = JSONObject(headersJson)
                    val keys = parsed.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        val v = parsed.optString(k, "")
                        if (k.isNotEmpty()) {
                            if (k.equals("content-type", ignoreCase = true) && v.isNotBlank()) {
                                contentType = v
                            } else {
                                reqBuilder.header(k, v)
                            }
                        }
                    }
                }

                val requestBody = body.toRequestBody(contentType.toMediaType())
                val request = reqBuilder.post(requestBody).build()

                val callClient = baseClient.newBuilder()
                    .connectTimeout(safeIdle.coerceAtMost(20_000).toLong(), TimeUnit.MILLISECONDS)
                    .readTimeout(safeIdle.toLong(), TimeUnit.MILLISECONDS)
                    .build()

                val call = callClient.newCall(request)
                state.call = call
                if (state.aborted.get()) {
                    call.cancel()
                    emitEnd(id, 0, "aborted", null)
                    return@execute
                }

                call.execute().use { response ->
                    val status = response.code
                    val statusText = response.message
                    if (state.aborted.get()) {
                        emitEnd(id, 0, "aborted", null)
                        return@execute
                    }

                    val respBody = response.body
                    if (status in 200..299 && respBody != null) {
                        state.lastReadAt.set(System.currentTimeMillis())
                        BufferedReader(
                            InputStreamReader(respBody.byteStream(), StandardCharsets.UTF_8),
                        ).use { reader ->
                            val chunkBuilder = StringBuilder(512)
                            while (!state.aborted.get()) {
                                val line = reader.readLine() ?: break
                                state.lastReadAt.set(System.currentTimeMillis())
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
                        val errorText = runCatching { respBody?.string() ?: "" }.getOrDefault("")
                        if (state.aborted.get()) {
                            emitEnd(id, 0, "aborted", null)
                        } else {
                            emitEnd(id, status, statusText, errorText)
                        }
                    }
                }
            } catch (_: SocketTimeoutException) {
                if (state.aborted.get()) {
                    emitEnd(id, 0, "aborted", null)
                } else {
                    emitError(id, "timeout", "模型响应超时（${safeIdle / 1000} 秒未收到分片）")
                }
            } catch (t: IOException) {
                if (state.aborted.get()) {
                    emitEnd(id, 0, "aborted", null)
                } else if (state.networkReset.get()) {
                    emitError(id, "offline", "网络已切换，正在自动重连")
                } else {
                    emitError(id, "offline", t.message ?: t.javaClass.simpleName)
                }
            } catch (t: Throwable) {
                if (state.aborted.get()) {
                    emitEnd(id, 0, "aborted", null)
                } else {
                    emitError(id, "offline", t.message ?: t.javaClass.simpleName)
                }
            } finally {
                requests.remove(id, state)
            }
        }
    }

    /**
     * 当系统底层默认网络发生切换（如 Wi-Fi ↔ 5G）时调用：
     * 对静默超过 2.5 秒的在途 SSE 主动断开旧网卡上的僵尸句柄，促使上层立即在新网卡上续写。
     */
    fun onNetworkChanged() {
        val now = System.currentTimeMillis()
        for ((_, state) in requests) {
            if (state.aborted.get()) continue
            if (now - state.lastReadAt.get() >= 2_500L) {
                state.networkReset.set(true)
                runCatching { state.call?.cancel() }
            }
        }
    }

    fun abort(id: String) {
        val state = requests.remove(id) ?: return
        state.aborted.set(true)
        executor.execute {
            runCatching { state.call?.cancel() }
        }
    }

    fun shutdown() {
        val keys = requests.keys.toList()
        for (k in keys) abort(k)
        runCatching { baseClient.connectionPool.evictAll() }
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
