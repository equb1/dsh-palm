package cool.cnb.dshpalm.host

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.WritableMap
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.util.ArrayDeque
import java.util.concurrent.Executors

/**
 * 局域网宿主三模发现：
 * 1. UDP 48788 主动广播与多播探测（秒级极速响应，绕过 AP 隔离）
 * 2. NsdManager (mDNS _dsh-palm._tcp) + WifiManager.MulticastLock 组播放行
 * 3. 局域网 C 段并发探活（过滤 VPN/代理虚拟网卡）
 */
class LanDiscovery(private val ctx: Context) {
    companion object {
        const val SERVICE_TYPE = "_dsh-palm._tcp"
        const val DISCOVERY_UDP_PORT = 48788
        const val DISCOVERY_MULTICAST_GROUP = "239.255.77.88"
        private val PROBE_PORTS = intArrayOf(8787, 8788)
        private const val TIMEOUT_MS = 8_000L
    }

    private val main = Handler(Looper.getMainLooper())
    private var nsd: NsdManager? = null
    private var listener: NsdManager.DiscoveryListener? = null
    private var promise: Promise? = null
    private val queue = ArrayDeque<NsdServiceInfo>()
    private val found = LinkedHashMap<String, WritableMap>()
    private var resolving = false
    private var finished = false
    private var finishScheduled = false
    private var generation = 0
    private var multicastLock: WifiManager.MulticastLock? = null
    private val probePool = Executors.newFixedThreadPool(64)
    private var udpSocket: DatagramSocket? = null

    fun start(timeoutMs: Long = TIMEOUT_MS, promise: Promise) {
        stopInternal()
        this.promise = promise
        finished = false
        finishScheduled = false
        val runId = ++generation

        // 1. 获取 MulticastLock 允许硬件接收组播
        runCatching {
            val wifi = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            multicastLock = wifi?.createMulticastLock("dsh_palm_mdns")?.apply {
                setReferenceCounted(true)
                acquire()
            }
        }

        // 2. 启动 UDP 48788 主动广播探测（秒级响应）
        startUdpProbe(runId)

        // 3. 启动 mDNS 发现
        val manager = ctx.getSystemService(Context.NSD_SERVICE) as? NsdManager
        if (manager != null) {
            nsd = manager
            val discovery = object : NsdManager.DiscoveryListener {
                override fun onStartDiscoveryFailed(serviceType: String?, errorCode: Int) = Unit
                override fun onStopDiscoveryFailed(serviceType: String?, errorCode: Int) = Unit
                override fun onDiscoveryStarted(serviceType: String?) = Unit
                override fun onDiscoveryStopped(serviceType: String?) = Unit

                override fun onServiceFound(serviceInfo: NsdServiceInfo?) {
                    if (serviceInfo != null) {
                        synchronized(queue) {
                            queue.add(serviceInfo)
                        }
                        drain()
                    }
                }

                override fun onServiceLost(serviceInfo: NsdServiceInfo?) = Unit
            }
            listener = discovery
            runCatching { manager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, discovery) }
        }

        // 4. 启动物理局域网 C 段并发探活
        startSubnetProbe(runId)

        main.postDelayed({
            if (!finished && runId == generation) finish()
        }, timeoutMs)
    }

    fun stop(promise: Promise? = null) {
        finish()
        promise?.resolve(true)
    }

    private fun startUdpProbe(runId: Int) {
        probePool.execute {
            try {
                val socket = DatagramSocket()
                socket.broadcast = true
                socket.soTimeout = 2500
                // 有 VPN/代理时默认路由可能不走 Wi-Fi；把 UDP 明确绑到 Wi-Fi 网络
                runCatching {
                    val cm = ctx.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                    val wifi = cm?.allNetworks?.firstOrNull { network ->
                        cm.getNetworkCapabilities(network)
                            ?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
                    }
                    wifi?.bindSocket(socket)
                }
                udpSocket = socket

                val pingMsg = "dsh-palm-ping".toByteArray(Charsets.UTF_8)
                val targets = mutableListOf<InetAddress>()
                runCatching { targets.add(InetAddress.getByName("255.255.255.255")) }
                runCatching { targets.add(InetAddress.getByName(DISCOVERY_MULTICAST_GROUP)) }
                // 有些路由器/ROM 不放行 255.255.255.255，补发本网段广播
                val local = getLocalIpv4Address()
                val parts = local?.split(".")
                if (parts?.size == 4) {
                    runCatching { targets.add(InetAddress.getByName("${parts[0]}.${parts[1]}.${parts[2]}.255")) }
                }

                // UDP 会丢包：连续发 3 轮，再进入接收
                repeat(3) {
                    if (finished || runId != generation) return@execute
                    for (target in targets) {
                        runCatching {
                            socket.send(DatagramPacket(pingMsg, pingMsg.size, target, DISCOVERY_UDP_PORT))
                        }
                    }
                    try {
                        Thread.sleep(250)
                    } catch (_: InterruptedException) {
                        return@execute
                    }
                }

                val buf = ByteArray(2048)
                val localIps = getAllLocalIpv4Addresses()
                while (!finished && runId == generation) {
                    val packet = DatagramPacket(buf, buf.size)
                    try {
                        socket.receive(packet)
                    } catch (_: Throwable) {
                        break
                    }
                    val resp = String(packet.data, 0, packet.length, Charsets.UTF_8)
                    if (resp.contains("dsh-palm-pong")) {
                        val json = JSONObject(resp)
                        val kind = json.optString("kind", "desktop")
                        val remoteHost = packet.address.hostAddress ?: ""
                        // 彻底跳过手机本机桥与任何本地接口（避免把手机自己的 8788 当成电脑宿主）
                        if (
                            kind == "phone" ||
                            remoteHost.isEmpty() ||
                            remoteHost.startsWith("127.") ||
                            remoteHost == "::1" ||
                            remoteHost == "localhost" ||
                            localIps.contains(remoteHost)
                        ) {
                            continue
                        }
                        val hostId = json.optString("id", "")
                        val name = json.optString("name", "电脑宿主")
                        val port = json.optInt("port", 8788)
                        val fp = json.optString("fp", "")
                        if (port > 0) {
                            main.post {
                                if (!finished && runId == generation) {
                                    addFoundHost(
                                        id = if (hostId.isNotEmpty()) hostId else "$remoteHost:$port",
                                        name = name,
                                        host = remoteHost,
                                        port = port,
                                        kind = kind,
                                        fingerprint = fp
                                    )
                                }
                            }
                        }
                    }
                }
            } catch (_: Throwable) {
                // ignore udp error
            }
        }
    }

    private fun startSubnetProbe(runId: Int) {
        probePool.execute {
            val localIpv4 = getLocalIpv4Address() ?: return@execute
            val localIps = getAllLocalIpv4Addresses()
            val parts = localIpv4.split(".")
            if (parts.size != 4) return@execute
            val prefix = "${parts[0]}.${parts[1]}.${parts[2]}."

            val currentLast = parts[3].toIntOrNull() ?: 1
            val targets = mutableListOf<String>()
            targets.add("${prefix}1")
            for (last in 2..254) {
                if (last == currentLast) continue
                targets.add("$prefix$last")
            }

            for (targetIp in targets) {
                if (finished || runId != generation) break
                if (targetIp == localIpv4 || localIps.contains(targetIp)) continue
                for (port in PROBE_PORTS) {
                    probePool.execute {
                        if (finished || runId != generation) return@execute
                        try {
                            val socket = Socket()
                            socket.connect(InetSocketAddress(targetIp, port), 400)
                            socket.close()
                            val probe = probeRealBridge(targetIp, port) ?: return@execute
                            main.post {
                                if (!finished && runId == generation) {
                                    addFoundHost(
                                        id = probe.hostId.ifBlank { "$targetIp:$port" },
                                        name = probe.name.ifBlank { "电脑宿主 ($targetIp:$port)" },
                                        host = targetIp,
                                        port = port,
                                        kind = probe.kind,
                                        fingerprint = ""
                                    )
                                }
                            }
                        } catch (_: Throwable) {
                            // 端口未开放
                        }
                    }
                }
            }
        }
    }

    private data class BridgeProbeInfo(val hostId: String, val name: String, val kind: String)

    /**
     * 校验真实电脑桥：/health 返回 JSON 且 kind 不是 phone
     */
    private fun probeRealBridge(host: String, port: Int): BridgeProbeInfo? {
        var conn: java.net.HttpURLConnection? = null
        return try {
            val url = java.net.URL("http://$host:$port/health")
            conn = url.openConnection() as java.net.HttpURLConnection
            conn.connectTimeout = 400
            conn.readTimeout = 400
            conn.requestMethod = "GET"
            if (conn.responseCode !in 200..299) return null
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val json = runCatching { JSONObject(body) }.getOrNull()
            if (json != null) {
                val ok = json.optBoolean("ok", false) || json.optString("status") == "ok"
                val bridge = json.optString("bridge", "")
                if (!ok && bridge != "real") return null
                val kind = json.optString("kind", "desktop")
                if (kind == "phone") return null
                val hostId = json.optString("host", json.optString("hostId", ""))
                val name = json.optString("name", "")
                return BridgeProbeInfo(hostId = hostId, name = name, kind = kind.ifBlank { "desktop" })
            }
            if (body.contains("\"kind\":\"phone\"")) return null
            if (body.contains("\"bridge\":\"real\"") || (body.contains("\"status\":\"ok\"") && body.contains("hostId"))) {
                BridgeProbeInfo(hostId = "", name = "", kind = "desktop")
            } else {
                null
            }
        } catch (_: Throwable) {
            null
        } finally {
            runCatching { conn?.disconnect() }
        }
    }

    /** 枚举本机所有活跃 IPv4（包含虚拟网卡/VPN/TUN），用于探测去重防自连 */
    private fun getAllLocalIpv4Addresses(): Set<String> {
        val result = mutableSetOf<String>()
        runCatching {
            val local = getLocalIpv4Address()
            if (!local.isNullOrBlank()) result.add(local)
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces.hasMoreElements()) {
                val iface = interfaces.nextElement()
                if (!iface.isUp) continue
                val addrs = iface.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr is Inet4Address) {
                        val ip = addr.hostAddress
                        if (!ip.isNullOrBlank()) result.add(ip)
                    }
                }
            }
        }
        return result
    }

    private fun getLocalIpv4Address(): String? {
        // 1. Wi-Fi 的 IP 最可靠；部分 ROM 的 connectionInfo 需要位置权限，失败再走网卡
        val wifi = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val wifiIp = wifi?.connectionInfo?.ipAddress ?: 0
        if (wifiIp != 0) {
            val ip = String.format(
                "%d.%d.%d.%d",
                wifiIp and 0xff,
                (wifiIp shr 8) and 0xff,
                (wifiIp shr 16) and 0xff,
                (wifiIp shr 24) and 0xff,
            )
            if (isPrivateIpv4(ip) && !ip.startsWith("198.18.")) return ip
        }

        // 2. 网卡名优先 wlan/eth；VPN（vgate0/tun/clash）、蜂窝（rmnet/ccmni）全部跳过，
        //    否则会把手机自己 192.168.1.2 的桥当成“电脑宿主”，UDP 也会走错网卡。
        val preferred = mutableListOf<String>()
        val fallback = mutableListOf<String>()
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces.hasMoreElements()) {
                val iface = interfaces.nextElement()
                if (iface.isLoopback || !iface.isUp) continue
                val name = iface.name.lowercase()
                if (isVirtualIface(name)) continue
                val addrs = iface.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr !is Inet4Address || addr.isLoopbackAddress) continue
                    val hostAddr = addr.hostAddress ?: continue
                    if (!isPrivateIpv4(hostAddr) || hostAddr.startsWith("198.18.")) continue
                    if (name.startsWith("wlan") || name.startsWith("eth") || name.startsWith("wifi") || name.startsWith("en")) {
                        preferred.add(hostAddr)
                    } else {
                        fallback.add(hostAddr)
                    }
                }
            }
        } catch (_: Throwable) {}
        return preferred.firstOrNull() ?: fallback.firstOrNull()
    }

    private fun isVirtualIface(name: String): Boolean =
        name.startsWith("tun") ||
            name.startsWith("tap") ||
            name.startsWith("clash") ||
            name.startsWith("utun") ||
            name.startsWith("vgate") ||
            name.startsWith("vpn") ||
            name.startsWith("ppp") ||
            name.startsWith("rmnet") ||
            name.startsWith("ccmni") ||
            name.startsWith("pdp") ||
            name.startsWith("dummy") ||
            name.startsWith("ipsec")

    private fun isPrivateIpv4(ip: String): Boolean {
        val p = ip.split(".").mapNotNull { it.toIntOrNull() }
        if (p.size != 4) return false
        if (p[0] == 10) return true
        if (p[0] == 192 && p[1] == 168) return true
        if (p[0] == 172 && p[1] in 16..31) return true
        return false
    }

    private fun addFoundHost(id: String, name: String, host: String, port: Int, kind: String, fingerprint: String) {
        val uniqueKey = "$host:$port"
        if (found.containsKey(uniqueKey) || found.containsKey(id)) return
        val map: WritableMap = Arguments.createMap().apply {
            putString("id", id)
            putString("name", name)
            putString("host", host)
            putInt("port", port)
            putString("kind", kind)
            putString("fingerprint", fingerprint)
            putString("version", "1")
        }
        found[uniqueKey] = map
        scheduleEarlyFinish()
    }

    private fun scheduleEarlyFinish() {
        if (finishScheduled || finished) return
        finishScheduled = true
        val runId = generation
        main.postDelayed({
            if (!finished && runId == generation) finish()
        }, 1200)
    }

    private fun drain() {
        if (resolving || finished) return
        val info: NsdServiceInfo
        synchronized(queue) {
            info = queue.pollFirst() ?: return
        }
        val manager = nsd ?: return
        resolving = true
        runCatching {
            manager.resolveService(info, object : NsdManager.ResolveListener {
                override fun onResolveFailed(serviceInfo: NsdServiceInfo?, errorCode: Int) {
                    resolving = false
                    drain()
                }

                override fun onServiceResolved(serviceInfo: NsdServiceInfo?) {
                    if (serviceInfo != null) addNsdService(serviceInfo)
                    resolving = false
                    drain()
                }
            })
        }.onFailure {
            resolving = false
            drain()
        }
    }

    private fun addNsdService(info: NsdServiceInfo) {
        val attrs = info.attributes ?: emptyMap()
        fun text(key: String): String? = attrs[key]?.toString(Charsets.UTF_8)?.takeIf { it.isNotBlank() }
        val host = info.host?.hostAddress ?: return
        if (info.port <= 0) return
        val kind = text("kind") ?: "desktop"
        if (kind == "phone") return
        val local = getLocalIpv4Address()
        val localIps = getAllLocalIpv4Addresses()
        if (host == local || localIps.contains(host) || host.startsWith("127.") || host == "::1" || host == "localhost") return
        val id = text("id") ?: info.serviceName ?: "$host:${info.port}"
        addFoundHost(
            id = id,
            name = text("name") ?: info.serviceName ?: host,
            host = host,
            port = info.port,
            kind = kind,
            fingerprint = text("fp") ?: ""
        )
    }

    private fun finish() {
        if (finished) return
        finished = true
        releaseLocks()
        runCatching { listener?.let { nsd?.stopServiceDiscovery(it) } }
        listener = null
        nsd = null
        resolving = false
        synchronized(queue) {
            queue.clear()
        }
        val result = Arguments.createArray()
        for (map in found.values) result.pushMap(map)
        found.clear()
        val pending = promise
        promise = null
        pending?.resolve(result)
    }

    private fun stopInternal() {
        finished = true
        generation++
        releaseLocks()
        runCatching { listener?.let { nsd?.stopServiceDiscovery(it) } }
        listener = null
        nsd = null
        resolving = false
        synchronized(queue) {
            queue.clear()
        }
        found.clear()
        promise = null
    }

    private fun releaseLocks() {
        runCatching {
            if (multicastLock?.isHeld == true) {
                multicastLock?.release()
            }
        }
        multicastLock = null
        runCatching {
            udpSocket?.close()
        }
        udpSocket = null
    }
}
