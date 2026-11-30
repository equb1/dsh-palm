
# 锦囊 · 踩坑记录

> 状态：2026-11-03。**本文件只记“踩过的坑 + 怎么处理”**，不写需求和任务。
> 新坑按「现象 → 原因 → 处理 → 验证」追加；能写成脚本的写进 `scripts/`。

## A. 环境与构建

### A1. `pnpm` 严格 node_modules 导致 Babel preset 找不到

- 现象：`expo export` / `:app:createBundleDebugJsAndAssets` 报
  `Cannot find module 'babel-preset-expo'`。
- 原因：根/`app` 用 pnpm 安装，preset 是 `expo` 的传递依赖，没被提升到 `app/node_modules`。
- 处理：`app/package.json` 显式加 `@babel/core`、`babel-preset-expo`；或统一用 npm。
- 验证：`npm --prefix app run typecheck` + `expo export` 通过。

### A2. `gradlew: Permission denied`

- 现象：直接 `./gradlew` 报权限错误。
- 原因：仓库里 wrapper 没有可执行位。
- 处理：用 `sh gradlew ...`，不要 `chmod` 改仓库文件。
- 验证：`BUILD SUCCESSFUL`。

### A3. `Keystore file 'debug.keystore' not found`

- 原因：`debug.keystore` 被 gitignore，新机器没有。
- 处理：`keytool -genkeypair -v -keystore app/android/app/debug.keystore -alias androiddebugkey -storepass android -keypass android -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Android Debug,O=Android,C=US"`。
- 验证：`assembleDebug` 通过、`adb install` 成功。

### A4. 缺 `libproot.so` / `libprootloader.so`

- 现象：构建报 `jniLibs` 缺库。
- 原因：proot 二进制不在仓库，需要从 Termux 包取。
- 处理：`scripts/fetch-proot.sh`（下载 aarch64 deb，Python 解 ar；macOS 自带 `ar` 对尾部 `/` 会失败）。
- 验证：`app/android/app/src/main/jniLibs/arm64-v8a/` 有 3 个 `.so`。

### A5. `INSTALL_FAILED_UPDATE_INCOMPATIBLE`

- 现象：覆盖安装失败，签名不一致。
- 原因：之前装过别的签名/包（例如 release 或 spike 包）。
- 处理：确认数据可丢后卸载旧包再装；或改用独立 `applicationId` 的测试包。
- 验证：`adb install -r` 成功。

### A6. 启动红屏 `RNCWebViewModule could not be found`

- 现象：合并后首次启动报 TurboModule 找不到，但 `app/package.json` 里有 `react-native-webview`。
- 原因：`app/node_modules` 还残留 pnpm 的 `.pnpm` 结构，Expo 自动链接读到旧的
  `autolinking.json`，新模块没进 `PackageList.java`。
- 处理：
  `rm -rf app/node_modules app/android/build/generated/autolinking app/android/app/build/generated/autolinking`
  → `npm --prefix app install` → `sh gradlew :app:assembleDebug`。
- 验证：`PackageList.java` 出现 `RNCWebViewPackage`，重装不红屏。

### A7. Windows 长路径导致 CMake `build.ninja still dirty`

- 现象：`gradlew :app:assembleRelease` 反复失败。
- 原因：仓库路径过长，CMake/ninja 生成物路径超限。
- 处理：把工作区放到短路径（如 `D:\dp`）再构建。
- 验证：构建成功。

### A8. `node --import tsx -e` 里写顶层 await 报错

- 现象：临时脚本报 CJS/ESM 错误。
- 原因：`-e` 走 CJS，不支持顶层 await。
- 处理：包一层 `async function main()` 再调用。
- 验证：脚本正常退出。

### A9. Windows 上 Metro 不跟文件改动，真机吃旧 bundle（2026-11-04）

- 现象：改了 JS、重启 App 后界面/逻辑还是旧的（例如新加的分享逻辑完全没日志）；日志里能看到
  `Running "main"`，但新代码的 `console.warn` 不出现。
- 原因：Metro 的文件监听在 Windows 上偶尔漏事件（没有 watchman），`expo start` 的服务端缓存了旧 transform。
- 处理：改完 JS 先重启 Metro：`cd app; $env:CI="1"; npx expo start --port 8081 --clear`，
  再 `adb shell am force-stop cool.cnb.dshpalm && am start -n …`；验证新逻辑时加一条临时 `console.warn`
  看 `adb logcat -s ReactNativeJS`，确认后再删。
- 验证：`[share-debug] intake -> {"text":…}` 出现、界面同步变化。

### A10. Windows 的 `tar -tzf` 输出 CRLF，运行时自检全部假失败（2026-11-12）

- 现象：在 Windows 上跑 `npm run runtime:verify`，三个资产都报缺文件
  （`usr/bin/sh`、`usr/bin/python3`、`opt/node/bin/node`…），但 `tar -tzf` 明明能列出来；
  `npm run runtime:prune -- --write` 更坑：先删了 stage，打包后才报“打包后的 payload 仍缺必需文件”，
  asset 没更新、stage 已经被删。
- 原因：Windows 的 `tar` 是 bsdtar，写 stdout 走文本模式，每行结尾是 CRLF；
  两个脚本都 `output.split('\n')`，条目变成 `usr/bin/sh\r`，和 `REQUIRED_*` 里的路径不相等。
  macOS/Linux 的 tar 是 LF，所以只在 Windows 暴露。
- 处理：新增 `scripts/lib/tar-entries.mjs`（`normalizeTarEntry` / `listTarEntries`），
  解析时去掉行尾 CR、前导 `./`、目录尾 `/`；`verify-runtime.mjs` 和 `prune-payload.mjs`
  都改用它，不再各写一份 normalize。`test/runtime-tar.test.ts` 钉住 CRLF 与真实 tar 包两种输入。
- 验证：修完在 Windows 上 `runtime:verify` 的 rootfs/python 变绿，payload 只报真正的两项
  （缺 `yaml/dist/doc/Document.js`、缺 node-pty linux-arm64）——说明这些不是 CRLF 误报。
- 附注：`tar -xOzf` 读文件内容不受这个影响；Python 层 `xdg-user-dir` 的 CRLF 是真 CRLF，
  不要因为“Windows 会翻译换行”就把那条警告删掉。

## B. rootfs / proot

### B1. 全新安装选中了 smoke 引擎命令

- 现象：首装后引擎起不来，日志显示跑的是测试命令。
- 原因：命令选择用 `hasNode()` 判断，但解压前 Node 还不存在。
- 处理：用 `hasPayloadAsset()` 判断 payload 是否就位，再选 proot 命令。
- 验证：首装日志出现 `proot ... dsh/bin.js web`。

### B2. `EAI_AGAIN` / 账号请求 `no-response`

- 现象：引擎能起，但模型/账号请求解析失败。
- 原因：rootfs `etc/resolv.conf` 为空，proot 里没有可用 DNS。
- 处理：`ensureDns()` 从 ConnectivityManager 读系统 DNS，写 `resolv.conf`；兜底
  223.5.5.5 / 119.29.29.29。
- 验证：`getent hosts api.deepseek.com` / 日志里模型列表加载成功。

### B3. `~/.dsh` 在 rootfs 里，换镜像全丢

- 现象：重装/升级后会话、登录、工作区索引消失。
- 原因：dsh home 落在 `rootfs/root/.dsh`。
- 处理：把 `files/home/.dsh` bind 到 `/root/.dsh`；启动时迁移旧数据（日志：
  「会话与凭据已迁出 rootfs」）。
- 验证：`files/home/.dsh` 有 profiles/sessions/storages；rootfs 里 `.dsh` 是空挂载点。

### B4. 老 rootfs 迁移只覆盖“宿主目录为空”

- 现象：如果 `files/home/.dsh` 已有内容，旧 rootfs 里的数据不会合并。
- 原因：迁移逻辑为了避免覆盖，只在目标为空时搬。
- 处理：升级前确认目标为空；需要合并时手动处理。
- 验证：伪造老布局重跑一次，三项（workspace/devices/.dsh）都迁出。

### B5. proot 内存比预期高

- 现象：后台常驻后手机变卡。
- 原因：真机实测 node ≈239MB + 桥 ≈80MB，App 自身 ≈320MB。
- 处理：默认不预热；idle 回收；`onTrimMemory` 优先停 proot；常备做成高级开关。
- 验证：`ps -A -o RSS` / `dumpsys meminfo`。

### B6. 16KB page size 未验证

- 现象：新系统要求 16KB 对齐，老 `.so` 可能不兼容。
- 处理：发版前在 16KB 设备/模拟器验证 proot 的 `.so`。
- 状态：**未验证**。

### B7. 基础 rootfs 里混着 `PaxHeaders/` 垃圾目录（2026-11-04）

- 现象：解压后的 rootfs 里有 492 个 `PaxHeaders/` 目录（`/etc/dpkg/dpkg.cfg.d/PaxHeaders` 等），
  平时不影响运行，但 `dpkg`/`apt` 会把它当配置文件读而报错。
- 原因：`rootfs.bin` 打包时 bsdtar 把 PAX 元数据目录当成真实目录写进了 tar；`TarExtractor` 之前照单全收。
- 处理：`TarExtractor` 跳过路径段为 `PaxHeaders` / `PaxHeaders.*` 的条目；已经装过的设备可一次性 `find … -prune -exec rm -rf`。
- 验证：新版本 APK 首装解压后 `find / -xdev -type d -name 'PaxHeaders*' | wc -l` 为 0。

## C. 引擎与桥

### C1. 桥 `EADDRINUSE` / 假 ready

- 现象：重启后桥起不来，或状态 ready 但连不上。
- 原因：上次的桥/node 残留进程占着 8788，健康检查只看了端口。
- 处理：启动前按命令行匹配 `dsh-palm-bridge.cjs` / `dsh/lib/bin.js` 清进程；
  `awaitHealthy` 同时检查 `p.isAlive`。
- 验证：日志「清掉残留进程 pid=…」，重启 1s 内恢复。

### C2. payload 里的桥是旧的

- 现象：新功能（账号/提供商）在全新安装上消失。
- 原因：桥打包在 `payload.bin`，只 `adb push` 覆盖会被重解压覆盖回去。
- 处理：桥改为 **APK 补丁**，`build-bridge.mjs` 写进 assets，`ensurePatch()` 每次启动同步。
- 验证：rootfs 里桥的字节数/内容与 assets 一致。

### C3. `sessions.setPreset` 在真宿主不支持

- 现象：点会话内预设胶囊报错。
- 原因：桥里 `sessions.setPreset` 是 `unsupported`。
- 处理：按 `capabilities.actions` 隐藏预设胶囊；`setPreset` 先检查能力再给人话提示。
- 验证：真机聊天页不显示预设胶囊。

### C4. 会话删除 / 正文搜索没有宿主接口

- 现象：抽屉只能改名/置顶/归档。
- 原因：dsh 远程接口没有 delete/search。
- 处理：不硬做本地假删；等上游或自建索引。
- 验证：—

### C5. 账号 token 无 refresh

- 现象：过一段时间账号失效，需要重登。
- 原因：官方包 token 无 refresh；state/PKCE 只在内存，App 被杀则登录尝试作废。
- 处理：保持 App 进程；提供「重新打开授权页」；错误文案引导重登。
- 验证：杀进程后重开，登录态仍在（凭据已落盘）。

### C6. `gateway/invocation-unavailable` 直接抛给用户

- 现象：界面显示一长串英文协议错误。
- 处理：`app/src/lib/errors.ts` 按模式翻成人话（版本不支持/配对码/401/超时/DNS）。
- 验证：错误卡显示中文建议。

### C7. payload 裁剪误删运行时模块 → 完整模式启动失败（2026-11-12）

- 现象：升级 0.2.8 后点「完整模式」一直起不来；`logs/engine.log` 里引擎刚启动就退出，
  没有 `token=`，UI 先显示「引擎没在 40 秒内打印 token」，再回退轻引擎。
- 原因：`scripts/prune-payload.mjs` 按目录名删 `doc/test/spec/...`，把
  `node_modules/yaml/dist/doc`（YAML 运行时模块）也删了。dsh 启动时
  `import { parse } from "yaml"` → `yaml/dist/index.js` → `require('./doc/Document.js')`
  → `MODULE_NOT_FOUND`，进程直接死。同一次裁剪还删了
  `node-pty/prebuilds/linux-arm64/pty.node`（手机架构被当成非目标平台）。
- 关键点：**不能用 `path.extname('x.d.ts')` 判断 `.d.ts`**（得到的是 `.ts`），
  也不能只凭目录名判断；包根和“被运行时 JS 相对引用”的目录都要保护。
- 处理：
  1. 裁剪规则收敛到 `scripts/lib/prune-rules.mjs`：包根 + 运行时引用保护；
     原生二进制只删 win32/darwin/linux-x64/musl，`linux-arm64` 永远保留；
  2. `RuntimeInstaller.install()` 写 marker 前校验
     `yaml/dist/doc/Document.js` 等必需文件，缺了直接报具体路径；
  3. `MainApplication.cleanupStale()` 与 `install()` 共用 `RuntimeInstaller.withLock`，
     避免升级启动时清理线程和解压并发；
  4. `npm run runtime:prune:check` / `npm run runtime:verify` 进发布前置检查。
- 验证：`npm run runtime:verify` 三个资产全绿；真机重解压后 `logs/engine.log` 出现
  `token=` 和 `bridge ready`（真机 smoke 见 OPEN-ITEMS 第 1 项）。

### C8. Python 层里的 CRLF `xdg-user-dir` 覆盖 LF shim（2026-11-12）

- 现象：完整引擎里发消息报
  `workspace/initializeDefault -> gateway/internal | Command failed: xdg-user-dir DOCUMENTS`
  `/usr/local/bin/xdg-user-dir: 8: Syntax error: word unexpected (expecting "in")`。
- 原因：`python.bin` 里也带了一份 Windows 打的 `usr/local/bin/xdg-user-dir`（CRLF）；
  `HostService` 先 `ensureShims` 再 `ensurePython`，Python 层解压时把 LF shim 覆盖成 CRLF，
  dash 把 `
` 当成 `in` 前的非法 token。
- 处理：prepare 顺序改为 `ensurePython` → `ensurePatch` → `ensureShims`，让 LF shim 最后写；
  已经起过一回的机器下一次 `ensurePython` 命中 marker 会跳过，`ensureShims` 自动修复。
- 验证：完整引擎发消息不再报 xdg-user-dir；`sh -n` 检查 layer 里的脚本应无 CRLF。

### C9. 插话把同一个 DSH turn 切成多段（2026-11-12）

- 现象：完整引擎长任务中插话，回复正常出现，但界面上同一段回答出现两份，
  或工具段一直显示「正在准备下一步…已等待 N 秒」，`run.finished` 后还不收口。
- 原因：DSH 的 `session/prompt mode=steer` 把消息投递到 next-step；同一个 `turn:<n>`
  会被切成「steer 前工具段 + steer 后文字段」两段 assistant/message。桥的快照给两段都用了
  `canonicalTurnId(runId)`（同 id），客户端又只按 runId 收口最后一段，于是：
  1. 两段同 id（列表 key/合并语义混乱）；
  2. 前一段永远停在 streaming → 心跳不收口；
  3. 实时流把文字写进前一段，快照又追加一份 → 视觉重复。
- 处理：
  - 桥 `project.ts` 给同 run 的 assistant 段加 `:sN` 后缀，保证 turn id 唯一；
  - 桥 `turn/end` 把所有同 runId 的 assistant 段一起收口；
  - 客户端 `run.finished` 也按 runId 把所有 assistant 段收口，duration 只记最后一段。
- 注意：**不要用 `session/cancel` 模拟“中断当前 step”**。真机验证 cancel 后模型会把
  整轮（含刚跑过的 bash）重做一遍，比 next-step 更差；完整引擎的插话语义就是
  next-step，UI 文案已改成「当前步骤结束后会带着你的话继续」。
- 验证：真机 sleep 15 中插话，最终只有一份文字、工具段心跳停止；`sessions.get`
  两段 assistant 的 id 分别为 `turn-turn:1` / `turn-turn:1:s2`，状态均 done。

## D. 网络与账号

### D1. OAuth 授权链接过期，App 仍自动打开

- 现象：点登录后浏览器说授权失败。
- 原因：之前 probe 创建的 attempt 被 App 自动打开，链接已过期。
- 处理：只自动打开用户主动发起、未过期的 attempt（`pendingSignIn` + 过期判断）；
  加「重新打开授权页」。
- 验证：新登录一次成功；旧链接不再弹出。

### D2. 「查看用量」跳到充值页

- 现象：设置里点用量打开的是 top-up。
- 原因：用了 `links.topUpUrl`。
- 处理：改为 `links.usageUrl`（`https://platform.deepseek.com/usage`）。
- 验证：真机打开的是用量页。

### D3. 配对码 / 设备密钥

- 现象：第二次连接还要输码，或 key 失效。
- 原因：设备密钥没存/被清；`devices.json` 随 rootfs 丢。
- 处理：密钥外置到 `files/bridge/devices.json` 并迁移；App 存 SecureStore。
- 验证：重启 App 免码直连。

## E. Android / 原生

### E1. 通知权限被 ROM 拒绝

- 现象：前台服务通知不显示，`pm grant` 被拒。
- 原因：ColorOS 权限策略；没有运行时申请。
- 处理：原生 `requestNotificationPermission` 在连上宿主时申请；进度同时画在 App 内。
- 验证：`dumpsys package` 里 `POST_NOTIFICATIONS: granted=true`；后台完成能收到通知。

### E2. 分享只处理冷启动（2026-11-04 已修）

- 现象：App 在后台时分享进来没反应；冷启动的分享有时也丢。
- 原因：旧实现只读 `getInitialShare()`（Activity.intent），`onNewIntent` 回来后没通知 JS；
  而且 `intakeShare` 没 catch，权限异常会变成未捕获 rejection。
- 处理：新增 `ShareInbox`（onCreate/onNewIntent 都 offer，`take()` 只消费一次）；JS 在冷启动与
  `AppState=active` 时 `consumeShare()`；文字进输入框，文件走原生收件；失败 catch 成人话。
- 验证：冷启动分享 `最终分享验证 2026` 进输入框；文件选择器选图落 `uploads/`；见 AI-TASKS 1.3。

### E3. `dshpalm://` 深链是死的

- 现象：外部唤起打开 App 但没反应。
- 原因：manifest 声明了 scheme，JS 没接 `Linking`。
- 处理：`App.tsx` 处理 `getInitialURL` + `url` 事件，支持 `pair` 参数。
- 验证：`am start -a VIEW -d "dshpalm://pair?..."` 能填地址/码。

### E4. WebView 会话态不通

- 现象：实验室能打开官方前端，但和 RN 会话互不相通。
- 原因：token 从日志捞，导航没打通。
- 处理：M2.1 已实现 `web.session`（仅 loopback 下发 URL/token）+ WebView localStorage 会话观察器 +
  `dshpalm://session` 深链；后台/卸载停轮询，token 失效可重新取地址。
- 状态：代码/单测/Web 构建完成（2026-11-06），真机待回归。

### E5. 无线 adb 容易断

- 现象：`adb devices` 空了 / `forward` 失效。
- 原因：息屏、IP 变化、mDNS 服务名变化（可能带 `(2)`）。
- 处理：重新 `adb connect`/用新的 mDNS 名；`adb forward` 重建；必要时 USB。
- 验证：`adb shell echo ok`。

### E6. 截图全黑

- 现象：`screencap` 只有 20KB 全黑。
- 原因：屏幕休眠/锁屏。
- 处理：`input keyevent 224` 唤醒并解锁后再截。
- 验证：截图有内容。

### E7. `input tap` 在 Chrome 里不生效

- 现象：自动化点不动网页。
- 原因：Chrome 的输入处理与系统 input 不同。
- 处理：用 `localabstract:chrome_devtools_remote` + `Runtime.evaluate` 点击。
- 验证：页面状态变化。

### E8. 重装 debug APK 报签名不一致

- 现象：`adb install -r app-debug.apk` 报 `INSTALL_FAILED_UPDATE_INCOMPATIBLE`。
- 原因：手机上的包是另一台机器/另一个 debug keystore 签的，本地 `app/android/app/debug.keystore` 指纹对不上。
- 处理：不要卸载重装（会丢登录和会话）；用 Metro 热载验证：`adb reverse tcp:8081 tcp:8081` + `npx expo start --port 8081`，再重启 App 从 8081 拉 bundle。
- 验证：`adb logcat -s ReactNativeJNI` 不再报 `Failed to connect to localhost:8081`，改动在真机生效。

### E9. trim 停 proot 时出现 InterruptedIOException（2026-11-04）

- 现象：`am send-trim-memory … RUNNING_LOW` 后日志有
  `[engine] 异常: java.io.InterruptedIOException: read interrupted by close() on another thread`。
- 原因：`HostRuntime.stop()` 主动关掉引擎 stdout，读线程被中断；属预期，不是崩溃。
- 处理：保留日志便于排查；看门狗只在“非主动停止”时计失败。停止后 `ps` 无 proot、通知消失即为成功。
- 验证：trim 后 `ps -A | grep proot` 为空，UI 回「轻」。

### E10. 后台活跃回合拿不到 WAKE_LOCK（2026-11-12）

- 现象：logcat `activeRun wakeLock failed: Neither user … has android.permission.WAKE_LOCK`；
  前台跑完不受影响，但后台长任务可能被省电策略冻结。
- 原因：`HostRuntime.acquireRunWakeLock()` 用了 `PARTIAL_WAKE_LOCK`，manifest 没声明权限。
- 处理：`AndroidManifest.xml` 补 `android.permission.WAKE_LOCK`；代码里异常已经 catch，不会再 crash。
- 验证：真机发消息看 logcat 不再出现 wakeLock failed。

### E11. 无线 adb TLS 未配对 / `adb install` 报 -99（2026-11-12）

- 现象：`adb connect <ip>:<port>` 失败但 `nc` 能通；`ADB_TRACE` 里
  `Post-handshake SSL_peek failed [SSLV3_ALERT_CERTIFICATE_UNKNOWN]`；
  或 `adb install` 报 `Failure [-99]`。
- 原因：这台 Mac 的 adb key 没和手机配对（无线调试的 mDNS 只会告诉你 connect 端口）；
  ColorOS/Android 16 的 streamed install 偶尔在包管理器状态异常时失败。
- 处理：
  1. 手机打开「无线调试 → 使用配对码配对设备」，拿**配对端口 + 6 位码**：
     `adb pair <ip>:<pair-port> <code>`，再 `adb connect <ip>:<connect-port>`；
  2. `adb install` -99 时改用
     `adb push app.apk /data/local/tmp/x.apk && adb shell pm install -r /data/local/tmp/x.apk`；
  3. 端口会变：`dns-sd -B _adb-tls-connect._tcp local`（macOS）或手机无线调试页看当前端口。
- 验证：`adb devices -l` 显示 `device`；`pm install` 输出 `Success`。

## F. 轻引擎 / Office

### F1. Hermes 缺 Buffer/crypto/fetch/WebAssembly

- 现象：just-bash / docx 库在真机报错。
- 原因：Hermes 没有 Node 全局；RN 运行时只提供 fetch/AbortController 等。
- 处理：`app/src/lib/polyfills.ts` 补 Buffer/crypto.getRandomValues/performance；
  Metro 给 `node:zlib` stub；WASM 不可用。
- 验证：真机 shell 自检 7 条通过。

### F2. just-bash 重文本命令慢

- 现象：`awk` 10 万行约 4.6s。
- 原因：纯 JS 解释执行。
- 处理：命令限额（30s/2000 命令/24k 输出）；重活走 proot。
- 验证：自检与限额测试。

### F3. 轻引擎 FS 语义与 POSIX 不同

- 现象：软链报 EPERM、chmod 重启丢、读 >10MB 报 EFBIG。
- 原因：手机 FS + 内存覆盖层。
- 处理：文档写清；需要真语义走 proot。
- 验证：`test/fs-sandbox.test.ts`。

### F4. Office 依赖缺失

- 现象：`dsh-skill-office` 在 rootfs 里但跑不了。
- 原因：没有 Python；`libreoffice-kit` 没有 linux-arm64 二进制。
- 处理：proot 装 `python3 + python-docx + openpyxl + python-pptx`；
  render/recalc/PDF/旧格式需要真 LibreOffice（默认不做）。
- 验证：三件套创建/读取/编辑各跑一次。

### F5. 轻引擎 docx/xlsx 保真有限

- 现象：只支持结构化 blocks / 值，没有样式、公式、编辑。
- 处理：复杂/编辑/pptx 路由到 proot。
- 验证：真机对比生成结果。

### F6. dpkg/apt 在 app 私有目录里跑不了（2026-11-04）

- 现象：`dpkg: error processing archive ... unable to make backup link of './usr/lib/...' before installing new version: Permission denied`；
  随后 `dpkg: error: error creating new backup file '/var/lib/dpkg/status-old': Permission denied`；
  更早还会先报 `read error in configuration file '/etc/dpkg/dpkg.cfg.d/PaxHeaders': Is a directory`。
- 原因：① Android SELinux 不允许 app 私有目录 `link()`，dpkg 备份/`status-old` 依赖硬链接；
  ② 基础 `rootfs.bin` 里混进了 bsdtar 的 `PaxHeaders/` 元数据目录（492 个），dpkg 把目录当配置文件读。
- 处理：完整引擎的 Python 三层不走 apt/dpkg 入库，直接
  `dpkg-deb --fsys-tarfile <deb> | tar -x --hard-dereference --no-same-owner -C /`
  （硬链接退化成复制）；`TarExtractor` 丢弃路径里带 `PaxHeaders` 的条目；
  产物打成 APK 层 `assets/python.bin`。脚本：`scripts/build-python-layer.sh`。
- 验证：`TarExtractor` 重解 rootfs 后 `find / -name 'PaxHeaders*'` 为 0；层删除-重解后三格式 smoke 通过。

### F7. 后台时 App 的网络被 ROM 掐断（2026-11-04）

- 现象：apt/pip 在后台跑时报 `Temporary failure in name resolution`；`run-as` 里 `getent hosts` 全失败，
  连 `127.0.0.1:8787` 也超时；把 App 拉到前台（`am start`）后同一命令立刻成功。
  DNS 走 Clash 的 172.19.0.2 时更明显。
- 原因：PLR110 / HarmonyOS 对后台 UID 断网（有前台服务也不放行），不是 DNS 配置问题。
- 处理：所有需要网络的长任务必须在 App 前台时跑；Python 层因此随 APK 发布，不做首次下载。
  调试时先 `adb shell am start -n cool.cnb.dshpalm/.MainActivity`，再跑 `apt/pip`。
- 验证：前台 `python3 -m pip install` 20s 成功；后台同一命令 DNS 失败。

### F8. 完整引擎默认 `workspace-write` 跑不了 bash（2026-11-04）

- 现象：模型调 bash 直接失败：`Error: sandbox mode "workspace-write" is requested but no sandbox backend is usable on this host;
  refusing to run the command unconfined. Install bubblewrap or run a Landlock-enforcing kernel (Linux)…`。
- 原因：`dsh-bash-sandbox` 在 Linux 上要 bwrap 或 Landlock；proot 里 bwrap 起不来，Android 内核的 Landlock 探测也失败，
  executor 是 fail-closed，绝不在受限模式下降级为无约束执行。
- 处理：会话权限切「完全权限」（`danger-full-access`）后 provider 不参与，bash 正常；
  真机已验证 `python3 -c "import docx, openpyxl, pptx; print(...)"` 返回 `1.1.0 3.1.2 1.0.2`。
  默认 `workspace-write` 下需要 UI/能力门提示用户切权限（P0 1.4）；不要改 `DSH_PERMISSION_MODE` 全局默认。
- 验证：`permissions.list` 默认 `workspace-write`；`sessions.setPermission` 切 full 后同一提示词工具返回 `state=done`。

### F9. Kotlin 注释里的 `/*` 会嵌套，编译报 Unclosed comment（2026-11-04）

- 现象：`Intake.kt:236:1 Syntax error: Unclosed comment`，同时 `HostModule.kt` 一堆
  `Unresolved reference 'Intake'`（真正原因在 Intake 自己）。
- 原因：Kotlin 支持**嵌套块注释**；KDoc 里写了 `` `uploads/*.part` ``，这个 `/*` 又开了一层，
  后面只有一个 `*/`，注释一直到文件尾都没闭合。
- 处理：注释里别出现 `/*`（改成 `uploads/<name>.part`）；新建 Kotlin 文件先
  `gradlew :app:compileDebugKotlin` 单独过一遍，别等整包。
- 验证：`assembleDebug` 通过；`grep -c '/\*'` 与 `*/` 数量可粗略自检。

### F10. 能力门 / Handoff 的四个边界（2026-11-04）

- **bash 要整段拒绝**：只拦“包含 python”不够，`touch x && python y.py` 不能先执行前半段；
  `capability.ts` 按引号拆 shell 段、递归 `bash -c`/`xargs`，任一段命中 proot-only 就整段拒绝。
- **合成工具结果**：拒绝后必须给每个未执行调用写 `[CAPABILITY_MISSING] not executed` 的 tool 消息，
  否则 `history` 以 assistant `tool_calls` 结尾，下一次 light 请求会被 OpenAI 兼容接口拒。
- **Handoff 幂等**：种子带 `[dsh-handoff:<id>]`；`sessions.create` 后先落 `fullSessionId` 再 send；
  send 失败先 `sessions.get` 找标记，找到就算成功，找不到才重试；已完成步骤只在摘要里，绝不重放。
- **完整权限**：bash 卡片要二次确认并把目标会话设 `danger-full-access`（F8）；预路由命中代码/后台/Office
  时目前**直接**用 full-access（没有第二次确认），属已知取舍，后续可在设置里加“预路由也确认”。
- 验证：`test/capability-gate.test.ts`（无审批/无文件/下一轮可发）、`test/handoff-orchestration.test.ts`
  （切换失败不 create、create 失败不 send、并发只一次、种子丢失按标记恢复）。

### F11. 生图 url 不能直接信（2026-11-04）

- 现象：`url` 返回 200 但内容是 HTML 网关页；旧代码照样存成 `.png`；下载没有超时，挂住会一直转。
- 原因：只看了 HTTP 200，没校验 `content-type`/魔数；没有超时/大小上限；扩展名默认 `.png`。
- 处理：30s 超时 + 20MB 上限；`content-type: image/*` 与魔数双重校验；相对/`data:` URL 单独解析；
  跨域不转发 API Key；按真实 MIME 定扩展名；`response_format` 被 400/422 拒时去掉重试一次（auto）。
- 验证：`test/image.test.ts`（b64/url/dataurl/html/401/429/slow/20MB）；mock `MOCK_IMAGE_MODE=url`。

### F12. 输出文件名不能只靠 toSandboxPath（2026-11-04）

- 现象：模型给 `会议 纪要 #1 100%` 时，`#`/`%` 在分享/`file://` 里被当片段/转义，Windows 同步也可能炸；
  300 字符文件名会 `ENAMETOOLONG`，而审批卡已经显示了原名。
- 原因：`toSandboxPath` 只防目录穿越，不做文件名可移植性。
- 处理：`lib/filenames.ts` 统一 `sanitizeFileName/sanitizeSandboxPath`（NFC、CJK/空格/`._-` 保留，
  `#%/\:*?"<>|`+控制字符→`_`，码点截断，冲突扩展名替换），生成工具与审批卡共用；
  `toSandboxPath` 仍是唯一安全边界。
- 验证：`test/filenames.test.ts` + `docs.test.ts` 集成；磁盘名 `docs/会议 纪要 _1 100_.docx`。


## H. UI / RN

### H1. `Rendered more hooks than during the previous render`

- 现象：打开抽屉直接崩，红屏指向组件。
- 原因：`useState` 写在了提前 `return null` 之后（`SessionDrawer`）。
- 处理：所有 hooks 放在第一个条件返回之前。
- 验证：抽屉反复开合不崩。

### H2. RN `Modal` 在真机上不弹

- 现象：点「选择提供商」没反应，状态改了但界面无变化。
- 原因：Android Modal 在部分 ROM/层级下不显示（未深究）。
- 处理：改成**页内展开**（inline picker），少一层原生弹层。
- 验证：点「选择」出现搜索列表。

### H3. `Pressable` 行点了没反应

- 现象：设置/表单里的行按了没触发，但按钮能点。
- 原因：行内 `Pressable` 在 ScrollView 里的手势与样式组合不稳定（未复现根因）。
- 处理：交互行改用已验证的 `Btn`；或给 `Pressable` 加 `onPressIn` 兜底。
- 验证：真机点按有反馈、状态变化。

### H4. 流式输出每个 delta 都 patch

- 现象：长回答时代码侧每 token 触发一次 store 更新。
- 历史处理：U3 曾计划 32ms 合并；实际先后试过 50ms 定时器、requestAnimationFrame（约 16ms）。
- 现状（2026-11-04）：`queueMicrotask` + chunk 数组缓冲，同一事件栈内的 token 合并；Markdown 只重解析 stable/tail。
- 结果：主链路已收口，工具密集长流和真机滚动验证通过；剩余 20 分钟 soak 见 **H7**。

### H5. adb 点击坐标与截图不一致

- 现象：按截图坐标点不中。
- 原因：截图被缩放（如 1272→871）或屏幕旋转/分屏。
- 处理：按原始分辨率换算（1.46×）；坐标算完先在截图确认边界。
- 验证：点击后界面按预期变化。

### H6. 键盘把输入区顶飞 / 遮住

- 现象：多行输入或中文候选栏弹出时布局跳动。
- 原因：`adjustResize` + 自定义避让叠加。
- 处理：统一走 `SmoothKeyboardAvoid`；底部安全区单独留；不重复加 padding。
- 验证：1–6 行输入、中文候选都不遮。

### H7. 长会话流式仍抖 / 思考重复（2026-11-04 主体已修，2026-11-06 soak 通过）
**现象**

- 20+ 分钟的长任务，思考或正文输出时界面一跳一跳，不是连续流；
- 同一段思考出现两份（一份灰色已完成、一份蓝色思考中）；
- 退出重进后正在进行的思考消失，或下面又冒出一段；
- 列表页状态/预览不跟手，详情页和列表页状态割裂；
- 极端情况下 JS 线程卡死、App 被系统杀掉。

**已确认的根因**

1. **快照 + 实时双回合**：`sessions.get` 的落盘回合和 `block.appended` 的实时回合 id 不同；宿主快照没有 runId 时，客户端只能按内容/时间猜，猜错就出现两份。
2. **active 状态挂在 turn 上**：`ThinkingRow` 的 `live` 曾按整个 streaming 回合传给所有 thinking block，所以同一轮所有思考段都显示“思考中”。
3. **重复 block**：快照里是前半段、实时里是完整段，id 和全文都不相等，普通按 id/全文去重认不出来；需要“前缀相同即同段”的合并。
4. **渲染成本**：`block.text += delta` 是 O(n²) 字符串复制；每个 token 全量 `parseMarkdownBlocks`；整个消息列表用 `ScrollView`，最后一行不断长高。
5. **布局竞争**：最后一行长高、键盘避让、用户滚动三方同时改 offset；Android 上即使每 token 更新，也会表现为跳动。
6. **状态不同步**：`run.started/finished` 只改 detail，不改 `sessions` 列表；`refreshSessions` 也不收口 detail 里残留的 streaming 回合。
7. **缓存脏数据**：重装/恢复后 UI 缓存可能还指向旧模型 id（如 `flash`），发消息 1 秒内被宿主拒绝，表现为“出错”。
8. **实时 block id 跨步骤撞车**：每个 assistant-stream 步骤都从 `block index 0` 重新开始，但 runId 不变；实时 id 会重复，多个步骤的思考可能被合错/重复。
9. **追底状态被测量修正误伤**：仅靠 offset 变化判断用户上滑，会被 FlatList 动态测量修正误触发；跳到底部按钮又放在键盘 padding 区域，键盘弹出时被盖住。

**第一轮已做（历史）**

- 渲染前 `cleanTurns`：连续同 run/同 streaming 的 assistant 回合合并，重复 text/thinking 按内容去重，空 thinking 丢弃；
- `sameBlock` 对 thinking 加前缀判定，保留更长的那份；
- 只有最后一个 thinking block 显示“思考中”，之前显示灰色“思考”+首行预览；
- `run.started/finished` 同步 `sessions`；`flushDeltas` 每次 flush 同步列表 preview；
- `queueMicrotask` 逐 token 提交；Markdown 只全量解析 stable 前缀，tail 逐 token 解析；
- 修复缓存模型 id 校验（不在 models.list 就回退宿主默认）；
- 重新打包 bridge、卸载重装 APK，rootfs 里已确认是新 bridge。

**2026-11-04 收口**

- 新增 `app/src/protocol/turns.ts`：桥和客户端共用 canonical runId / blockId、同 run 合并和跨 run 隔离；删除 UI 层逐 token 去重。
- 桥的 `run.started/finished`、turn、快照投影统一使用 `turn:<n>`；实时 block id 改为 `<runId>:live:<step>:b<index>`，步骤间不再撞车。
- `sessions.get/rename/setPermission/setModel` 都合并当前 live 回合；活跃会话不再把未结束回合标成 done。
- store 的 delta 改成 chunk 数组，微任务 flush；只替换活跃 turn/block 引用；`replace`/`block.updated` 也改成不可变更新。
- `TurnView`、`AssistantTurn`、`ThinkingRow`、`ToolRow`、`MarkdownView`、稳定块列表全部 memo；stable/tail 分开渲染。
- `ChatScreen` 换 `FlatList` + footer blankSpace；follow 状态机要求真实触摸 + `onScrollBeginDrag` 才冻结，避免程序滚动/测量修正误判。
- “回到底部”移入列表容器，键盘弹出时仍在 Composer 上方。
- 新增 `test/stream-turns.test.ts` 与 `scripts/stream-replay.ts`；10 万 delta 回放通过。

**后续观察**

1. [x] **20 分钟 / 90 分钟真机 soak**：2026-11-05 20 分钟通过；2026-11-06 90 分钟、109 轮、
   PSS 349→615MB、无 OOM（I10）。
2. [x] **APK 直装**：设备已统一 release 签名，`adb install -r` 覆盖升级保留数据。
3. **VirtualizedList 警告**：真机仍偶发 `large list slow to update` 警告，暂不阻塞交互；
   后续结合 >200 轮长上下文再调窗口参数。

**验证方式**

- 新会话发 20+ 分钟任务；
- 流式期间：只应有一个蓝色“思考中”，其余灰色带预览；
- 上滑应停住，不自动追底；回到底部后再跟随；
- 退出重进：live 思考不丢、不重复；
- 结束后：一个“已完成”、一个用时、列表 status=idle；
- 观察 `adb logcat -s ReactNativeJS` 是否有 duplicate key / 长任务 OOM。

本轮真机已验证：工具密集回合无重复思考；流式中上滑 6 秒内容不动；回到底部按钮可见且可点击；退出重进无重复。

### H8. 切到轻引擎默认后“未连接”（2026-11-04，2026-11-05 已修）

- 现象：旧设备只配过 proot 账号/凭据，没有轻引擎渠道；冷启动首页显示「轻引擎未就绪」，
  `onTrimMemory`/空闲回收掉 proot 后界面停在「重连中」。
- 原因：轻引擎是独立的 OpenAI 兼容渠道（SecureStore 里的 baseURL/apiKey/model），
  旧版本默认直连 proot，从来没配过；不是 1.2 的回归。
- 处理（2026-11-05 已修）：无配置冷启动自动打开配置页；账号已登录时直接读 dsh 账号 token
  （`x-dsh-auth-token`），**不需要 API Key**；也可点「先用完整模式」并记住选择。
  不要为了这个把 proot 改回自动连接（违反 1.2 验收）。
- 验证：无配置自动弹页；账号模式 `[light] ttft=1296ms`；切回轻引擎成功。

## G. 调试

### G1. 引擎日志在哪

`files/logs/engine.log`；`adb shell run-as cool.cnb.dshpalm tail -f files/logs/engine.log`。

### G2. JS 错误在哪

`adb logcat -s ReactNativeJS`；红屏会打印组件栈。

### G3. 桥/引擎端口

- 桥 8788（WS）、dsh 8787（HTTP）。
- 本机调试：`adb forward tcp:18788 tcp:8788` / `tcp:18787 tcp:8787`。

## I. 构建、安装与运行时补充

### I1. debug APK 改了 JS 但界面没变

- 现象：`assembleDebug` + `install -r` 后，代码改动没生效；设备上仍是旧界面。
- 原因：debug 包优先加载 Metro 缓存的 `files/BridgelessReactNativeDevBundle.js`，
  不是 APK 里的 `assets/index.android.bundle`；缓存时间可能早于改动。
- 处理：
  1. 起 Metro（`npm --prefix app start`）+ `adb reverse tcp:8081 tcp:8081`，再重启 App；
  2. 或删掉 `files/BridgelessReactNativeDevBundle.js` 后重启（会回退到 APK 内 bundle）；
  3. 发布/独立使用打 release，避免 dev bundle 依赖。
- 验证：删缓存 + 无 Metro 启动，界面仍是新代码。

### I2. `INSTALL_FAILED_UPDATE_INCOMPATIBLE`（签名不一致）

- 现象：`adb install -r app-debug.apk` 报签名不一致，无法覆盖；`dumpsys package` 的 `lastUpdateTime` 不变。
- 原因：手机上装的包与本机 `debug.keystore` 不是同一套签名（换机器/换 agent 构建常见）。
- 处理：
  1. **不要直接卸载**（会丢会话/登录）；优先用 Metro 加载 JS 改动：`adb reverse tcp:8081 tcp:8081` + 起 Metro + 重启 App；
  2. 需要整包更新时：`run-as` 备份 `files` 与 `shared_prefs` → 卸载 → 装新包 → 还原数据；
  3. 长期：固定一台机器/一个 keystore 构建；release 已接专属 keystore（`scripts/gen-release-keystore.ps1`，
     产物 `keystore/release.jks` + `keystore.properties`，都 gitignore），见 TECHNICAL §9.3。
- 验证：`dumpsys package` 的 `lastUpdateTime` 更新；App 数据仍在。
- 注意：debug 包与 release 包仍是两套签名；release 覆盖 debug 包会失败，需按上面 2 或统一签名。

### I3. 中断后继续问，400 `tool_calls must be followed by tool messages`

- 现象：在审批卡/工具执行时点「结束回话」，再继续提问，模型返回
  `400 An assistant message with 'tool_calls' must be followed by tool messages…`。
- 原因：assistant 的 `tool_calls` 已经写进历史，但用户中断时工具还没执行完，
  对应的 `tool` 消息没写；下一次请求整段历史非法。`trimHistory` 也可能从中间截断。
- 处理：`light/history.ts` 在每次请求前清洗——给缺失的调用补
  `{role:'tool', content:'[已停止] 未执行'}`，丢弃孤立 tool 消息；中断时也主动补齐。
- 验证：原会话继续发消息不再 400，能正常进入 `list_dir` / `bash` 审批卡。

### I4. 默认 PATH 的 Node 20 让 e2e 的 before hook 不执行

- 现象：`npm run verify` 卡住或 e2e 报 `Cannot read properties of undefined (reading 'request')`，
  但单跑部分测试正常。
- 原因：当前 shell 的 `node` 可能指向 20.13（`/usr/local/bin/node`），
  `node:test` 的 `before` hook 在该组合下没有正常执行；项目要求 Node 22+。
- 处理：`PATH="/opt/homebrew/bin:$PATH" npm run verify`（Node 26），或 `nvm use 22`；
  长期在 `package.json` 加 `engines.node >=22`。
- 验证：e2e 的 before 成功，`npm run verify` 全绿。

### I5. `adb shell input text` 被中文输入法改写（2026-11-05）

- 现象：`input text 'create docx file docs/x.docx'` 落进输入框变成
  `Create啊small docx file at docs／verify－share。docx`（空格变“啊”、`/` 和 `.` 变全角）。
- 原因：注入的按键先经过当前中文 IME（Gboard/Sogou），被当作拼音/中文标点处理；`%s` 也会被转换。
- 处理：验证 UI 前临时禁用中文 IME（或 `ime set` 到英文 Gboard）；即使换了 Gboard，
  `input text python` 仍可能停在候选栏，断言前补一个 `keyevent SPACE` 提交（搜索词会被 trim）。
  更稳的做法是用 mock 模型/深链/直接调 native，不依赖 UI 输入。
- 验证：`uiautomator dump` 里出现原样的 `create docx file docs/verify-share.docx`。

### I6. release keystore.properties 的 UTF-8 BOM 让 Gradle 报 `Value is null`（2026-11-05）

- 现象：`assembleRelease` 在 `storeFile rootProject.file(keystoreProperties["storeFile"])` 报
  `A problem occurred evaluating project ':app'. > Value is null`，但 properties 里明明有 `storeFile=`。
- 原因：Windows PowerShell 5.1 的 `Set-Content -Encoding utf8` 写 BOM；Java `Properties.load`
  把 BOM 当成第一个 key 的一部分（`\uFEFFstoreFile`），所以取不到值。
- 处理：用无 BOM 的方式写（`[IO.File]::WriteAllText(..., New-Object Text.UTF8Encoding($false))`）；
  `scripts/gen-release-keystore.ps1` 已改，旧文件可手工去 BOM。
- 验证：`assembleRelease` 通过；`apksigner verify --print-certs` 显示 `CN=DSH Palm`。

### I7. 轻引擎账号模式 401（2026-11-05）

- 现象：轻引擎发消息 1 秒内失败，日志
  `[light] error kind=unauthorized status=401 … Authentication Fails (governor)`；
  ChatScreen 横幅显示「登录或 API Key 无效/已过期（401）」。
- 原因（2026-11-05 已定位并修复）：旧版本保存的轻引擎账号配置可能只有 `baseURL/model`，没有
  `authMode/authToken`；`resolveLightSetup` 只对 `authMode==='account'` 注入 token，结果轻引擎带着
  **auth=none** 去请求，必然 401。日志证据：`[light] auth=none base=https://api.deepseek.com/v1`。
  同一 token 在完整引擎和 PC curl（`x-dsh-auth-token` + `/v1/chat/completions`）都正常，所以不是 token 过期。
- 处理：`resolveLightSetup` 在“没有 apiKey 也没有 authToken”时自动 `loadAccountToken()` 补齐；
  并加脱敏日志 `[light] auth=account(n)/apiKey/none base=…`。恢复入口（401 横幅「重新登录」）保留，
  但它不是根因修复。
- 验证：修复后真机日志 `[light] auth=account(64) base=https://api.deepseek.com/v1`，ready=19ms；
  typecheck + verify 209 pass。

### I8. 审批未决时再发消息，出现重复 React key（2026-11-05）

- 现象：`create_docx` 审批卡未处理时又发一条消息，日志刷
  `Encountered two children with the same key, '.$r_mw3jn4bs_lhyo'`；界面上同一个 run 出现两个
  create_docx 行/两张审批卡，点“批准”很容易点错/失效。
- 原因：先生成的 assistant 回合和随后补发的回合共用同一个 runId（`r_…`），FlatList/TurnView 的 key
  用了 runId；`turnIdsFor`/`cleanTurns` 没有为“同 run 的后续回合”生成唯一 key。
- 处理（2026-11-05 已修）：`ChatScreen` 的 FlatList `keyExtractor` 改为
  `` `${turn.id ?? turn.runId ?? 'turn'}#${index}` ``，同 run 的多个回合不再撞 key；
  提交 `8ef85fa`，typecheck + verify 209 pass。
- 验证（2026-11-05 真机已完成）：重启 Metro/App 后复现「create docx → 不批准 → 再发 wait」，
  再点「拒绝」让同一 run 产出第二个回合；`adb logcat -s ReactNativeJS` 全程无 duplicate key，
  审批卡只保留一张。截图 `scratch/shots/10-rejected.png`。

### I9. 完整引擎切换 approval policy 的提示被当成用户消息（2026-11-05）

- 现象：能力门交接后完整引擎执行完，会话里多出一条用户气泡
  `The approval policy changed from "ask" to "never" (changed by the user).`；
  这不是用户输入，用户会以为是自己发的。
- 原因（初步）：交接把完整引擎 turns 原样并入逻辑会话；DSH 在切 `danger-full-access` 时
  会往会话历史写一条 user 角色提示，`ConversationLink` 只剥 handoff seed 回合，没过滤这类系统提示。
- 处理（2026-11-05 已修）：`handoff.ts` 增加 `fullSideTurns`，合并完整引擎回合时过滤掉以
  `The approval policy changed` 开头的 user 回合；只匹配这句固定文案，真实用户消息不删。
  原生完整会话（不经 ConversationLink）也在 `ChatScreen` 用 `stripEngineNoticeTurns` 过滤展示。
  单测 `handoff.test.ts` 两条：合并不误删真实用户消息、展示层只去 policy 提示。
- 验证：`npm run verify` 217 pass / 0 fail。真机 2026-11-05 23:59 重启 Metro/App 后打开原会话
  「检查 python 文档库版本」，policy 气泡已消失（截图 `scratch/shots/102-i9-filtered.png`）；
  原生完整会话与 handoff 合并两条路径都过滤。

### I10. 长会话 soak 内存（2026-11-05，观察）

- 20 分钟：light 会话 33 个回合 / 41 次流式调用后 PSS 623 MB（RSS 804 MB）；中途采样
  485 MB（12 回合）→ 531 MB（21 回合）→ 623 MB（33 回合）。Native 282→312 MB，Java 48→54 MB。
- 40 分钟复核（2026-11-05 22:08–22:48，新会话、deepseek-chat、chat-only 提示，49 轮）：
  PSS 461 MB 起步，稳定在 **430–501 MB**（37 分钟时 431 MB），RSS 600–683 MB，无 OOM/崩溃。
- 42.5 分钟复核（2026-11-05 22:58–23:40，用户要用手机主动停；52 轮、43 次采样）：
  PSS 391 MB 起步 → 30 分钟 524 MB → 峰值 546 MB（23:38）→ 结束 465 MB；RSS 566→722→638 MB；
  无 OOM/崩溃。两次 40 分钟级运行都是“涨一段再回落”，没有单调线性上涨。
- 说明 20 分钟那次的 623 MB 更像峰值/GC 抖动，不是线性泄漏。
- **90 分钟完成**（2026-11-06 00:11–01:42，109 轮、90 次采样）：PSS 349 MB 起步 → 14 分钟 465 →
  30–59 分钟 433–449 平台 → 74 分钟 556 → 结束 601–615 MB（峰值 644）；RSS 454→734（峰值 763）。
  无 OOM/崩溃，结束时会话仍可滚动/输入。形态是“随上下文增长的分段上涨”，不是每轮线性泄漏；
  单会话 90 分钟 soak 已跑通，后续只需在更长上下文（如 >200 轮）或图片/附件场景再观察。
- 附带：`VirtualizedList: You have a large list that is slow to update` 在 20 分钟那次出现 1 次
  （dt 1109ms，prevDt 24543ms）；duplicate key 全程 0。
- 推测：长回答（20 分钟那次最后一次 in:37155 tokens）留在 JS 状态与 Markdown 视图里，
  `ChatScreen` 的 FlatList 是 `removeClippedSubviews={false}` + `windowSize=9`；
  回合越多驻留的 native view/文本越高，但 40 分钟数据没有持续上涨。
- 下一步：90 分钟 soak 看是否线性上涨（40 分钟那次为回归 UI 主动停止，不算完成 90 分钟）；
  用 `dumpsys meminfo`/heap profile 区分「列表驻留」与「RN 泄漏」；必要时改
  `removeClippedSubviews`/窗口大小或给长会话做回合降采样。

### I11. 脚本点真机按钮点空（2026-11-06）

- 现象：`adb shell input tap x y` 看着点在发送/选项/批准上，界面没反应；键盘弹出后更容易点空。
- 原因：聊天截图预览按比例缩放（1272×2800 → 871×1918），按预览像素估坐标会偏 100+ px；
  键盘/输入框弹出后布局整体上移，旧坐标直接失效。
- 处理：先 `adb shell uiautomator dump /sdcard/window.xml` 拉回 XML，按目标节点 `bounds`
  算中心点再 tap；点击后截图确认状态，不连点。输入用 `adb shell input text`（空格写 `%s`）。
- 验证：2026-11-06 用 bounds 点发送/选项/批准，提问/审批/能力门三类卡片一次走通。

### I12. `verify` 偶发 ENOTEMPTY 清理失败（2026-11-06，已修）

- 现象：`npm run verify` 偶发 `ENOTEMPTY: directory not empty, rmdir …/dsh-palm-light-*/sessions`，
  单跑重试即过；首次 240 pass，第二次 240 pass / 1 fail，第三次又全绿。
- 原因：`test/light-engine.test.ts` 的 `after` 用 `rm(recursive)` 清临时目录时，测试内仍有
  异步落盘收尾，属于测试清理竞争，不是产品代码失败。
- 处理：已给 `after` 的 `rm` 加 `maxRetries: 5, retryDelay: 50`（Node 对 ENOTEMPTY 自动重试）。
- 验证：连续 3 次 `npm run verify` 均为 240 pass / 0 fail（数量以命令输出为准）。





### I13. 深色主题不能靠改 `colors` 常量（2026-11-06）

- 现象：只加一个主题开关、把 `theme.ts` 的浅色值换掉，界面不会整体变色；部分页面黑了但文字还是深灰，
  Markdown/审批卡仍是浅色。
- 原因：所有页面在模块加载时 `StyleSheet.create`，颜色是字面量快照；`MarkdownView` 还有模块级可变
  `styles` 和字号重建，`React.memo` 子组件不会因为父级重渲染自动更新。
- 处理：颜色拆到 `theme/palette.ts`，`ThemeProvider` 下发 palette；页面用
  `createStyles(theme)` + `useThemedStyles`；Markdown 用 `MarkdownStylesContext` 同时下发
  主题/字号/语法色；memo 子组件自己消费 context。深色主按钮用 `onAccent`（深色字），
  不要沿用白字；`onDanger` 在深色下也用深色字保证对比度。
- 验证：全局搜颜色字面量只剩 `theme/palette.ts`；Web 深色/浅色截图（设置、主题页、聊天、
  审批卡）；`npm --prefix app run typecheck` + `npm run verify` 全绿。


### I14. `device:regression` 的 uiautomator 偶发 flake（2026-11-06）

- 现象：偶发 `ERROR: null root node returned by UiTestAutomationBridge`，或抽屉已开但
  `waitFor('账号与设置')` 超时；重跑同一路径又通过。
- 原因：uiautomator 在窗口动画/输入法切换时拿不到 hierarchy，不是 App 崩溃。
- 处理：`scripts/device-ui.ts` 的 `dumpNodes` 已加 3 次重试（250ms）；`device:regression`
  支持 `DSH_PALM_PKG` 覆盖包名、显式用 `cool.cnb.dshpalm.MainActivity` 启动测试包。
- 验证：深色测试包跑到 9/10，剩余失败为 IME 候选和上述 flake；设备恢复后复跑。



### I15. 轻引擎图片视觉不要把 base64 落进会话（2026-11-06）

- 现象：如果直接把图片 data URL 写进 `history`，会话 JSON 会膨胀到几十 MB，重启/搜索/交接都变慢。
- 原因：`ChatMessage.content` 是持久化字段，而 OpenAI 的图片格式需要把 base64 放进请求体。
- 处理：历史只存 `imageFiles: [{path,mime}]`；`Agent` 在每次请求前用 `SandboxFs.readFileBuffer`
  读成 data URL，放在临时 `images` 字段；provider 再转成 `content` array，`imageFiles/images`
  都不外发。非视觉模型或超过 8MB/4 张/合计 16MB 时只给路径，正文明确提示。
- 验证：`test/light-engine.test.ts` 检查模型收到 image_url、会话 JSON 不含 `data:image`；
  `test/provider.test.ts` 检查 content parts 形状；`test/vision.test.ts` 覆盖降级/上限。

### I16. 完整引擎文件接口直接读 /root/work（2026-11-06）

- 现象：dsh 远程 API 没有 `fs.list/rename/delete`，完整引擎文件页一直显式 unsupported。
- 原因：桥本身跑在 proot 里，工作区 bind 在 `/root/work`，不需要再绕 dsh HTTP。
- 处理：新增 `engine/src/real/workspaceFs.ts`，桥直接读写 `/root/work`；路径必须是工作区绝对路径，
  拒绝 `..`、根目录改名/删除，列表跳过软链，500 条上限。UI 复用 FilesScreen。
- 验证：`test/bridge-workspace.test.ts` 覆盖列表/改名/删除/穿越/软链；桥补丁需
  `node scripts/build-bridge.mjs` 后重打 APK；真机已验 fs.list/delete，rename 由单测覆盖。

### I17. 完整引擎 delete/search 只能走 dsh 磁盘布局（2026-11-06）

- 现象：dsh 远程 API 没有 session/delete、session/search；强行做会在宿主内存里留下幽灵会话。
- 原因：会话持久化在 `$DSH_HOME/sessions/--<project>--/<encoded-id>/session.vN.jsonl.zstd`，
  上游没有删除 seam，搜索 FTS 默认还是 `:memory:` + `openAt: never`。
- 处理：`sessionFs.ts` 复刻 `projectKey`/`encodeSegment`，删除会话目录后加 250ms 二次确认，
  并在桥内用 tombstone 立即过滤列表/详情/搜索；搜索按需解多帧 zstd，复用 `projectRecords`。
- 验证：`test/bridge-session-fs.test.ts` 覆盖路径/代际选择/删除；`bridge-session-search.test.ts`
  覆盖标题/用户/思考/正文/片段。代价是首次搜索大历史可能接近客户端 15s 超时。

### I18. just-bash 进桥会拉原生 zstd/liblzma（2026-11-06）

- 现象：`node scripts/build-bridge.mjs` 报 `.node` 无 loader、`node-liblzma` 解析失败。
- 原因：`just-bash` 的 Node 入口带可选原生压缩依赖；桥只需要解释器和自己的 SandboxFs。
- 处理：`build-bridge.mjs` 用 esbuild plugin 把 `just-bash` 固定指向
  `dist/bundle/browser.js`；桥体积约 1.6MB，运行时不需要那些原生模块。
- 验证：桥构建通过；`shell.run` 的 pwd/ls/写拒绝由校验用例覆盖。

### I19. Android 16 局域网发现要组播锁和本地网络权限（2026-11-06）

- 现象：mDNS 广播存在，但手机 NSD 扫不到；或 Android 16 直接拒绝本地网络访问。
- 原因：Android 默认过滤组播；targetSdk 36 还要 `ACCESS_LOCAL_NETWORK`。
- 处理：HostService 启动时持有 `WifiManager.MulticastLock`，退出释放；manifest 加
  `ACCESS_LOCAL_NETWORK`/`CHANGE_WIFI_MULTICAST_STATE`，HostModule 提供按需请求。
- 验证：连接页「扫描局域网」应列出桥的 `_dsh-palm._tcp`；扫不到时仍可手填地址。

### I20. 设置里断开后连接页被设置页盖住（2026-11-06）

- 现象：HostScreen 点「断开当前连接」后仍停在设置页，看起来像按钮没反应。
- 原因：`disconnect()` 只设 `connectModalOpen=true`，但 `App.tsx` 先按 `view` 选屏，
  `view='settings'` 时不会渲染 ConnectScreen。
- 处理：`disconnect()` 同时把 `view` 置回 `main`；设置页断开后正常进入连接页。
- 验证：设置 → 宿主 → 断开，ConnectScreen 出现；重新进 App 轻引擎自动恢复。

### I21. mDNS 扫描不到：loopback / 权限 / Windows 防火墙（2026-11-06）

- 现象：HostScreen 点「扫描」一直空；Node 本机查询却能看到广播。
- 原因 1：`multicast-dns({loopback:true})` 只在本机回环广播，局域网网卡发不出去；
  改为 `loopback:false`。
- 原因 2：Android 13+ NSD 需要 `NEARBY_WIFI_DEVICES`；部分 Android 16 ROM 没有
  `ACCESS_LOCAL_NETWORK`，只 request 它会静默失败。现在先请求 NEARBY_WIFI_DEVICES，
  真机可见系统允许弹窗。
- 原因 3：Windows 防火墙默认拒绝入站 UDP 5353/ TCP 8788；本机测试中 PC 能 ping 手机，
  手机 ping PC 100% 丢包，mDNS 因此无法跨设备验收。要么加防火墙规则，要么换同一交换机/
  关闭 AP 隔离。
- 验证：手机允许附近设备权限后扫描仍空时，先查 `ping <pc>` 和防火墙，不要先怀疑代码。

### I22. 会话抽屉展开卡顿（2026-11-06）

- 现象：点左上角打开抽屉，展开瞬间明显掉帧；`dumpsys gfxinfo` 8 次开合
  Janky 6.42%（14/218），每次展开约 1 帧超时。
- 原因 1：抽屉关闭时整棵内容卸载，展开时一边启动 200ms 位移动画、一边挂载
  129 个原生 View 并 layout，挂载和动画抢同一帧。
- 原因 2：`renderToHardwareTextureAndroid` 在动画首帧申请整块面板纹理，
  首帧额外卡顿。
- 原因 3：每次 store patch 都重算 `sessionRows()`/筛选/分组；抽屉展开时
  HomeScreen 也订阅整份 store。
- 处理：Home 空闲 350ms 预挂载抽屉并保持挂载（关闭只移出屏幕，`pointerEvents`
  置 none）；首次未预挂载时等一帧再启动动画；去掉 backdrop/panel 的硬件纹理；
  `sessionRows`/搜索/筛选/分组改用 `useMemo`。
- 验证：同机同脚本 8 次开合 Janky **3.51%（8/228）**；单独 5 次展开均
  **0 janky frame**，5 次关闭 4 次 0、1 次 1 帧。`npm run verify` 全绿。

### I23. 页面切换像“雪花/闪白”而不是进入动画（2026-11-07）

- 现象：首页点会话进详情，旧页瞬间消失、新页先以 opacity 1 画一帧再变透明淡入，
  像换台闪屏；返回也没有方向。
- 原因：`ScreenFade` 在 `useEffect` 里才 `setValue(0)`，且 App 是单容器条件渲染，
  旧页在切页瞬间卸载；没有 push/pop 栈。
- 处理：`ScreenStack` 保留旧页做 24% 视差 + 新页右侧滑入；非当前页冻结 store
  订阅并 `display:none`；点会话先推空壳详情，`sessions.get` 并行。
- 验证：真机 push/pop 方向正确、返回保留首页滚动；每次 push 约 1 帧小 hitch，
  比原来的闪白大幅改善（见 [archive/52](archive/52-animation.md)）。

### I24. 「在电脑继续」把手机的锦囊 id 当成电脑预设（2026-11-09）

- 现象：手机轻会话长按 →「在电脑继续」→ 红字
  `session/create -> agent-preset/not-found | Unknown agent preset: light`，电脑 tab 没多会话。
- 原因：手机轻引擎的预设 id 是 `light`（`PRESETS` 里还有只读等），电脑宿主是
  `standard/ptc/minimal/cordis`；`pushSessionToComputer` 把 `detail.presetId` 原样传给
  `sessions.create`，桥又原样塞进 `session/create`，宿主直接拒绝。
- 处理：桥 `sessions.create` 先 `resolveHostPreset`——名字存在就透传，不存在落宿主默认预设
  （`agentPresets/list` 的 `isDefault`）；返回的 `session.presetId` 用解析后的 id。
  万一宿主仍拒绝，桥抛人话「电脑宿主没有锦囊「x」，可用：…」而不是原始 RPC 串。
  App 侧 `pushSessionToComputer` 也先按电脑 `caps.presets` 挑同名/第一个。
- 验证：`test/real-preset-fallback.test.ts`（假 dsh 对未知预设回 `agent-preset/not-found`）；
  真机手机轻会话推送两次都成功，电脑 tab 新增会话、预设落 `standard`，电脑 DSH 侧各跑 1 轮
  （测试后 `session/cancel`）。
- 顺带：电脑 DSH 的 `session/create` 没有 title 参数，会拿第一条消息自动起名；seed 首行是
  `[dsh-handoff:…]`，所以推送后要立刻 `sessions.rename` 回手机标题（实测立即改名不会被
  title-llm 覆盖，3/6/12s 复查仍是新名字）。

### I25. adb 模拟长按：`input swipe` 可以，`input motionevent` 会卡住整个面板（2026-11-09）

- 现象：用 `adb shell "input motionevent DOWN x y; sleep 1; input motionevent UP x y"` 长按抽屉行，
  菜单能弹；但之后抽屉里所有点击（菜单项、tab、行）全部无响应，只有返回键有效。
- 原因：`motionevent` 分进程注入，DOWN/UP 的 downTime 对不上，RN 侧 responder 收不到完整
  touch 流，整块面板停在“按下”状态。
- 处理：长按用 `adb shell input swipe x y x y-4 1200`（同点 + 2–4px、1000–1500ms）；
  两次 `motionevent` 只用来做单次探测，用完最好 force-stop 重开 App。
- 备注：`uiautomator dump` 在动画/连续帧（桌宠）时会 `could not get idle state`，
  失败后返回的是上一次的 `/sdcard/ui.xml`，别把旧 dump 当现状——以截图为准。

### I26. 锁屏 40s 后 adb 解不开，自动化会卡在安全锁屏（2026-11-09）

- 现象：`input keyevent 26` 关屏 40s，再 `input keyevent 224` + 上滑：截图全黑，
  `dumpsys window` 一直 `NotificationShade`、`dumpsys display` 先 `DOZE` 后 `ON`；
  实际停在 EMUI 锁屏（截图里只有时钟/AOD 和指纹圈），后续 UI 操作全部无效。
- 原因：短时间关屏（5s）唤醒后还能滑开；超过安全超时（约 30s+）进入需要指纹/密码的
  secure lock。`wm dismiss-keyguard`、`cmd statusbar collapse`、`locksettings set-disabled true`
  都不生效（`lockscreen.disabled` 仍是 0）。
- 处理：自动化不要长时间关屏；锁屏恢复验证要人解锁，或者设备本来就没设密码/已 root。
  锁屏期间可以继续验证「后台会话/桥重连」——电脑侧推消息仍然成功，只是手机不渲染。
- 验证：2026-11-09 soak 第 8 轮锁屏 40s，PSS 209→177MB；第 9–12 轮电脑侧仍 1.5–1.6s 完成。

### I27. soak 驱动里用 `Start-Process` 起桥会把 Node 卡死（2026-11-09）

- 现象：Node 脚本里 `execFileSync('powershell', ['-Command', "Start-Process node ... -PassThru"])`
  起桥后不再返回，整段 soak 卡在 `restart-up` 之前；桥其实已经起来（8787 健康）。
- 原因：`Start-Process` 起的 node 继承了 PowerShell 的 stdout 句柄，父进程等不到管道 EOF。
- 处理：用原生 `spawn(node, ['--import','tsx','engine/src/main.ts'], { detached:true,
  stdio:['ignore', fdOut, fdErr] })` + `unref()`；停桥仍可用 `Stop-Process`。
- 备注：设备锁屏/doze 时 `adb exec-out screencap -p` 也可能长时间不返回，soak 脚本要给它加超时
  （本轮最后一张 `soak-end.png` 就是卡在这，数据已经齐了）。

### I28. 远程 soak 的可用做法（2026-11-09）

- 手机停在电脑会话上，**由电脑侧通过桥 `sessions.send` 推消息**、手机只负责跟随渲染：
  不用碰中文 IME，也不需要 UI 输入（`input text` 会被输入法拆成候选词）。
- 完成判定轮询 DSH 的 `session/list`（`running` + `sessionStats.steps` 增加），比截图 OCR 稳。
- 本轮 12 轮：延迟 1.556–1.595s（median 1.576s），桥重启 2 次恢复 3.1s / 2.6s，
  PSS 223→168MB（峰值 273MB，锁屏后回落到 17xMB）。
- 产物：`scratch/soak-remote-2026-11-09.jsonl`、`scratch/soak-shots/`、
  驱动 `scratch/soak-remote.ts`、汇总 `scratch/soak-summary.ts`。

### I29. Wi-Fi 断开后服务端留半开连接，要发心跳清理（2026-11-09）

- 现象：手机切掉 Wi-Fi，App 约 6s 变橙（client 收到 socket 关闭、开始退避重连），但电脑侧
  `Get-NetTCPConnection -LocalPort 8787` 里那条 `192.168.1.2:xxxx` 一直 `ESTABLISHED`——
  手机发不出 FIN，桥不知道对端没了；反复切网会堆半开 socket。
- 处理：桥每 20s `ws.ping()`，上一轮没回 pong 就 `terminate()`（`aliveClients` Map）。
  RN/OkHttp 会自动回 pong：实测连续 3 个心跳周期同一条连接（remote port 不变）没被误杀。
- 验证：Wi-Fi 断开后 **t+35s** 半开连接消失（加心跳前一直挂着）；Wi-Fi 回来后 App
  **4.9s / 9.8s** 用新 remote port 重连，首页角标橙→绿。
- 产物：`scratch/wifi-outage-2026-11-09.jsonl`、`scratch/wifi-shots/`、`scratch/wifi-outage.ts`，
  截图 `scratch/shots/wifi-off-orange-2026-11-09.png` / `wifi-recovered-2026-11-09.png`。


### I30. 抽屉手势偶发只滑出一半（2026-11-09）

- 现象：从左侧滑出会话抽屉时，偶发停在半开，需要再滑一次或点按钮。
- 原因：`HomeScreen` 松手后启动一个 spring，`SessionDrawer` 的 `visible` effect 又对同一个
  `Animated.Value` 启动第二个 spring；两套配置不同，native driver 下互相抢值。
- 处理：抽屉动画只留 Home 一个 owner（`drawer` 状态 effect）；`SessionDrawer` 收到 `progress`
  时只消费、不再 spring；打开/关闭阈值与面板宽度抽到 `ui/drawerGeometry.ts`，两边共用。
- 验证：`test/drawer-geometry.test.ts` 覆盖 clamp/阈值；`npm run verify` 337 pass。

### H9. 中文输入法把 `/` 打成全角 `／`，命令面板不弹（2026-11-12）

- 现象：真机上输入 `/` 后面板不出现，输入框里是全角 `／`。
- 原因：Google 拼音等 IME 在中文模式输出全角斜杠，`commandQueryForDraft`/`parseSlashCommand`
  只认半角。
- 处理：`normalizeCommandSlash` 统一把 `／` 转 `/`；`looksLikeCommand` 供会话页/首页共用。
- 验证：`test/commands.test.ts` 的全角回归；真机 `／` 能开面板并执行 `/plan`。

### I31. 局域网扫描出手机本机 IP（`192.168.1.2:8788`）与回环校验（2026-11-15）

- 现象：连接页点击「扫描局域网」经常先扫出 `192.168.1.2:8788`（手机自己的 Wi-Fi IP），连上去其实连回手机 proot；手工填 SSH 转发 `ws://127.0.0.1:18788/ws` 又会被客户端拦截为本机地址。
- 原因：手机运行完整引擎时，单文件桥也会监听 `8788` 并随 UDP/mDNS 广播，而 `LanDiscovery.kt` 的 `probeRealBridge` 与 `getLocalIp` 没有过滤手机所有网卡 IP 和宿主类型 `kind`；`store.connect` 无条件拒绝 `127.0.0.1` 误伤了 Termux SSH 端口转发。
- 处理：
  1. `engine/src/real/server.ts` `/health` 与 `capabilities.host` 返回 `kind: 'desktop' | 'phone'`，当 `hostKind === 'phone'` 时 `advertise` 默认 `false`；
  2. `LanDiscovery.kt`（`getAllLocalIpv4Addresses()`、`probeRealBridge`）与 `host.native.ts` 双层过滤本机全部网卡 IP 及 `kind === 'phone'`；
  3. `store.connect(url, { allowLoopbackRemote })` 为 SSH 隧道放行 loopback，并在 `attach(..., 'remote')` 再次拒绝 `caps.host.kind === 'phone'`。
- 验证：`test/vault-sync-bridge.test.ts` 验证 `/health` 身份、`127.0.0.1` 默认拦截与 `kind === 'phone'` 回环拒绝；0.2.9 APK 需重编 Kotlin 生效。

### I32. 完整引擎切换提示「需要配对码」（4001）（2026-11-16）

- 现象：手机上切换到本机完整引擎（proot `ws://127.0.0.1:8788/ws`）时断开，提示「需要配对码」（WS close code `4001`）。
- 原因：
  1. `engine/src/real/main.ts` 收拢到 `engine/src/real/launcher.ts` 后，桥输出格式从 `配对码  123456` 改为 `配对码  : 123456`（中间多了冒号），导致 `HostRuntime.kt` 的 `PAIR_RE = Regex("配对码\\s+(\\d{6})")` 与 `store.ts` 的 `/配对码\s+(\d{6})/` 均匹配不到，无法自动带入 `?pair=`；
  2. `store.ts` 的 `ensurePairCode()` 在 `deviceKey` 或旧 `pairCode` 非空时会直接提前返回，连接 `LOCAL_WS_URL` 时如果本地保存过远程电脑的 `deviceKey`/`pairCode`，也会导致本机连接漏传或错传配对码。
- 处理：
  1. `HostRuntime.kt` 将 `PAIR_RE` 更新为 `Regex("配对码\\s*[:：]?\\s*(\\d{6})")`；
  2. `app/src/state/store.ts` 新增 `extractPairCodeFromLogs()`（兼容有无冒号并取最后一次匹配），`ensurePairCode()` 不再被已有 `deviceKey`/旧 `pairCode` 短路，且 `authEndpoint(LOCAL_WS_URL)` 优先采用本机宿主/日志提取的配对码。
- 验证：`test/approval-card.test.ts` 覆盖日志冒号格式解析与带旧 `deviceKey` 时的本机配对；`npm --prefix app run typecheck`、`npm run verify`、`:app:compileDebugKotlin` 通过。

### I33. 完整模式对话卡在「正在等待模型」或报请求超时（2026-11-16）

- 现象：切到本机完整引擎（proot）发消息时，回合长期停在「正在等待模型…」，或弹出 `请求超时：sessions.send` / `sessions.create` / `sessions.get`。
- 原因：
  1. `EngineClient` 默认 RPC 超时仅 15s，而 proot 冷启动恢复会话与 `sessions.send` 每次串行调用 `ensureRoutableModel`（`session/modelCatalog` + `session/list`）容易超过 15s；
  2. `sessions.send` 每次无条件拆掉重建 `session/follow` WebSocket（即使已在跟随同一会话），且 `DshRealClient.follow()` 没有断线重连、`handleFollowValue` 忽略 `snapshot` 帧里的终态 `turn/end`，一旦 mux 流闪断就永远收不到后续增量和收口；
  3. 完整引擎运行期 `store.ts` 缺少停滞兜底对账，首页 `startWith` 还可能把轻引擎尚未被覆盖的 `defaultModel` 错带给 proot `setModel`；
  4. proot 内 Node `v24` 在移动网双栈 DNS（IPv4 + IPv6）下若 `/etc/resolv.conf` 没有 `options timeout:2 attempts:2 single-request` 与 IPv4 优先顺序，且切网后未刷新 DNS，模型请求容易卡住。
- 处理：
  1. `engine/src/real/dshClient.ts`：`follow()` 改走带指数退避重连的 `openStream`，`snapshot()` 默认超时放宽到 12s；
  2. `engine/src/real/server.ts`：`startFollow()` 复用同会话活跃流；`handleFollowValue()` 从重连 `snapshot.records` 兜底收口已完成回合；`ensureRoutableModel()` 按会话缓存校验结果并设 3s 上限；
  3. `app/src/state/store.ts`：完整/远程连接将 `requestTimeoutMs` 设为 45s；`startWith()` 过滤非当前目录的轻引擎 `draftModel`；`send()` 超时时反查 `sessions.get` 确认是否已受理；新增停滞 8s 后的 `reconcileStalledRunIfNeeded()` 对账兜底；
  4. `RuntimeInstaller.kt` / `HostService.kt`：写入 IPv4 优先 + `223.5.5.5` 兜底 + `options timeout:2 attempts:2 single-request`，传 `NODE_OPTIONS=--dns-result-order=ipv4first`，并监听默认网络切换实时刷新 `resolv.conf`。
- 验证：`test/seq-reconnect.test.ts` 覆盖同会话流复用、mux 断线重连收口、发送超时反查与停滞兜底对账；需重编 `dist/dsh-palm-bridge.cjs`（APK 补丁）并重打 APK 生效原生层与桥，JS 对账与超时部分可先走 OTA。

### I34. 轻引擎禁用客户端联网导致无法搜索、历史区发送不贴底与输入卡顿（2026-11-16）

- 现象：
  1. 轻引擎开启 DeepSeek 内置工具后反而无法联网搜索；
  2. 用户上滑浏览历史消息（出现 `↓•`）时在轻引擎发送/插话，输入框会先卡一下再清空，且列表不会滚回底部；
  3. 联动会话在完整侧重连时 `events.since` 未传物理 `sessionId` 且盲目提前 `return`。
- 原因：
  1. `deepseekCaps.supportsDeepSeekWebTools` 对所有 `deepseek.com` 模型返回 `true`，且 `agent.ts` 随后移除了客户端 `web_search` / `web_fetch`。但实测仅有 `deepseek-flash` 支持 Chat Completions 内置 `deepseek_web_search`（`deepseek-v4-pro` 等会忽略并返回“没有联网工具”），且 `TOOL_CONTEXT_HELP` 仍指示调用已被删掉的 `web_search`，导致 `deepseek-flash` 也可能转调 `bash`；
  2. `ChatScreen.tsx` 的 `send()` 等到 `await store.send(text)` 落盘结束后才 `setDraft('')`（与 `Keyboard.dismiss()` 动画重叠造成输入卡顿），且未复位 `following.current = true` / `setShowJump(false)` / `scrollToLatest(false, true)`；
  3. `store.ts` 的 `syncActiveSessionAfterRecovery()` 向 `events.since` 传了逻辑 `currentId`（而非 `physicalIdFor(currentId)`），并在回放完事件后即使仍处于 `running` 也直接 `return`，跳过 `sessions.get` 快照对账。
- 处理：
  1. `deepseekCaps.ts` 新增 `supportsDeepSeekBuiltinWebTools`（仅 `deepseek-flash` 启用内置 `deepseek_web_search`）；`agent.ts` 始终保留客户端 `web_search`/`web_fetch`（本身带 DeepSeek `/v1/tools/search` Tier-0 与百度/360/夸克/DDG/WebView 回退），若内置工具流返回 `400`/`422` 则本轮自动退回纯客户端工具重跑；`provider.ts` 允许仅含 `server_tool_calls` 的分片；
  2. `ChatScreen.tsx` 发送时同步乐观清空 `draft`（失败再回填）、解除 `showJump`（关闭 `maintainVisibleContentPosition`）并立即 + 延迟补帧贴底滚动；
  3. `store.ts` 的 `syncActiveSessionAfterRecovery()` 改传 `physicalId`，回放后若会话仍在 `running`/`waiting_approval` 则继续落回 `sessions.get`。
- 验证：`test/deepseek-chatbot.test.ts` 与 `test/seq-reconnect.test.ts` 新增回归用例。

### I35. 已有丰富内容的会话中打字与继续对话卡顿（2026-11-16）

- 现象：在新会话里很流畅，但打开已有较多历史 Markdown/工具/文件记录的会话后，在输入框打字、切后台/点发送或接收流式回复时明显掉帧卡顿。
- 原因：
  1. `ChatScreen` 的 `renderTurn` 依赖 `[..., running, session.turns, session.updatedAt]` 且为每个可见回合现场构造 `onApprovePlan`/`onToggleSpeak`/`onRegenerate` 内联闭包，同时随处回溯扫描 `session.turns`，彻底击穿 `TurnView` 的 `React.memo`，导致每次 64ms 流式 delta 和发送切态都全量重渲染所有可见历史 `MarkdownView`；每个已完成回合还常驻挂载 `<ShareTurnSheet>` Modal；
  2. `draft` 输入态放在 `ChatScreen` 顶层，每次按键触发整个会话页（`Header`、`FlatList`、`PlanReviewSheet` 等）全量重协调；
  3. `App.tsx` 与 `ChatScreen.tsx` 直接订阅全量 `useStore()`，受 `sessions` 预览与无关全局更新波及；
  4. `MarkdownView` 在流式换行新增段落时对整段 `split.stable` 重建 section，行内 `parseInlineTokens` 缺缓存；
  5. 键盘弹出时触发 `keyboardWillShow` + `keyboardDidShow` + `180ms` 三重带动画 `scrollToEnd`，以及 `store.persistUiCache()` 在 `send`/`session.updated`/`run.finished` 同步 `JSON.stringify` 大对象阻塞主线程。
- 处理：
  1. `ChatScreen.tsx` 抽出 `ChatComposerArea` 隔离输入态 `draft`，并用细粒度 `useStoreSelector` 替代全量 `useStore()`（`App.tsx` 同步收敛）；
  2. 新增 `app/src/lib/chatTurnMeta.ts` 的 O(N) `buildChatTimelineMeta()` 预计算邻接用户回合与 `/plan` 生命周期，去掉 `renderTurn` 全部内联闭包；`TurnView.tsx` 补精确 `areTurnViewPropsEqual`、按需/局部订阅 `running` 与懒挂载 `<ShareTurnSheet>`/`<TableModal>`，恢复历史回合 100% memo 命中；
  3. `MarkdownView.tsx` 为 `parseInlineTokens` 增加 256 项有界 LRU 缓存，并为 `ContinuousProseText` / `MarkdownBlock` 增加结构对比 comparator 固定已完成段落；
  4. `ChatScreen.tsx` 简化键盘单次非动画贴底并调优 `FlatList` 批渲染（`windowSize={5}`、`maxToRenderPerBatch={4}`、`updateCellsBatchingPeriod={32}`）；`store.ts` 新增 `schedulePersistUiCache()` 350ms 防抖合批与 `onAppBackground()` 立即 `flushPersistUiCache()`。
- 验证：新增 `test/chat-perf.test.ts`，`npm --prefix app run typecheck`、`node scripts/build-bridge.mjs` 与 `npm run verify` 通过；对齐 `0.2.12`（`versionCode 32`）打包。

### I36. 思考/过程折叠收起时下方正文闪烁跳回，流式思考展开卡顿（2026-11-17）

- 现象：收起 `ThinkingRow` 或已完成过程折叠区时，下方 `MarkdownView` 正文会先闪一下并跳回展开前位置；流式生成思考期间展开/收起同样掉帧卡顿。
- 原因：`useCollapsibleMotion` 在 `useEffect`（渲染提交之后）调用 `LayoutAnimation.configureNext()`，同时把 `setRenderBody(false)` 延迟到 140ms `Animated.timing` 结束后才执行——前 140ms 节点高度并未缩减，而在流式 64ms token 刷新的场景下，挂起的 `LayoutAnimation` 又碰撞到 `ScrollView`/列表重排与 `6000` 字 `<Text>` 重排版，在 Android Fabric 上造成兄弟节点闪烁跳变与掉帧。
- 处理：改造 [TurnView.tsx](file:///d:/dsh-palm/app/src/ui/chat/TurnView.tsx) 的 `useCollapsibleMotion`——使 `renderBody` 与 `open` 严格同步，移除延迟卸载、`translateY: -6` 与列表内原生 `LayoutAnimation`，保留 `useNativeDriver: true` 箭头旋转与展开淡入；`ThinkingRow` 流式实时窗口收敛为最近 `2400` 字符。
- 验证：`npm --prefix app run typecheck`、`npm run verify` 全绿；并打入 `0.2.13` / `0.2.14` 签名包。

### I37. 分享长图表格右侧大块空白与表格截断（2026-11-17）

- 现象：包含表格的回合使用「分享 → 长图卡片」保存后，图片右侧出现整条宽空白，表格文本仍被截断，顶部还带有交互工具栏。
- 原因：[TableView](file:///d:/dsh-palm/app/src/ui/MarkdownView.tsx) 用 `<ScrollView horizontal>` 包裹较宽的 `tableGrid`；原生 [HostModule.kt](file:///d:/dsh-palm/app/android/app/src/main/java/cool/cnb/dshpalm/host/HostModule.kt) 的 `computeFullBounds()` 递归累加子视图完整宽度把溢出视口的宽度算进导出位图，但绘制阶段 `HorizontalScrollView` 又按自身可视边界裁切内容，产生“画布被撑宽 + 内容被裁掉”的双重现象。
- 处理：新增 [tableLayout.ts](file:///d:/dsh-palm/app/src/ui/markdown/tableLayout.ts) 的 `computeShareTableWeights()` 按列视觉宽度分配比例 `flex`；`MarkdownView` 新增 `forShareCard` 模式，在 [ShareTurnSheet.tsx](file:///d:/dsh-palm/app/src/ui/chat/ShareTurnSheet.tsx) 中隐藏交互操作栏、移除横向 `ScrollView` 并让表格/代码块 100% 宽度自动折行；同时在 `HostModule.computeFullBounds(view, isRoot)` 中限制非根节点 `HorizontalScrollView` 不撑宽整张画布。
- 验证：新增 [markdown-stream.test.ts](file:///d:/dsh-palm/test/markdown-stream.test.ts) 列宽权重用例；Kotlin 与 RN 类型编译通过。

### I38. 完整模式报 `Cannot read properties of undefined (reading 'workspace')` 且工作区只剩 1 个（2026-11-18）

- 现象：在已有会话/工作区历史的设备切换到「完整模式」发送消息，首页报红字 `Cannot read properties of undefined (reading 'workspace')`，且工作区抽屉只见 1 个默认工作区。
- 原因：
  1. 查阅 `dsh-workspace` 源码确认：`workspace/initializeDefault` 仅在「会话与工作区注册表均为空」或 `defaultWorkspaceId` 仍有效时才返回 `{ workspace }`，**在已有历史记录而 `defaultWorkspaceId` 为空时会合法返回 `undefined`**；而桥端 [server.ts](file:///d:/dsh-palm/engine/src/real/server.ts) 直接读 `ws.workspace.workspaceId`（及 `workspaces.create` 读 `created.workspace`）触发 V8 空指针异常。
  2. `fetchWorkspaceViews()` 原 4s 超时且失败后直接用空数组覆盖 `workspaceList`（并经 `refreshWorkspaces` 清空客户端 `workspaceCache['phone-proot']`），导致侧栏仅余轻引擎的 1 个 `/workspace`；若切到完整模式时误传轻引擎合成 id `'workspace'` 也会导致建会话异常。
- 处理：`server.ts` 放宽 `workspace/follow` 超时至 8s、仅收到 `baseline` 时更新列表，在 `sessions.create` 忽略合成 `'workspace'` id 并按「`initializeDefault` → `workspaceViews` 匹配 → `workspace/create` 自动注册目录」三级安全回退；`store.ts` 屏蔽向完整引擎传 `'workspace'` 并在新建工作区时同步 `workspaceCache`。
- 验证：[real-bridge-parity.test.ts](file:///d:/dsh-palm/test/real-bridge-parity.test.ts) 新增 `initializeDefault` 返回 `undefined` 与轻引擎 `'workspace'` id 回归测试，重新打桥并编译通过 `0.2.14` 正式签名 APK。

### I39. RN 0.88 使用 `fetch(FormData)` 调用 DeepSeek ASR 报 `Unsupported FormDataPart implementation`（2026-11-20）

- 现象：完整模式配置 DeepSeek API Key 后，点击语音输入录音结束上传转写时报错 `Unsupported FormDataPart implementation`；朗读 TTS 在二进制读取环节同样不稳定。
- 原因：React Native 0.88 的 `FormData` 文件分片与新网络层实现存在兼容缺口，且 JS 侧读取大段二进制 WAV 音频进内存再经 bridge 写盘效率低。
- 处理：在 [HostAudio.kt](file:///d:/dsh-palm/app/android/app/src/main/java/cool/cnb/dshpalm/host/HostAudio.kt) 与 [HostModule.kt](file:///d:/dsh-palm/app/android/app/src/main/java/cool/cnb/dshpalm/host/HostModule.kt) 中实现原生 `uploadAudioMultipart`（RFC-7578 后台线程流式上传本地 WAV）与 `synthesizeTtsToFile`（直接将响应二进制流写至 `cache/tts/` 后播放）；另注意 Kotlin KDoc 中勿出现 `/*`（如 `cache/tts/*.wav`）以免触发嵌套块注释编译报错。
- 验证：`0.2.19` 真机实测 DeepSeek ASR 语音识别与 TTS 朗读均恢复正常；单测覆盖 `speech.ts` 原生回调通道。

### I40. Metro 优先解析 `.ts` 吞掉 `.native.tsx` + Bridgeless Fabric 返回空 ViewManagerConfig 导致 AGSL 动效背景不可见（2026-11-20）

- 现象：新增 `SeasideShaderView.ts`（Web 降级空桩）与 `SeasideShaderView.native.tsx`（Android AGSL 原生视图）后，打包安装到 Android 16 真机，碧海晴空页完全看不到 AGSL 果冻海动态背景。
- 原因：
  1. Metro 默认 `sourceExts` 中 `.ts` 排在 `.tsx` 之前，对于 `import './SeasideShaderView'`，Metro 命中通用 `SeasideShaderView.ts` 后直接返回，完全跳过了平台专用 `SeasideShaderView.native.tsx`；
  2. RN 0.88 Bridgeless Fabric 模式下 `UIManager.getViewManagerConfig('DshSeasideShaderView')` 会返回 `null`，旧代码据此误判原生视图未注册而退回静态渐变。
- 处理：严格使用同名同扩展名配对 [SeasideShaderView.ts](file:///d:/dsh-palm/app/src/ui/components/SeasideShaderView.ts) + [SeasideShaderView.native.ts](file:///d:/dsh-palm/app/src/ui/components/SeasideShaderView.native.ts)，并将支持判定改为 `Platform.OS === 'android' && Platform.Version >= 33 && Boolean(NativeModules.DshPalmHost)`。
- 验证：`test/seaside-backdrop.test.ts` 回归锁定文件配对与降级行为；`0.2.21` 真机截图确认 AGSL 果冻海与日光焦散正常渲染。

### I41. 对话运行中切后台再切回停滞卡死且等待耗时归零（2026-11-21）

- 现象：无论轻会话、完整·临时、完整·待回轻还是原生完整会话，在回答生成期间把 App 切到后台过一段时间再回来，界面停在切走前的文字不再推进，等待耗时从 `0s` 重新计数，一直卡死。
- 原因：
  1. `HostService.kt` 虽已启动前台保活通知，但未持有 `PowerManager.PARTIAL_WAKE_LOCK`，在 ColorOS 等省电 ROM 息屏/后台策略下 CPU 被挂起；
  2. 回前台恢复逻辑只处理了部分连接态，未对 4 种会话形态统一做 WS 探活/重连 + 快照终态对账 + 僵尸流清理 + 挂起自动回轻重试；
  3. `TurnView` 耗时心跳计时状态放在组件本地，回前台重渲染时基准时间被重置。
- 处理：`HostService.kt` 在活跃运行期间持有 30 分钟上限的 `PARTIAL_WAKE_LOCK`；`store.ts` 重构 `onAppForeground()` 全链路恢复对账与 `lastStreamActivityAt` 权威时间戳。
- 验证：`test/background-resume.test.ts` 覆盖 4 种会话态切后台恢复、僵尸流自愈与耗时连续性，打入 `0.2.21`。

### I42. 长会话继续对话时输入框悬停卡在屏幕中部（2026-11-22）

- 现象：在内容较长的会话里继续输入并收起键盘，底部输入框会稳定复现卡死在原键盘高度位置，无法回落到底部。
- 原因：[SmoothKeyboardAvoid.tsx](file:///d:/dsh-palm/app/src/ui/SmoothKeyboardAvoid.tsx) 在键盘事件到来时异步调用 `measureInWindow`，长列表在键盘收起瞬间触发布局重算，导致早先键盘打开期的 `measureInWindow` 回调晚于 `keyboardDidHide` 到达并覆盖 `avoidState`，把本已归零的 `paddingBottom` 又顶了回去。
- 处理：抽出纯计算函数 [keyboardAvoidMath.ts](file:///d:/dsh-palm/app/src/ui/keyboardAvoidMath.ts)，引入单调递增 `syncEpochRef` 丢弃过期回调；Android `keyboardDidHide` 时立即同步清零 `paddingBottom` 并附加 160ms 二次可见性核验。
- 验证：`test/keyboard-avoid.test.ts` 验证过期回调丢弃与收起即时归零。

### I43. 命令审批框静置 450 秒后同意卡死在「正在准备下一步」（2026-11-22）

- 现象：完整/轻模式弹出执行命令审批框，用户过 450 秒后才点允许，按钮消失但界面一直显示「正在准备下一步」且暂停按钮常亮卡死。
- 原因：轻引擎 `APPROVAL_TIMEOUT` 仅 5 分钟（300 秒），450 秒时审批早已被超时拒绝；完整引擎在长时静置后 WS 可能处于半开假连或远端 approval 已失效（返回 `not_found`），而 `store.resolveApproval` 未先探活重连，也没有对失效审批做状态收敛和自动续跑。
- 处理：将轻引擎 `APPROVAL_TIMEOUT` / `QUESTION_TIMEOUT` 放宽至 24 小时；`store.resolveApproval` 先 `verifyOrReconnect(3_500)`，批准后刷新 `lastStreamActivityAt` 并启动停滞看门狗，遇到 `not_found` 自动同步终态、停止僵尸运行态并在用户允许时自动续发继续指令。
- 验证：`test/approval-long-wait.test.ts` 全通过。

### I44. 会话列表与备份中出现 `(未命名会话)` 幽灵条目（2026-11-22）

- 现象：会话抽屉里出现若干标题为 `(未命名会话)` 的空会话。
- 原因：对真机备份包 `crabstack-backup-2026-11-20.zip` 取证定位到孤儿文件 `session-257d291d-e14a-4d93-a18f-76ffec08dbf4`（仅 412B 压缩包、5 个头部帧、0 条对话、`title: null`）——完整引擎在建会话未成功发首条消息时会在磁盘留下 0 轮空目录，随后被列表与备份同步原样带出。
- 处理：在桥端 `engine/src/real/server.ts`（`sessions.list` + `sessions.get` 首句标题兜底）、客户端 `app/src/state/sessionList.ts`（`mergeSessionRows`）及 `app/src/lib/vaultSync.native.ts`（跳过 0 轮轻 JSON 与 `< 600B` 仅头部 `.zstd` 文件）三层统一过滤。
- 验证：`test/unnamed-sessions.test.ts` 覆盖孤儿空会话拦截与历史正常会话保留。

### I45. 完整模式 `ask_user_question` 作答并切页后选态丢失且中止后误报 `aborted`（2026-11-25）

- 现象：完整模式下模型发出 `ask_user_question`，用户选中选项后切换到其他页面再返回，卡片变回未选中；强制停止后报错 `Error: ask_user_question was aborted before the user answered`。
- 原因：客户端重挂时快照重放把本地已提交但尚未落盘到 JSONL 的 `resolvedApprovals` 洗回未决状态，同时桥端等待问答结果期间缺少与审批终态的双向对齐。
- 处理：在 `engine/src/real/server.ts`、`project.ts` 与 `app/src/state/store.ts` 中持久化已作答状态并在 `session.get` / 快照对账时优先保留已作答标记，同时修复中断/超时边界状态收敛。
- 验证：`test/approval-long-wait.test.ts` 新增完整模式 `ask_user_question` 跨切页保持与中断收敛用例。

### I46. 切后台期间 JS `fetch` / `XMLHttpRequest` 网络流被挂起（2026-11-25）

- 现象：快速模式生成回答期间把 App 切到后台或锁屏，尽管 `HostService` 已持唤醒锁，RN JS 运行时的 `XMLHttpRequest` / `fetch` 流仍容易被系统网络省电策略挂起断流。
- 原因：Android 退后台后会冻结或节流 Web/JS 网络连接，仅靠切回前台补救无法真正做到后台持续不停跑完长任务。
- 处理：新增 [NativeSseClient.kt](../app/android/app/src/main/java/cool/cnb/dshpalm/host/NativeSseClient.kt) 在原生 OkHttp 线程运行 SSE 流并与前台服务 `HostService.kt`（补全 Android 14+ `onTimeout(startId, fgsType)`）联动；[transport.native.ts](../app/src/engine/light/transport.native.ts) 开启 `backgroundKeepalive` 时优先走原生 SSE。设置页点击「后台持续运行（不中断）」固定弹出引导弹窗提供系统电池设置直跳入口与开关控制。
- 验证：`test/background-resume.test.ts` + Kotlin 编译通过；待真机带充电/电池白名单联合验证。

### I47. Android 14–16 `MediaProjection` 回调注册顺序与桌宠悬浮窗自遮挡（2026-11-25）

- 现象：Android 14+（`targetSdk 36`）启用 `MediaProjection` 时若未先注册回调直接 `createVirtualDisplay` 会抛 `IllegalStateException`；截屏瞬间未隐藏 `FloatPetService` 会把悬浮球/扇形轮盘一起截入图片。
- 原因：Android 14 强制要求 `MediaProjection.registerCallback` 先于 `createVirtualDisplay`，且带 alpha 填充的 `ImageReader`（RGBA_8888）存在 `rowStride > width * pixelStride` 行对齐边距。
- 处理：在 [ScreenCaptureService.kt](../app/android/app/src/main/java/cool/cnb/dshpalm/host/ScreenCaptureService.kt) 中严格按 `registerCallback` → `createVirtualDisplay` → 按 `rowStride / pixelStride` 裁剪宽度的顺序输出 PNG；截屏前通过 `FloatPetService.kt` 的 `suppressedForCapture` 隐藏悬浮窗并在完成后恢复。
- 验证：Kotlin 编译全绿；`test/deep-link-pet.test.ts` 覆盖桌宠动作与深链不误关活跃会话。

### I48. 228 MB `sherpa-onnx` SenseVoice 模型备份膨胀与 API 类名差异（2026-11-25）

- 现象：官方 `sherpa-onnx-2.0.3.aar` 内 SenseVoice 配置类名为 `OfflineSenseVoiceModelConfig`（`useInverseTextNormalization`），且 228 MB 模型若放在普通 `filesDir` 会被 Android Auto Backup 与应用导出冗余打包。
- 处理：用 `javap` 核实 AAR 类签名，在 [OfflineAsrEngine.kt](../app/android/app/src/main/java/cool/cnb/dshpalm/host/OfflineAsrEngine.kt) 中将模型与 `tokens.txt` 存放在天然豁免系统备份的 `ctx.noBackupFilesDir/models/sensevoice-onnx`，配置 5 分钟闲置卸载与 `onTrimMemory` 释放；`sherpa-onnx-2.0.3.aar` 由 `scripts/fetch-sherpa-onnx.sh` 拉取并列入 `.gitignore`。
- 验证：`test/offline-asr.test.ts` + Gradle Kotlin 离线编译通过。

### I49. 同意审批后明显闪屏、正文流式结束切树闪烁与展开尾帧跳动（2026-11-30）

- 现象：会话详情页点击审批卡「批准 / 拒绝」瞬间卡片与列表出现明显闪屏跳动；长回复流式结束瞬间代码块/表格会闪一下；思考或工具展开到达尾帧时偶现 1 帧闪烁。
- 原因：
  1. **审批闪屏三重叠加**：[TurnView.tsx](../app/src/ui/chat/TurnView.tsx) 在 `completed` 与 `streaming` 分支分别使用了 `` `notice-${b.id}` `` 和 `b.id` 作为 key 导致 React 强制卸载重挂；[ApprovalCard.tsx](../app/src/ui/chat/ApprovalCard.tsx) 从交互态切只读态时 160–300px 按钮/选项区在 1 帧内直接消失并触发列表硬跳；[store.ts](../app/src/state/store.ts) 的 `resolveApproval` 与随后到达的 `approval.resolved` 事件连续触发 2–4 次 `patch`。
  2. **流式结束切树闪烁**：[MarkdownView.tsx](../app/src/ui/MarkdownView.tsx) 在 `flowing` 结束瞬间将两棵 `<MarkdownSectionList>`（`stable` + `tail`）卸载并重挂成一棵新的 `<MarkdownSectionList>`；且 [useSmoothedText.ts](../app/src/ui/streaming/useSmoothedText.ts) 在 render 期同步调 `setTailSpans` 触发每包双渲染。
  3. **展开尾帧闪烁**：[useCollapsibleMotion.tsx](../app/src/ui/chat/useCollapsibleMotion.tsx) 完成帧同时切换 `renderToHardwareTextureAndroid` 与 `position`，引发 Android Fabric 硬件图层重光栅闪烁。
- 处理：建立 [chatMotionLogic.ts](../app/src/ui/chat/chatMotionLogic.ts) + [chatMotion.tsx](../app/src/ui/chat/chatMotion.tsx) 统一动效基座；`store.ts` 合并单次原子 `patch` 并幂等去重；`TurnView` 统一 key 为 `b.id`；`ApprovalCardSlot` 实现锁高平滑原地坍缩变形并通知 `ChatScreen` 抑制硬跳；`MarkdownView` 改为单拓扑块列表合并增量解析；`useCollapsibleMotion` 拆离 GPU 透明度/位移层并移除硬件图层尾帧切换。
- 验证：`test/chat-motion.test.ts`、`test/collapsible-and-table.test.ts`、`test/markdown-stream.test.ts` 及全量 `npm run verify` 全通过。


