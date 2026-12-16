package cool.cnb.dshpalm.host

import android.content.Context
import android.net.ConnectivityManager
import org.json.JSONObject
import java.io.File
import java.io.FilterInputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * 运行时镜像的安装与路径解析。
 *
 * 两块东西：
 * - **proot**：作为 native lib 打包（`lib/arm64-v8a/libproot.so`）。
 *   必须放这里——app 私有数据目录里的文件在 Android 10+ 不允许执行（SELinux），
 *   但 nativeLibraryDir 里的可以。
 * - **rootfs**：assets 里的 tar.gz，首次启动解压到 `filesDir/runtime/rootfs`。
 *   里面的二进制不需要可执行位：proot 自己读文件、用 ptrace 模拟 execve。
 */
object RuntimeInstaller {

    private const val ASSET = "rootfs.bin"

    /** node + dsh 的载荷，叠加在基础 rootfs 之上 */
    const val PAYLOAD_ASSET = "payload.bin"

    /**
     * Python + Office 三件套（python3 / python-docx / openpyxl / python-pptx）。
     *
     * 单独一层：不改 158MB 的 payload，APK 里有就解压，没有就跳过（release 可以按需裁掉）。
     * 层内是绝对根开始的相对路径（usr/bin/python3…），由 TarExtractor 解到 rootfs。
     */
    const val PYTHON_ASSET = "python.bin"
    private const val PYTHON_MARKER = "usr/lib/python3.12/.dshpalm-layer"
    private const val PYTHON_LAYER_VERSION = "py312-office-2026-11-04"

    private const val MARKER = ".installed"
    private const val LIGHT_BASE_MARKER = ".light-base-installed"
    // 改过 payload / 基础层就换版本号，手机上的旧镜像会自动重装
    // dedup3：无损符号链接去重 67 份嵌套 zod@4.6.6 + opt/node 前置支持守护进程轻量按需解压
    private const val VERSION = "ubuntu-24.04.5-node24.22.1-dsh0.2.2rc5+frontend+bridge+py1-dedup3"

    /** 当前 APK 内置 payload.bin 里的 @deepseek-ai/dsh 版本 */
    const val BUNDLED_DSH_VERSION = "0.2.2-rc.5"

    private const val OVERRIDE_DIR = "runtime/dsh-override"
    private const val OVERRIDE_META = "active.json"
    private const val OVERRIDE_COMPAT = "plugin-compat.json"
    private val OVERRIDE_REQUIRED_FILES = listOf(
        "node_modules/@deepseek-ai/dsh/lib/bin.js",
        "node_modules/@deepseek-ai/dsh-app-boot/lib/index.js",
        "node_modules/yaml/dist/index.js",
        "node_modules/yaml/dist/doc/Document.js",
    )

    data class DshOverrideInfo(
        val bundledVersion: String,
        val activeVersion: String,
        val overrideVersion: String?,
        val overrideHealthy: Boolean,
        val hasPluginCatalog: Boolean,
    )

    /**
     * 解压/裁剪/清理共用的锁。
     *
     * 升级后的启动流程里，MainApplication 的 cleanupStale() 和用户点「完整模式」
     * 触发的 install() 会并发跑：不串行化的话，清理线程可能在解压到一半时把
     * rootfs 删掉，表现就是「完整模式启动失败」。
     */
    private val LOCK = Any()

    /** 让 HostService 把整个 prepare 序列（解压 → 补丁 → Python → 裁剪 → 自检）放进同一把锁 */
    fun <T> withLock(block: () -> T): T = synchronized(LOCK) { block() }

    /**
     * 完整引擎启动必须存在的文件。
     *
     * 和 `scripts/lib/prune-rules.mjs` 的 REQUIRED_PAYLOAD_FILES / REQUIRED_ROOTFS_FILES 同步；
     * 这里多一个 `bin/sh`（rootfs 里的 bin 是 -> usr/bin 的软链，解压后 exists() 能走通）。
     * 0.2.8 的 payload 裁剪误删 `yaml/dist/doc`，引擎一启动就 MODULE_NOT_FOUND；
     * 有了这份自检，下次会直接报「运行时缺文件」而不是 40 秒后含糊的超时。
     */
    private val REQUIRED_FILES = listOf(
        "bin/sh",
        "opt/node/bin/node",
        "opt/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js",
        "opt/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js",
        "opt/dsh/node_modules/yaml/dist/index.js",
        "opt/dsh/node_modules/yaml/dist/doc/Document.js",
    )

    /** 不是启动必需，但缺了终端/图片会坏；只在日志里提示 */
    private val OPTIONAL_FILES = listOf(
        "opt/dsh/node_modules/node-pty/prebuilds/linux-arm64/pty.node",
        "opt/dsh/node_modules/@deepseek-ai/node-addon-system-linux-arm64/bin/glibc/system.node",
    )

    private val LIGHT_BASE_REQUIRED_FILES = listOf(
        "bin/sh",
        "opt/node/bin/node",
    )

    /** 返回轻量底座（守护进程所需）缺失的必需文件；空 = 完整 */
    fun verifyLightBase(context: Context): List<String> {
        val rootfs = paths(context).rootfs
        if (!rootfs.exists()) return listOf("<rootfs 不存在>")
        return LIGHT_BASE_REQUIRED_FILES.filter { rel -> !File(rootfs, rel).exists() }
    }

    /** 独立守护进程所需轻量底座（rootfs + opt/node）是否已就绪 */
    fun lightBaseInstalled(context: Context): Boolean {
        if (installed(context)) return true
        val marker = File(context.filesDir, "runtime/$LIGHT_BASE_MARKER")
        if (!marker.exists()) return false
        val versionOk = runCatching { marker.readText().trim() == VERSION }.getOrDefault(false)
        if (!versionOk) return false
        return verifyLightBase(context).isEmpty()
    }

    /** 返回缺失的必需文件（相对 rootfs）；空 = 完整 */
    fun verifyRuntime(context: Context): List<String> {
        val rootfs = paths(context).rootfs
        if (!rootfs.exists()) return listOf("<rootfs 不存在>")
        return REQUIRED_FILES.filter { rel -> !File(rootfs, rel).exists() }
    }

    data class Paths(
        val proot: String,
        val loader: String,
        val rootfs: File,
        /** proot 依赖的 so 放这里，靠 LD_LIBRARY_PATH 找 */
        val libDir: File,
        /** 工作区：bind 到客体 /root/work，换镜像不丢 */
        val workspace: File,
        /** 桥的设备密钥：bind 到客体 /bridge，换镜像不丢 */
        val bridgeData: File,
        /** dsh 的 home（会话、凭据、工作区索引）：bind 到客体 /root/.dsh */
        val dshHome: File,
        /** 快速模式会话与状态目录：bind 到客体 /light-data，与进程内 ExpoBackend 共用同一份会话文件 */
        val lightData: File,
    )

    fun paths(context: Context): Paths {
        val libDir = context.applicationInfo.nativeLibraryDir
        val files = context.filesDir
        return Paths(
            proot = File(libDir, "libproot.so").absolutePath,
            loader = File(libDir, "libprootloader.so").absolutePath,
            rootfs = File(files, "runtime/rootfs"),
            libDir = File(files, "runtime/lib"),
            workspace = File(files, "workspace"),
            bridgeData = File(files, "bridge"),
            dshHome = File(files, "home/.dsh"),
            lightData = File(files, ".dsh-light"),
        )
    }

    /** 已经装好了吗（marker 版本对 + 必需文件都在） */
    fun installed(context: Context): Boolean {
        val marker = File(context.filesDir, "runtime/$MARKER")
        if (!marker.exists()) return false
        val versionOk = runCatching { marker.readText().trim() == VERSION }.getOrDefault(false)
        if (!versionOk) return false
        val missing = verifyRuntime(context)
        if (missing.isNotEmpty()) {
            logOnce("[runtime] marker 存在但缺文件，重新解压: " + missing.joinToString(", "))
            return false
        }
        return true
    }

    private var lastMissingLog = ""

    private fun logOnce(line: String) {
        if (line == lastMissingLog) return
        lastMissingLog = line
        android.util.Log.w("dsh-palm", line)
    }

    /** 解压后裁掉运行时不需要的文档/apt 缓存/Python 测试与 GUI 库（每个版本只跑一次） */
    fun pruneRuntime(context: Context, log: (String) -> Unit = {}): Long = withLock {
        val rootfs = paths(context).rootfs
        if (!rootfs.exists()) return@withLock 0L
        val done = File(context.filesDir, "runtime/.pruned-$VERSION")
        if (done.exists()) return@withLock 0L
        val targets = listOf(
            "usr/share/doc",
            "usr/share/man",
            "usr/share/info",
            "var/lib/apt/lists",
            "var/cache/apt",
            "usr/lib/python3.12/test",
            "usr/lib/python3.12/idlelib",
            "usr/lib/python3.12/tkinter",
            "usr/lib/python3.12/ensurepip",
            "usr/lib/python3.12/lib2to3",
            // 不要删 pip/_vendor：pip 本身 import pip._vendor.requests，删了 pip 就废了
        )
        var freed = 0L
        for (rel in targets) {
            val target = File(rootfs, rel)
            if (!target.exists()) continue
            freed += runCatching {
                target.walkTopDown().filter { it.isFile }.sumOf { it.length() }
            }.getOrDefault(0L)
            runCatching { target.deleteRecursively() }
        }
        // locale 只留 C/C.UTF-8/en，其余删掉
        val locales = File(rootfs, "usr/share/locale")
        locales.listFiles()?.forEach { entry ->
            if (entry.name !in setOf("C", "C.UTF-8", "en", "en_US", "en_GB")) {
                freed += runCatching {
                    entry.walkTopDown().filter { it.isFile }.sumOf { it.length() }
                }.getOrDefault(0L)
                runCatching { entry.deleteRecursively() }
            }
        }
        if (freed > 0) log("[runtime] 裁剪运行时：释放 ${freed / (1024 * 1024)}MB")
        done.writeText(VERSION)
        freed
    }

    /**
     * 升级后回收旧运行时：版本不一致时删掉 rootfs，只保留用户数据
     * （home/.dsh、workspace、bridge）。下次完整引擎启动会按新版本重新解压，
     * 不再让旧镜像长期占 1GB。
     */
    fun cleanupStale(context: Context, log: (String) -> Unit = {}): Long = withLock {
        val status = HostRuntime.status()
        if (status.engine != "stopped" || status.bridge != "stopped" || HostRuntime.isLightDaemonRunning()) {
            log("[runtime] cleanupStale 跳过：宿主仍在运行")
            return@withLock 0L
        }
        val paths = paths(context)
        val marker = File(context.filesDir, "runtime/$MARKER")
        val lightMarker = File(context.filesDir, "runtime/$LIGHT_BASE_MARKER")
        val rootfs = paths.rootfs
        val fullVersion = runCatching { marker.readText().trim() }.getOrDefault("")
        val lightVersion = runCatching { lightMarker.readText().trim() }.getOrDefault("")
        if (fullVersion == VERSION && rootfs.exists() && verifyRuntime(context).isEmpty()) return@withLock 0L
        if (lightVersion == VERSION && rootfs.exists() && verifyLightBase(context).isEmpty()) return@withLock 0L
        if (!rootfs.exists() && !marker.exists() && !lightMarker.exists()) return@withLock 0L
        val freed = runCatching {
            rootfs.walkTopDown().filter { it.isFile }.sumOf { it.length() }
        }.getOrDefault(0L)
        val deleted = runCatching { rootfs.deleteRecursively() }.getOrDefault(false)
        runCatching { marker.delete() }
        runCatching { lightMarker.delete() }
        // 裁剪标记也跟着旧镜像一起删，否则下次解压会跳过裁剪
        File(context.filesDir, "runtime").listFiles()?.forEach { entry ->
            if (entry.name.startsWith(".pruned-")) runCatching { entry.delete() }
        }
        log(
            "[runtime] 旧运行时清理：version=${fullVersion.ifBlank { lightVersion }.ifBlank { "none" }} rootfs=${if (deleted) "deleted" else "failed"} " +
                "freed=${freed / (1024 * 1024)}MB"
        )
        if (deleted) freed else 0L
    }

    /**
     * 轻量按需解压：仅为独立后台守护进程解压 Ubuntu 基础层 + `/opt/node`（约 218 MB，耗时 < 4s），
     * 跳过约 350 MB 的 `/opt/dsh/node_modules` 与 Python 层，直到真正执行本地 Linux/Python 任务时再按需叠加。
     */
    fun installLightBase(
        context: Context,
        log: (String) -> Unit,
    ): Boolean = withLock {
        val paths = paths(context)
        val runtimeDir = File(context.filesDir, "runtime")
        if (lightBaseInstalled(context)) return@withLock true

        val needBytes = 320L * 1024 * 1024
        val freeBytes = runCatching {
            android.os.StatFs(context.filesDir.absolutePath).availableBytes
        }.getOrDefault(Long.MAX_VALUE)
        if (freeBytes < needBytes) {
            log(
                "[runtime] 存储不足：轻量底座需约 ${needBytes / (1024 * 1024)}MB，可用 ${freeBytes / (1024 * 1024)}MB"
            )
            return@withLock false
        }

        if (paths.rootfs.exists()) paths.rootfs.deleteRecursively()
        runCatching { File(runtimeDir, MARKER).delete() }
        runCatching { File(runtimeDir, LIGHT_BASE_MARKER).delete() }
        runtimeDir.mkdirs()

        try {
            val started = System.currentTimeMillis()
            log("[runtime] 轻量底座解压中（rootfs + node）…")
            val rootfsCount = extractAsset(context, ASSET, paths.rootfs, "准备基础环境（1/2）", 0, 50, log) { _, _ -> }
            val nodeCount = extractAsset(
                context = context,
                asset = PAYLOAD_ASSET,
                dest = paths.rootfs,
                label = "准备基础环境（2/2）",
                fromPct = 50,
                toPct = 95,
                log = log,
                includePrefix = "opt/node",
                stopAfterPrefix = true,
            ) { _, _ -> }
            chmodTree(File(paths.rootfs, "opt/node"), log)
            if (!File(paths.rootfs, "bin/sh").exists() || !File(paths.rootfs, "opt/node/bin/node").exists()) {
                log("[runtime] 失败：轻量底座缺少 /bin/sh 或 /opt/node/bin/node")
                return@withLock false
            }
            listOf("dev", "proc", "sys", "tmp", "root", "home", "run", "bridge", "root/work", "opt/dsh/bridge", "opt/dsh/patch").forEach { name ->
                File(paths.rootfs, name).mkdirs()
            }
            fixRuntimeLinks(paths.rootfs, log)
            installLibs(context, paths, log)
            ensureLayout(context, log)
            File(runtimeDir, LIGHT_BASE_MARKER).writeText(VERSION)
            log(
                "[runtime] 轻量底座就绪（rootfs=$rootfsCount, node=$nodeCount, 耗时 ${(System.currentTimeMillis() - started) / 1000}s）"
            )
            true
        } catch (t: Throwable) {
            log("[runtime] 轻量底座解压异常: " + (t.message ?: t.toString()))
            false
        }
    }

    /**
     * 清理本地运行环境重型缓存（dsh/node_modules + Python 3.12 + 覆盖层），保留轻量底座、
     * 后台守护进程、工作区文件与个人长期记忆；下次需要执行 Python / Linux 时自动按需重新解压。
     */
    fun clearFullRuntimeCache(context: Context, log: (String) -> Unit = {}): Long = withLock {
        val status = HostRuntime.status()
        if (status.engine != "stopped" || status.bridge != "stopped") {
            log("[runtime] 清理缓存跳过：本地运行环境正在运行，请先停止任务")
            return@withLock -1L
        }
        val paths = paths(context)
        val runtimeDir = File(context.filesDir, "runtime")
        val rootfs = paths.rootfs
        val targets = listOf(
            File(rootfs, "opt/dsh/node_modules"),
            File(rootfs, "usr/lib/python3"),
            File(rootfs, "usr/lib/python3.12"),
            File(rootfs, "usr/local/lib/python3.12"),
            File(rootfs, "usr/bin/python3"),
            File(rootfs, "usr/bin/python3.12"),
            File(context.filesDir, OVERRIDE_DIR),
        )
        var freed = 0L
        for (target in targets) {
            if (!target.exists()) continue
            freed += runCatching {
                if (target.isFile) target.length()
                else target.walkTopDown().filter { it.isFile && !java.nio.file.Files.isSymbolicLink(it.toPath()) }.sumOf { it.length() }
            }.getOrDefault(0L)
            runCatching { target.deleteRecursively() }
        }
        runCatching { File(runtimeDir, MARKER).delete() }
        runtimeDir.listFiles()?.forEach { entry ->
            if (entry.name.startsWith(".pruned-")) runCatching { entry.delete() }
        }
        log("[runtime] 已清理本地运行环境重型缓存，释放 ${freed / (1024 * 1024)}MB（工作区与会话完好）")
        freed
    }

    /** 统计当前本地运行环境重型缓存与整体运行时占用字节（只读） */
    fun runtimeDiskUsageBytes(context: Context): Pair<Long, Long> {
        val rootfs = paths(context).rootfs
        if (!rootfs.exists()) return Pair(0L, 0L)
        fun dirBytes(f: File): Long = runCatching {
            if (!f.exists()) 0L
            else if (f.isFile) f.length()
            else f.walkTopDown()
                .filter { it.isFile && !java.nio.file.Files.isSymbolicLink(it.toPath()) }
                .sumOf { it.length() }
        }.getOrDefault(0L)
        val total = dirBytes(rootfs) + dirBytes(File(context.filesDir, OVERRIDE_DIR))
        val reclaimable =
            dirBytes(File(rootfs, "opt/dsh/node_modules")) +
                dirBytes(File(rootfs, "usr/lib/python3")) +
                dirBytes(File(rootfs, "usr/lib/python3.12")) +
                dirBytes(File(rootfs, "usr/local/lib/python3.12")) +
                dirBytes(File(context.filesDir, OVERRIDE_DIR))
        return Pair(total, reclaimable)
    }

    /**
     * 解压 rootfs。返回是否成功。
     * 用系统自带的 tar（toybox）解 gz，比在 Kotlin 里写解压快也稳。
     */
    fun install(
        context: Context,
        log: (String) -> Unit,
        progress: (String, Int) -> Unit = { _, _ -> },
    ): Boolean = withLock {
        val paths = paths(context)
        val runtimeDir = File(context.filesDir, "runtime")
        if (installed(context)) return@withLock true

        // 先算空间再删旧镜像：空间不够时保留旧镜像，至少还能诊断
        val needBytes = estimateExtractBytes(context) + 128L * 1024 * 1024
        val freeBytes = runCatching {
            android.os.StatFs(context.filesDir.absolutePath).availableBytes
        }.getOrDefault(Long.MAX_VALUE)
        if (freeBytes < needBytes) {
            log(
                "[runtime] 存储不足：需要约 ${needBytes / (1024 * 1024)}MB，可用 ${freeBytes / (1024 * 1024)}MB；先清理空间再试"
            )
            return@withLock false
        }

        val hasLightBase = lightBaseInstalled(context)
        if (!hasLightBase && paths.rootfs.exists()) {
            paths.rootfs.deleteRecursively()
        }
        runtimeDir.mkdirs()
        progress("解压运行时", 1)

        // 用自研解压器：系统 tar 遇到硬链接失败会中止，而且私有目录里根本建不了硬链接
        try {
            val started = System.currentTimeMillis()
            if (hasLightBase) {
                // 轻量底座已就位（含 rootfs + opt/node）：原地叠加 opt/dsh，绝不删除 rootfs 影响运行中的守护进程
                log("[runtime] 检测到轻量底座已就绪，按需叠加本地工具层…")
                val dshCount = extractAsset(
                    context = context,
                    asset = PAYLOAD_ASSET,
                    dest = paths.rootfs,
                    label = "准备本地运行环境",
                    fromPct = 5,
                    toPct = 95,
                    log = log,
                    excludePrefix = "opt/node",
                    progress = progress,
                )
                log("[runtime] 本地工具层叠加完成：$dshCount 个条目，耗时 ${(System.currentTimeMillis() - started) / 1000}s")
                chmodTree(File(paths.rootfs, "opt/dsh"), log)
            } else {
                log("[runtime] 解压镜像（首次启动）…")
                // 两层分开报进度：基础层 0–16%，载荷 16–95%（按体积近似）
                val count = extractAsset(context, ASSET, paths.rootfs, "解压运行时（1/2）", 0, 16, log, progress = progress)
                log("[runtime] 基础层解压完成：$count 个条目，耗时 ${(System.currentTimeMillis() - started) / 1000}s")

                // 第二层：node + dsh（体积大，单独打包，叠加到同一个 rootfs）
                val payloadStarted = System.currentTimeMillis()
                val payloadCount = extractAsset(context, PAYLOAD_ASSET, paths.rootfs, "解压运行时（2/2）", 16, 95, log, progress = progress)
                log("[runtime] 载荷解压完成：$payloadCount 个条目，耗时 ${(System.currentTimeMillis() - payloadStarted) / 1000}s")

                // Windows 上打的包权限是 0644，node 二进制在 proot 里会被判成"不可执行"。
                // 给 /opt 树补执行位（只对文件，不碰目录）。
                chmodTree(File(paths.rootfs, "opt"), log)
            }
            val nodeBin = File(paths.rootfs, "opt/node/bin/node")
            log("[runtime] node 可执行: " + nodeBin.canExecute())

            if (!File(paths.rootfs, "bin/sh").exists()) {
                log("[runtime] 失败：解压后没有 /bin/sh")
                return@withLock false
            }
            listOf("dev", "proc", "sys", "tmp", "root", "home", "run", "bridge", "root/work").forEach { name ->
                File(paths.rootfs, name).mkdirs()
            }
            fixRuntimeLinks(paths.rootfs, log)
            installLibs(context, paths, log)
            ensureLayout(context, log)
            // 写 marker 之前先确认关键文件：0.2.8 的裁剪误删就是在这里被抓住的
            val missing = verifyRuntime(context)
            if (missing.isNotEmpty()) {
                log("[runtime] 失败：运行时缺关键文件 -> " + missing.joinToString(", "))
                return@withLock false
            }
            val optionalMissing = OPTIONAL_FILES.filter { rel -> !File(paths.rootfs, rel).exists() }
            if (optionalMissing.isNotEmpty()) {
                log("[runtime] 提示：可选原生模块缺失（终端/图片相关）-> " + optionalMissing.joinToString(", "))
            }
            File(runtimeDir, LIGHT_BASE_MARKER).writeText(VERSION)
            File(runtimeDir, MARKER).writeText(VERSION)
            // 到 95 就交棒：接下来是起引擎（96–99），别让进度条先到 100 再回退
            progress("运行时就绪", 95)
            log("[runtime] 镜像就绪: " + paths.rootfs.absolutePath)
            true
        } catch (t: Throwable) {
            log("[runtime] 解压异常: " + (t.message ?: t.toString()))
            false
        }
    }

    /**
     * 动态链接器的兜底修复。
     *
     * Ubuntu 24.04 里 /lib64/ld-linux-aarch64.so.1 -> /usr/lib/... 这类绝对符号链接，
     * 如果没解出来（或指向了宿主路径），所有 ELF 都会跑不起来，shell 只会报 "not found"。
     */
    private fun fixRuntimeLinks(rootfs: File, log: (String) -> Unit) {
        val loader = File(rootfs, "usr/lib/aarch64-linux-gnu/ld-linux-aarch64.so.1")
        if (!loader.exists()) {
            log("[runtime] 动态链接器缺失，ELF 都跑不起来")
            return
        }
        // 直接**复制**，不用符号链接：/lib 和 /lib64 本身可能是符号链接，
        // 链到链上很容易解析歪（我们就踩过）。复制最笨也最稳。
        for (target in listOf("lib64/ld-linux-aarch64.so.1", "lib/ld-linux-aarch64.so.1")) {
            val dest = File(rootfs, target)
            if (runCatching { dest.exists() }.getOrDefault(false)) {
                log("[runtime] 已存在: $target")
                continue
            }
            runCatching {
                dest.parentFile?.mkdirs()
                loader.copyTo(dest, overwrite = true)
                dest.setExecutable(true)
                log("[runtime] 复制链接器: $target")
            }.onFailure { log("[runtime] 复制失败 $target: ${it.message}") }
        }
        log("[runtime] 链接器就位: " + File(rootfs, "lib64/ld-linux-aarch64.so.1").exists())
    }
    /** 递归补可执行位（tar 里存的是 0644 时需要） */
    private fun chmodTree(dir: File, log: (String) -> Unit) {
        if (!dir.exists()) return
        var count = 0
        dir.walkTopDown().forEach { f ->
            if (f.isFile) {
                runCatching { f.setExecutable(true, false) }
                count += 1
            }
        }
        log("[runtime] chmod +x: $count 个文件")
    }

    /** proot 是动态链接的（libtalloc / libandroid-shmem），要把 so 一起放好 */
    private fun installLibs(context: Context, paths: Paths, log: (String) -> Unit) {
        paths.libDir.mkdirs()
        val libs = mapOf(
            "libtalloc.so.2.bin" to "libtalloc.so.2",
            "libandroid-shmem.so.bin" to "libandroid-shmem.so",
        )
        for ((asset, name) in libs) {
            val target = File(paths.libDir, name)
            if (target.exists() && target.length() > 0) continue
            context.assets.open(asset).use { input ->
                target.outputStream().use { output -> input.copyTo(output) }
            }
            log("[runtime] 库就位: " + name)
        }
    }
    /**
     * 可写数据放在 rootfs 之外的三个位置（换镜像不丢）：
     *   files/workspace  → 客体 /root/work           用户的工作区
     *   files/bridge     → 客体 /bridge              桥的设备密钥
     *   files/runtime    → 客体 /opt/node、/opt/dsh  运行时本身
     *
     * 同时把老版本留在 rootfs 里的工作区和设备密钥迁出来。
     * 每次启动都调：install() 有"已装好"的短路，而老 rootfs 里可能还没有 /root/work。
     */
    fun ensureLayout(context: Context, log: (String) -> Unit = {}): Boolean {
        val p = paths(context)
        return runCatching {
            p.workspace.mkdirs()
            p.bridgeData.mkdirs()
            p.dshHome.mkdirs()
            p.lightData.mkdirs()
            File(p.rootfs, "root/work").mkdirs()
            File(p.rootfs, "bridge").mkdirs()
            File(p.rootfs, "root/.dsh").mkdirs()
            File(p.rootfs, "light-data").mkdirs()
            ensureDns(context, log)
            migrateWorkspace(p, log)
            migrateDeviceKeys(p, log)
            migrateDshHome(p, log)
            true
        }.getOrElse {
            log("[runtime] 目录准备失败: ${it.message}")
            false
        }
    }

    /**
     * 给客体写 /etc/resolv.conf。
     *
     * 镜像里的这个文件是**空的**（0 字节）：Ubuntu 的 glibc 解析域名只认它，
     * 于是客体里的 node 连 `platform.deepseek.com` 都是 EAI_AGAIN ——
     * 表现就是「填了 Key 也发不出消息」「账号登录 no-response」。
     * 安卓的 DNS 在 ConnectivityManager 里，取当前网络的，取不到用公共 DNS 兜底。
     */
    fun ensureDns(context: Context, log: (String) -> Unit = {}): Boolean {
        val v4 = LinkedHashSet<String>()
        val v6 = LinkedHashSet<String>()
        runCatching {
            val cm = context.getSystemService(ConnectivityManager::class.java)
            val network = cm?.activeNetwork
            val props = if (cm != null && network != null) cm.getLinkProperties(network) else null
            props?.dnsServers?.forEach { addr ->
                val ip = addr.hostAddress?.trim().orEmpty()
                if (ip.isBlank()) return@forEach
                if (ip.contains(":")) v6.add(ip) else v4.add(ip)
            }
        }.onFailure { log("[runtime] 读系统 DNS 失败: " + it.message) }
        // 运营商/VPN 只下发 IPv6 或不可达 DNS 时补上 IPv4 公共 DNS 兜底，并限制单次探测耗时
        if (v4.isEmpty()) {
            v4.add("223.5.5.5")
            v4.add("119.29.29.29")
        }
        val servers = LinkedHashSet<String>().apply {
            addAll(v4)
            addAll(v6)
        }
        val text = buildString {
            append("options timeout:2 attempts:2 single-request\n")
            servers.forEach { append("nameserver ").append(it).append('\n') }
        }
        val target = File(paths(context).rootfs, "etc/resolv.conf")
        return runCatching {
            target.parentFile?.mkdirs()
            // 可能是悬空软链（-> /run/systemd/...）：exists() 是 false，但 unlink 仍能删掉链接本身
            runCatching { target.delete() }
            target.writeText(text)
            log("[runtime] DNS: " + servers.joinToString(", "))
            true
        }.getOrElse {
            log("[runtime] 写 resolv.conf 失败: " + it.message)
            false
        }
    }

    /** 老版本默认工作区在 /root/Documents/deepseek-harness（rootfs 里） */
    private fun migrateWorkspace(p: Paths, log: (String) -> Unit) {
        val legacy = File(p.rootfs, "root/Documents/deepseek-harness")
        val target = File(p.workspace, "deepseek-harness")
        if (!legacy.isDirectory || target.exists()) return
        target.parentFile?.mkdirs()
        val moved = runCatching { legacy.renameTo(target) }.getOrDefault(false)
        if (!moved) {
            runCatching { legacy.copyRecursively(target, overwrite = false) }
                .onFailure {
                    log("[runtime] 迁移工作区失败: ${it.message}")
                    return
                }
        }
        // 老会话里记的 cwd 还是 /root/Documents/…：留个软链，它们还能打开
        runCatching {
            if (legacy.exists()) legacy.deleteRecursively()
            legacy.parentFile?.mkdirs()
            // android.system.Os 从 API 21 就有，比 java.nio.file（API 26）安全
            android.system.Os.symlink("../work/deepseek-harness", legacy.absolutePath)
        }.onFailure { log("[runtime] 工作区软链失败: ${it.message}") }
        log("[runtime] 默认工作区已迁出 rootfs → " + target.absolutePath)
    }

    /** 老的设备密钥在 rootfs 的 /root/.dsh-palm-devices.json */
    private fun migrateDeviceKeys(p: Paths, log: (String) -> Unit) {
        val legacy = File(p.rootfs, "root/.dsh-palm-devices.json")
        val target = File(p.bridgeData, "devices.json")
        if (!legacy.isFile || target.exists()) return
        runCatching { legacy.copyTo(target, overwrite = true) }
            .onSuccess { log("[runtime] 设备密钥已迁出 rootfs → " + target.absolutePath) }
            .onFailure { log("[runtime] 迁移设备密钥失败: ${it.message}") }
    }

    /**
     * 把老 rootfs 里的 `~/.dsh` 搬到 bind 目录。
     *
     * 会话、`.credentials.yaml`、工作区索引都在这里；不搬的话换一次镜像全丢。
     * 只搬宿主目录为空的场景，避免把新数据覆盖回旧的。
     */
    private fun migrateDshHome(p: Paths, log: (String) -> Unit) {
        val legacy = File(p.rootfs, "root/.dsh")
        if (!legacy.isDirectory) return
        val target = p.dshHome
        target.mkdirs()
        val hasTarget = (target.list()?.isNotEmpty() == true)
        if (hasTarget) return
        var moved = 0
        legacy.listFiles()?.forEach { item ->
            val dest = File(target, item.name)
            if (dest.exists()) return@forEach
            val ok = runCatching { item.renameTo(dest) }.getOrDefault(false)
            if (!ok) runCatching { item.copyRecursively(dest, overwrite = false) }.getOrDefault(false)
            if (dest.exists()) moved += 1
        }
        if (moved > 0) log("[runtime] 会话与凭据已迁出 rootfs → ${target.absolutePath}（$moved 项）")
    }

    /** 粗估解压后要占多少字节：AssetManager 的 available() 给的是解压后总长度 */
    private fun estimateExtractBytes(context: Context): Long {
        var total = 0L
        for (asset in listOf(ASSET, PAYLOAD_ASSET, PYTHON_ASSET)) {
            total += runCatching {
                context.assets.open(asset).use { it.available().toLong() }
            }.getOrDefault(0L)
        }
        return total
    }

    /**
     * 解压一个 assets 里的 tar.gz，按字节数报进度。
     *
     * 资产在 APK 里是压缩的，拿不到 openFd 的长度；但 AssetManager 的流在开头
     * 用 available() 给的是**解压后**的总长度，正好可以当分母。
     */
    private fun extractAsset(
        context: Context,
        asset: String,
        dest: File,
        label: String,
        fromPct: Int,
        toPct: Int,
        log: (String) -> Unit,
        includePrefix: String? = null,
        excludePrefix: String? = null,
        stopAfterPrefix: Boolean = false,
        progress: (String, Int) -> Unit,
    ): Int {
        context.assets.open(asset).use { input ->
            val total = runCatching { input.available().toLong() }.getOrDefault(0L)
            log("[runtime] $asset 约 ${total / (1024 * 1024)}MB")
            progress(label, fromPct)
            var last = fromPct
            val counting = CountingStream(input) { read ->
                if (total <= 0L) return@CountingStream
                val pct = fromPct + ((read * (toPct - fromPct)) / total).toInt()
                if (pct >= last + 2) {
                    last = pct.coerceAtMost(toPct)
                    progress(label, last)
                }
            }
            return TarExtractor.extract(
                raw = counting,
                dest = dest,
                includePrefix = includePrefix,
                excludePrefix = excludePrefix,
                stopAfterPrefix = stopAfterPrefix,
                log = log,
            )
        }
    }

    /** 只数读了多少字节，不改变数据 */
    private class CountingStream(
        inner: InputStream,
        private val onRead: (Long) -> Unit,
    ) : FilterInputStream(inner) {
        private var count = 0L

        override fun read(): Int {
            val b = super.read()
            if (b >= 0) {
                count += 1
                onRead(count)
            }
            return b
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            val n = super.read(b, off, len)
            if (n > 0) {
                count += n.toLong()
                onRead(count)
            }
            return n
        }
    }

    /** proot 的通用参数前缀 */
    private fun prootPrefix(context: Context): String {
        val p = paths(context)
        p.workspace.mkdirs()
        p.bridgeData.mkdirs()
        p.dshHome.mkdirs()
        p.lightData.mkdirs()
        val args = mutableListOf(
            p.proot,
            "-0",
            "-r", p.rootfs.absolutePath,
            "-b", "/dev",
            "-b", "/proc",
            "-b", "/sys",
            // 工作区和设备密钥住在 rootfs 外面：换镜像不会把它们冲掉
            "-b", p.workspace.absolutePath + ":/root/work",
            "-b", p.bridgeData.absolutePath + ":/bridge",
            // dsh 的会话/授权/工作区索引：换镜像不丢
            "-b", p.dshHome.absolutePath + ":/root/.dsh",
            // 快速模式会话目录：与进程内 ExpoBackend 共享同一份 <filesDir>/.dsh-light
            "-b", p.lightData.absolutePath + ":/light-data",
        )
        // 若存在已校验通过的 DSH 运行时热更层，仅 bind 覆盖 /opt/dsh/node_modules，
        // 保持 /opt/dsh/patch 与 /opt/dsh/bridge 仍走 APK 补丁，随时可秒级回滚。
        val overrideNodeModules = activeDshOverrideNodeModules(context)
        if (overrideNodeModules != null) {
            args.add("-b")
            args.add(overrideNodeModules.absolutePath + ":/opt/dsh/node_modules")
        }
        args.add("-w")
        args.add("/root")
        return args.joinToString(" ")
    }

    private fun overrideRoot(context: Context): File = File(context.filesDir, OVERRIDE_DIR)

    private fun readOverrideMeta(context: Context): JSONObject? {
        val file = File(overrideRoot(context), OVERRIDE_META)
        if (!file.isFile) return null
        return runCatching { JSONObject(file.readText()) }.getOrNull()
    }

    private fun writeOverrideMeta(context: Context, meta: JSONObject) {
        val dir = overrideRoot(context)
        dir.mkdirs()
        File(dir, OVERRIDE_META).writeText(meta.toString())
    }

    /** 返回当前可用的热更层 node_modules 目录；校验不通过或连续失败 >=2 次则返回 null（回退内置版） */
    fun activeDshOverrideNodeModules(context: Context): File? {
        val meta = readOverrideMeta(context) ?: return null
        val version = meta.optString("version", "").trim()
        if (version.isEmpty()) return null
        val healthy = meta.optBoolean("healthy", false)
        val failures = meta.optInt("failures", 0)
        if (!healthy && failures >= 2) return null
        val currentDir = File(overrideRoot(context), "current")
        val nm = File(currentDir, "node_modules")
        if (!nm.isDirectory) return null
        for (rel in OVERRIDE_REQUIRED_FILES) {
            if (!File(currentDir, rel).exists()) return null
        }
        return nm
    }

    /** 启动完整引擎前登记一次热更层启动尝试；若尚未健康且已连续失败 >=2 次，自动回滚至内置版 */
    fun noteDshOverrideBootAttempt(context: Context, log: (String) -> Unit = {}) = withLock {
        val meta = readOverrideMeta(context) ?: return@withLock
        if (meta.optBoolean("healthy", false)) return@withLock
        val failures = meta.optInt("failures", 0)
        if (failures >= 2) {
            log("[runtime] DSH 热更层 (${meta.optString("version")}) 连续启动失败，自动回滚到 APK 内置版本 $BUNDLED_DSH_VERSION")
            rollbackDshOverride(context, log)
            return@withLock
        }
        meta.put("failures", failures + 1)
        runCatching { writeOverrideMeta(context, meta) }
        log("[runtime] 使用 DSH 热更层 ${meta.optString("version")}（试跑第 ${failures + 1} 次）")
    }

    /** 完整引擎进入 ready 后将当前热更层标为健康 */
    fun markDshOverrideHealthy(context: Context) = withLock {
        val meta = readOverrideMeta(context) ?: return@withLock
        if (meta.optBoolean("healthy", false) && meta.optInt("failures", 0) == 0) return@withLock
        meta.put("healthy", true)
        meta.put("failures", 0)
        runCatching { writeOverrideMeta(context, meta) }
    }

    fun getDshRuntimeInfo(context: Context): DshOverrideInfo {
        val meta = readOverrideMeta(context)
        val activeNm = activeDshOverrideNodeModules(context)
        val overrideVer = if (activeNm != null) meta?.optString("version", "")?.takeIf { it.isNotBlank() } else null
        val compatFile = File(overrideRoot(context), OVERRIDE_COMPAT)
        return DshOverrideInfo(
            bundledVersion = BUNDLED_DSH_VERSION,
            activeVersion = overrideVer ?: BUNDLED_DSH_VERSION,
            overrideVersion = overrideVer,
            overrideHealthy = overrideVer != null && (meta?.optBoolean("healthy", false) == true),
            hasPluginCatalog = overrideVer != null && compatFile.isFile && compatFile.length() > 16L,
        )
    }

    fun readCachedPluginCatalog(context: Context): String? {
        if (activeDshOverrideNodeModules(context) == null) return null
        val file = File(overrideRoot(context), OVERRIDE_COMPAT)
        if (!file.isFile) return null
        return runCatching { file.readText() }.getOrNull()
    }

    fun rollbackDshOverride(context: Context, log: (String) -> Unit = {}): Boolean = withLock {
        val root = overrideRoot(context)
        val ok = if (root.exists()) runCatching { root.deleteRecursively() }.getOrDefault(false) else true
        log("[runtime] 已回滚至 APK 内置 DSH $BUNDLED_DSH_VERSION")
        ok
    }

    /**
     * 下载、校验 SHA-256 并原子切换 DSH 运行时热更层（不修改 APK 原生 rootfs，失败自动清理）。
     */
    fun installDshOverride(
        context: Context,
        tarUrl: String,
        version: String,
        expectedSha256: String,
        pluginCompatUrl: String?,
        onProgress: (phase: String, progress: Int) -> Unit,
    ): Pair<Boolean, String?> = withLock {
        val root = overrideRoot(context)
        root.mkdirs()
        val tmpTar = File(root, "download.tar.gz.tmp")
        val staging = File(root, "staging")
        val current = File(root, "current")
        val backup = File(root, "previous")
        try {
            if (tmpTar.exists()) tmpTar.delete()
            if (staging.exists()) staging.deleteRecursively()
            onProgress("正在下载 DSH $version…", 2)

            val digest = MessageDigest.getInstance("SHA-256")
            val conn = (URL(tarUrl).openConnection() as HttpURLConnection).apply {
                connectTimeout = 25_000
                readTimeout = 45_000
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", "Crabstack-Android")
            }
            val code = conn.responseCode
            if (code !in 200..299) {
                return@withLock Pair(false, "下载失败（HTTP $code）")
            }
            val totalBytes = conn.contentLengthLong
            var downloaded = 0L
            var lastPct = 2
            conn.inputStream.use { input ->
                tmpTar.outputStream().use { output ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        output.write(buf, 0, n)
                        digest.update(buf, 0, n)
                        downloaded += n.toLong()
                        if (totalBytes > 0L) {
                            val pct = 2 + ((downloaded * 66L) / totalBytes).toInt().coerceIn(0, 66)
                            if (pct >= lastPct + 2) {
                                lastPct = pct
                                onProgress("正在下载 DSH $version…", pct)
                            }
                        }
                    }
                }
            }
            conn.disconnect()

            val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
            if (expectedSha256.isNotBlank() && !actualSha.equals(expectedSha256.trim(), ignoreCase = true)) {
                tmpTar.delete()
                return@withLock Pair(false, "SHA-256 校验不通过，已中止安装")
            }

            onProgress("校验通过，正在解压 DSH $version…", 72)
            staging.mkdirs()
            tmpTar.inputStream().use { input ->
                TarExtractor.extract(input, staging) { line ->
                    android.util.Log.i("dsh-palm", line)
                }
            }
            tmpTar.delete()

            val missing = OVERRIDE_REQUIRED_FILES.filter { rel -> !File(staging, rel).exists() }
            if (missing.isNotEmpty()) {
                staging.deleteRecursively()
                return@withLock Pair(false, "运行时包不完整，缺少：" + missing.joinToString(", "))
            }

            onProgress("正在配置执行权限…", 88)
            chmodTree(File(staging, "node_modules")) { line -> android.util.Log.i("dsh-palm", line) }

            // 原子切换 staging -> current（先挪开旧版以便失败恢复）
            if (backup.exists()) backup.deleteRecursively()
            if (current.exists() && !current.renameTo(backup)) {
                current.deleteRecursively()
            }
            if (!staging.renameTo(current)) {
                if (backup.exists()) backup.renameTo(current)
                staging.deleteRecursively()
                return@withLock Pair(false, "切换新运行时目录失败")
            }
            if (backup.exists()) backup.deleteRecursively()

            // 可选拉取配套插件兼容清单
            if (!pluginCompatUrl.isNullOrBlank()) {
                onProgress("正在同步插件兼容库…", 94)
                runCatching {
                    val c = (URL(pluginCompatUrl).openConnection() as HttpURLConnection).apply {
                        connectTimeout = 15_000
                        readTimeout = 20_000
                        instanceFollowRedirects = true
                    }
                    if (c.responseCode in 200..299) {
                        val text = c.inputStream.bufferedReader().use { it.readText() }
                        if (text.trim().startsWith("[")) {
                            File(root, OVERRIDE_COMPAT).writeText(text)
                        }
                    }
                    c.disconnect()
                }
            }

            val meta = JSONObject().apply {
                put("version", version)
                put("sha256", actualSha)
                put("installedAt", System.currentTimeMillis())
                put("healthy", false)
                put("failures", 0)
            }
            writeOverrideMeta(context, meta)
            onProgress("DSH $version 安装完成", 100)
            Pair(true, null)
        } catch (t: Throwable) {
            runCatching { tmpTar.delete() }
            runCatching { staging.deleteRecursively() }
            Pair(false, t.message ?: t.toString())
        }
    }

    /** 正式命令：rootfs 里的 node 跑 dsh web */
    fun engineCmd(context: Context): String =
        prootPrefix(context) +
            " /opt/node/bin/node --require /opt/dsh/patch/fs-link-fallback.cjs" +
            " /opt/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js web" +
            " --patch /opt/dsh/patch/phone.yml" +
            " --host 127.0.0.1 --port 8787 --no-open"

    /** 桥（同一个 node 跑单文件桥） */
    fun bridgeCmd(context: Context): String =
        prootPrefix(context) + " /opt/node/bin/node /opt/dsh/bridge/dsh-palm-bridge.cjs {url} {token} {port}"

    /** 快速模式独立 Node 守护进程（单文件 ~2MB，不拉起 dsh，毫秒级冷起并免疫主进程墓碑冻结） */
    fun lightDaemonCmd(context: Context, port: Int = 8789): String =
        prootPrefix(context) +
            " /opt/node/bin/node --require /opt/dsh/patch/fs-link-fallback.cjs" +
            " /opt/dsh/bridge/dsh-light-daemon.cjs --port $port --workspace /root/work --data /light-data"

    /**
     * 快速模式秒级准备：仅在运行时已安装时同步最新补丁与 DNS（耗时 <25ms），
     * 首装尚未解压时立即返回 false，不阻塞首屏冷启动。
     */
    fun prepareLightQuick(context: Context, log: (String) -> Unit = {}): Boolean = withLock {
        if (!lightBaseInstalled(context)) return@withLock false
        installLibs(context, paths(context), log)
        if (!ensureExecutable(context)) return@withLock false
        if (!ensureLayout(context, log)) return@withLock false
        if (!ensurePatch(context, log)) return@withLock false
        ensureShims(context, log)
        true
    }

    /**
     * 每次启动补一次执行位。
     * Windows 上打的 tar 里权限是 0644，proot 会拒绝 exec；
     * 而 install() 有"已装好"的短路，所以不能只放在安装流程里。
     */
    fun ensureExecutable(context: Context): Boolean {
        val node = File(paths(context).rootfs, "opt/node/bin/node")
        if (!node.exists()) return false
        if (node.canExecute()) return true
        runCatching { node.setExecutable(true, false) }
        // 顺手把 lib 目录里带 +x 需求的（node 的辅助二进制）也补上
        runCatching {
            File(paths(context).rootfs, "opt/node").walkTopDown().forEach { f ->
                if (f.isFile) f.setExecutable(true, false)
            }
        }
        return node.canExecute()
    }

    /**
     * 装 rootfs 里缺、但 dsh 会去调的小命令（目前只有 xdg-user-dir）。
     *
     * dsh 建默认工作区时执行 `xdg-user-dir DOCUMENTS`；Ubuntu base 镜像里没这个包，
     * 不补的话第一条消息就报 `workspace/initializeDefault -> spawn xdg-user-dir ENOENT`。
     */
    fun ensureShims(context: Context, log: (String) -> Unit = {}): Boolean {
        val bin = File(paths(context).rootfs, "usr/local/bin")
        return runCatching {
            bin.mkdirs()
            val target = File(bin, "xdg-user-dir")
            val bytes = context.assets.open("patch/xdg-user-dir.sh").use { it.readBytes() }
            // 每次宿主启动都重写：Windows 构建可能把 CRLF 带进旧 rootfs，只靠“内容相同就跳过”
            // 会永远修不掉已经部署坏的那份。
            target.writeBytes(bytes)
            log("[runtime] shim 就位: xdg-user-dir（${bytes.size} 字节）")
            if (!target.canExecute()) target.setExecutable(true, false)
            target.canExecute()
        }.getOrElse {
            log("[runtime] shim 写入失败: ${it.message}")
            false
        }
    }

    /** 镜像里有没有 node（决定用正式命令还是冒烟命令） */
    fun hasNode(context: Context): Boolean = File(paths(context).rootfs, "opt/node/bin/node").exists()

    /**
     * 把 Android 兼容补丁写进 rootfs。
     *
     * 补丁很小（<2KB），放 assets，每次启动顺手同步一份，这样改它不用重打 150MB 的 payload。
     * 用途见 assets/patch/fs-link-fallback.cjs：Android 不让 app 私有目录建硬链接，
     * 而 dsh 的会话落盘靠 link()。
     */
    fun ensurePatch(context: Context, log: (String) -> Unit = {}): Boolean {
        val rootfs = paths(context).rootfs
        val ok = writeAssetPatch(context, rootfs, "patch/fs-link-fallback.cjs", "opt/dsh/patch/fs-link-fallback.cjs", log)
        val profile = writeAssetPatch(context, rootfs, "patch/phone.yml", "opt/dsh/patch/phone.yml", log)
        // 桥与快速模式独立守护进程均走 APK 补丁：改完脚本重打 APK 即可同步，不必重打 150MB payload
        val bridge = writeAssetPatch(
            context,
            rootfs,
            "patch/dsh-palm-bridge.cjs",
            "opt/dsh/bridge/dsh-palm-bridge.cjs",
            log,
        )
        val lightDaemon = writeAssetPatch(
            context,
            rootfs,
            "patch/dsh-light-daemon.cjs",
            "opt/dsh/bridge/dsh-light-daemon.cjs",
            log,
        )
        return ok && profile && bridge && lightDaemon
    }

    /** 把 assets 里的补丁同步进 rootfs；内容一样就跳过，脚本类顺手补 +x */
    private fun writeAssetPatch(
        context: Context,
        rootfs: File,
        asset: String,
        rel: String,
        log: (String) -> Unit,
    ): Boolean {
        val target = File(rootfs, rel)
        return runCatching {
            val bytes = context.assets.open(asset).use { it.readBytes() }
            val same = target.exists() && target.length() == bytes.size.toLong() &&
                target.readBytes().contentEquals(bytes)
            if (!same) {
                target.parentFile?.mkdirs()
                target.writeBytes(bytes)
                log("[runtime] 补丁就位: $rel（${bytes.size} 字节）")
            }
            if (!target.canExecute()) target.setExecutable(true, false)
            true
        }.getOrElse {
            log("[runtime] 补丁写入失败 $rel: ${it.message}")
            false
        }
    }

    /** APK 里有没有 Python 层（release 可以裁掉；裁掉就只影响完整引擎的 python3） */
    fun hasPythonAsset(context: Context): Boolean =
        runCatching { context.assets.list("")?.contains(PYTHON_ASSET) == true }.getOrDefault(false)

    /**
     * 解压 Python + Office 层。
     *
     * 和 rootfs/payload 分开：改这一层不用重打 158MB 的 payload；已解过（marker 版本一致）直接返回。
     * 层是设备上 Ubuntu 24.04 arm64 的 deb + pip wheel 装好后打的，条目从根开始（usr/bin/python3…）。
     */
    fun ensurePython(context: Context, log: (String) -> Unit = {}): Boolean = withLock {
        val rootfs = paths(context).rootfs
        val marker = File(rootfs, PYTHON_MARKER)
        if (marker.isFile &&
            runCatching { marker.readText().trim() }.getOrDefault("") == PYTHON_LAYER_VERSION
        ) {
            return@withLock true
        }
        if (!hasPythonAsset(context)) {
            log("[runtime] 没有 $PYTHON_ASSET，跳过 Python/Office 层（完整引擎无 python3）")
            return@withLock false
        }
        runCatching {
            val started = System.currentTimeMillis()
            log("[runtime] 解压 Python/Office 层…")
            val count = extractAsset(context, PYTHON_ASSET, rootfs, "解压 Office 运行时", 96, 99, log) { _, _ -> }
            // Windows 打的包 mode 可能是 0644：解释器 / pip 入口要可执行
            for (rel in listOf("usr/bin", "usr/local/bin")) {
                File(rootfs, rel).listFiles()?.forEach { f ->
                    if (f.isFile) runCatching { f.setExecutable(true, false) }
                }
            }
            marker.parentFile?.mkdirs()
            marker.writeText(PYTHON_LAYER_VERSION)
            log("[runtime] Python/Office 层就绪：$count 个条目，耗时 ${(System.currentTimeMillis() - started) / 1000}s")
            true
        }.getOrElse {
            log("[runtime] Python 层解压失败: ${it.message}")
            false
        }
    }

    /** 默认的引擎命令（rootfs 里的 dsh） */
    fun defaultEngineCmd(context: Context): String {
        val p = paths(context)
        return listOf(
            p.proot,
            "-0",
            "-r", p.rootfs.absolutePath,
            "-b", "/dev",
            "-b", "/proc",
            "-b", "/sys",
            "-w", "/root",
            "/bin/sh", "-c",
            "'dsh web --host 127.0.0.1 --port 8787 --no-open'",
        ).joinToString(" ")
    }

    /** 冒烟测试用：不进 dsh，只证明 proot + rootfs 能跑 */
    fun smokeEngineCmd(context: Context): String {
        val p = paths(context)
        return listOf(
            p.proot,
            "-0",
            "-r", p.rootfs.absolutePath,
            "-b", "/dev",
            "-b", "/proc",
            "-w", "/root",
            "/bin/sh", "-c",
            "'echo dsh web: http://127.0.0.1:8787/?token=PROOTOK; echo IN_ROOTFS; cat /etc/os-release 2>&1 | head -2; echo STEP3; exec sleep 600'",
        ).joinToString(" ")
    }
}
