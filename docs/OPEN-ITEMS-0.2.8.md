# 锦囊 0.2.8 · 未完成项与后续验收

> 更新时间：2026-11-12
> 背景：0.2.8 已构建并覆盖安装到真机 PLR110；轻引擎、存储回收、启动不预热已验证。
> 本文只列**还没做完/还没真机验证**的部分，已完成项见 `docs/STORAGE.md`、`docs/STREAMING-FIX.md` 和 git 工作区。
> **下一次会话/晚上的操作清单见 [HANDOFF-2026-11-12.md](HANDOFF-2026-11-12.md)。**

## 0. 当前已验证状态

| 项 | 结果 |
|---|---|
| 真机安装 | `versionName=0.2.8`，`versionCode=28`，新 release 签名（SHA-256 `5D:07:32:30…`），APK 216.1 MB |
| 完整引擎首解压 | **通过**：rootfs 0s / payload 7s / Python 0s；日志 `token=`、`已连上真 dsh`、`bridge ready` |
| 完整引擎进程 | proot + node 各两组（引擎/桥），node RSS 约 372MB + 99MB |
| UI | 顶栏显示「完整模式」；无模型时提示登录/配置，引擎本身已连上 |
| 升级后 data | 958.52 MB（完整 runtime 已解压；含 Python/Office 层） |
| App PSS | 约 154.7 MB（完整模式下实测，含 UI/轻引擎；不含 proot 子进程） |
| 自动化 | `npm run verify` 428 tests / 428 pass / 0 fail（2026-11-12 本机） |
| 长流回放 | `npm run stream:replay -- 100000` 约 144ms |
| 构建 | 本机 release 签名 APK 成功：216.1MB，sha256 `9e7530ab…`；APK 内 payload sha256 `d8058301…`；**尚未上传 GitHub Release** |

> 2026-11-12：因换新 release keystore，旧 0.2.8（release 签名 `50:DE:06…`）无法覆盖安装；
> 经用户确认后卸载重装，旧 data/会话/凭据未保留。新安装为全新数据，完整引擎首解压 smoke 已通过。
> Python/Office 运行时 smoke 已在登录后跑通（见第 1 项）。

---

## 1. P0：完整引擎裁剪版首次 smoke（已通过，发布阻塞解除）

**2026-11-12 真机结果（PLR110，新 release 签名 APK）**：

- 首次点「完整模式」后：`rootfs.bin` 3413 条目 0s、`payload.bin` 98124 条目 7s、
  `python.bin` 3960 条目 0s；`pruneRuntime` 释放 6MB；
- 引擎 `dsh web` 启动后打印 `token=…`，桥连接成功：`已连上真 dsh：0 个会话，4 个宿主预设`；
- `ps -A` 出现两对 proot+node（引擎 + 桥）；
- 顶栏切到「完整模式」，data 958.52MB，PSS 154.7MB；
- **没有出现 `MODULE_NOT_FOUND` / `运行时缺关键文件`**，0.2.8 的启动失败已确认修复。

**2026-11-12 追加（登录后）**：

- 普通消息：完整引擎 1 秒回复「你好！👋 今天有什么可以帮你的吗？」；
- Python/Office：完整权限下让模型跑 bash，`docx 1.1.0 / openpyxl 3.1.2 / pptx 1.0.2`
  全部 import 成功，并用 `io.BytesIO` 实际生成了 docx/xlsx/pptx，退出码 0；
- 期间发现并修复两个真机问题（修完已重打同签名 APK 覆盖安装，data 保留）：
  1. `python.bin` 里的 CRLF `xdg-user-dir` 覆盖 LF shim，导致 `workspace/initializeDefault`
     报语法错误；prepare 顺序改为 Python → Patch → Shims（见 PITFALLS C8）；
  2. `WAKE_LOCK` 权限缺失，后台活跃回合拿不到 wake lock；manifest 已补（PITFALLS E10），
     复测 logcat 已出现 `activeRun wakeLock acquired`；
- 轻出身自动回轻（OpenItem 2）真机验证：轻模式首页发一条会路由到完整的 bash/python 任务，
  完整桥出现会话 `Use bash to run py…`（1 轮 2 步），回答 `python3 printed 2` 回到轻会话，
  顶栏回到「轻」——light→full→appendImport→回轻整条链路通过；
- 最终安装的 APK：sha256 `9e7530ab…`（216.1MB，含 WAKE_LOCK / prepare 顺序 / 全角斜杠修复）。

**历史记录（本机静态修复）**：

- **已定位启动失败根因**：0.2.8 第一次裁剪按目录名删 `doc/test/spec/...`，把
  `opt/dsh/node_modules/yaml/dist/doc`（YAML 运行时模块）删了。`dsh-settings` 等启动时
  `import "yaml"` → `yaml/dist/index.js` → `require('./doc/Document.js')` → `MODULE_NOT_FOUND`，
  引擎进程直接退出，所以永远等不到 `token=`。
- 同一次裁剪还把 `node-pty/prebuilds/linux-arm64/pty.node` 当成非目标平台删了。
- **已修**：
  - `scripts/lib/prune-rules.mjs`：包根 + 运行时引用保护；原生 `.node` 只删
    win32/darwin/linux-x64/musl，`linux-arm64`/`linux_arm64`/`android-arm64`/`glibc` 保留；
    `.d.ts` 改用后缀匹配；
  - `RuntimeInstaller`：写 marker 前校验 `yaml/dist/doc/Document.js` 等必需文件；
    `cleanupStale()` 与 `install()` 共用锁，避免升级启动时并发删除 rootfs；
    `prepare` 失败会把具体缺文件原因写进 `host.error`；`READY_TIMEOUT` 40s → 60s；
  - 新增 `npm run runtime:prune:check`、`npm run runtime:verify`；
  - payload 已在本机重新裁剪：113.7MB（32707 条目），
    sha256 `d8058301c0885a343ca6ee9652bfd77861f0c6988db383a574f683c7cad75802`，
    本地 `runtime:verify` 三个资产全绿。
- ~~用新 payload 重打 APK、真机重解压 smoke~~：2026-11-12 已完成（见上）。

**当初为什么没完成**：切完整模式时无线 adb 反复掉线（设备未重启，但连接断开），没能确认
裁剪后的 `payload.bin` 能正常解压、dsh 能启动、Python/Office 能用。

**上一版现状（保留，已被上面的修复取代）**：

- payload 从 158.6MB 裁到 106.8MB（这一版就是起不来的那一版）；
- stage 629.9MB → 444.6MB；
- 删除了 `.d.ts/.map/tests/docs/.pdb/.exe/.dll/win32 prebuild/sharp wasm` 等；
- `RuntimeInstaller.VERSION` 是 `...-pruned1`；
- 旧 payload 备份在 `%TEMP%\payload-0.2.7-backup.bin`。

**当前（2026-11-12）**：

- payload 113.7MB（pruned2，32707 条目，sha256 `d8058301…`）；
- `RuntimeInstaller.VERSION = …-pruned2`；
- `linux-arm64` 原生模块和 `yaml/dist/doc` 均保留；
- `npm run runtime:verify` 三个资产通过；debug APK 已确认打入同一 payload。

**验收步骤**：

0. 本机先跑 `npm run runtime:prune:check && npm run runtime:verify`，再重打 APK；
1. 真机点「运行模式 → 完整模式」，等待解压/启动；
2. `adb logcat -s dsh-palm` 确认 HostRuntime 出现 `runtime 解压`、`engine ready`、`bridge ready`；
   如果出现 `运行时缺关键文件`，按日志里的路径重新裁剪 payload，不要再靠加超时掩盖；
3. `ps -A -o PID,PPID,RSS,NAME | grep node` 应出现 node + 桥；
4. 发一条普通消息，确认完整引擎有回答；
5. 跑一次 Python/Office smoke（`python3`、docx/xlsx/pptx 任一）；
6. 确认 `RuntimeInstaller.pruneRuntime()` 没有删坏 Python/Office；
7. 记一次 `cmd package get-package-storage-stats` 的 data 和 `dumpsys meminfo`。

**通过标准**：完整引擎正常回答、Python/Office 正常、data 约 0.7–0.8GB、无 crash。

**失败回滚**：`RuntimeInstaller.VERSION` 回退，`payload.bin` 用备份恢复，重新打包 APK；
先跑 `npm run runtime:verify` 和 `npm run runtime:prune:check`，再看 `logs/engine.log` 里的
`MODULE_NOT_FOUND` / `运行时缺关键文件`；不要用加超时来掩盖缺文件。

**相关文件**：

- [RuntimeInstaller.kt](app/android/app/src/main/java/cool/cnb/dshpalm/host/RuntimeInstaller.kt)
- [HostService.kt](app/android/app/src/main/java/cool/cnb/dshpalm/host/HostService.kt)
- [prune-payload.mjs](scripts/prune-payload.mjs)
- [STORAGE.md](docs/STORAGE.md)

---

## 2. P0：轻出身会话的完整租约自动回轻 + `appendImport`

**2026-11-12 已完成（JS/协议/测试），真机回归待做**：

- `ConversationLink` 增加 `origin: 'light' | 'full'`（旧 link 按
  `handoffDirection` / `lightSessionId` 推断，显式 origin 优先），持久化到 UI cache；
- 增加 `lease = { state: starting|running|waiting_approval|returning, attemptId, startedAt, runId? }`
  与失败现场 `pendingReturn = { fullSessionId, appendId, runId?, error?, attempts, at }`；
- 轻引擎新增 `sessions.appendImport`：
  - 在原会话**原地追加** turns/history，不新建、不截断、不改 title/preset/model/permission；
  - `appendId` 幂等（持久化 `importedAppendIds`），同一轮重试不会重复；
  - 按 seedMarker/seedTurnId 过滤交接 seed 与 approval policy 提示；
  - 完整侧缺 user 文本时用 `userText` 补一条，最终历史用户消息只出现一次；
  - 完整侧回合 id 加 `imp_<hash(fullSessionId)>_` 命名空间，避免跨完整会话撞 id；
- 自动回轻：`run.finished`（成功、无审批/后台任务、无在途回合）→
  完整侧 `sessions.get` → `appendImport` → `switchEngine('light')`（`keepFullWarm` 保留 proot 热备）→
  link 回 `activeSide='light'`、清 lease；`currentId` 不变；
- 取消/重试：手动切引擎或新回合会 `cancelAutoReturn`；失败写 `pendingReturn`，
  `retryPendingReturn()` 复用同一 `appendId`，切换失败/append 失败都不丢正文；
- 只有 light 出身自动回；full 出身（含完整 → 轻复制出来的）永不自动回；
- 标签：`sessionList.engineTagForLink` → `轻` / `完整` / `完整·临时` / `完整·待回轻`；
  ChatScreen / SessionDrawer / 只读横幅已接入；
- 自动回轻/探针走 `requestLightForReturn`：优先注入的 requestLight，其次常驻 `lightHost`，
  没有再懒建一个；**绝不把 appendImport 发给完整桥**；
- 测试：`test/append-import.test.ts`（9 条）+ `test/lease-return.test.ts`（13 条），
  `npm run verify` 428/428 通过（含插话/命令测试）。

**还没做**：真机上轻出身会话跑一轮完整后自动回轻、插话/审批并存、进程重启后
`pendingReturn` 重试的实际体验（需要真机；用户已明确稍后）。

**上一版描述（保留）**：

- 轻模式点完整角标不再自动交接/发 seed（已修）；
- 但轻会话临时用完整引擎跑完一轮后，**不会自动回轻**，标签仍会停在「完整」；
- 目前只能手动点「在轻引擎继续（摘要交接）」，它会走 `continueFullInLight` 复制出一个新轻会话；
- 完整出身会话已不提供切轻（按你的规则），但还没有持久化的 `origin` 字段做严格区分。

## 3. P1：Lite APK + 运行时按需下载包

**当前现状**：

- 仍是完整 APK（218MB）+ 裁剪 runtime；
- 完整引擎安装后 data 约 0.7–0.8GB（Linux + Node + Python 的硬成本）；
- 没做 Lite APK、runtime pack 下载/校验/解压/删除、`removeRuntime` 清理入口。

**目标**：

| 形态 | 目标 |
|---|---|
| Lite/纯轻引擎 | 100–150MB |
| 完整核心（不含 Office） | 450–560MB |
| 加 Office/Python | 550–650MB |
| 可选 Full APK | 约 700MB |

**实现要点**：

- 默认构建排除 `rootfs.bin/payload.bin/python.bin` 的 Lite APK；
- `scripts/build-runtime-pack.mjs` 生成 core/office pack；
- native `RuntimePackManager`：下载 → sha256 → 解压 → marker → 删包；
- `release.json` 增加 pack URL/size/sha256；
- 下载失败/空间不足/校验失败给可读错误；
- 提供「清理完整运行时」按钮；
- 已有 0.2.7 解压 runtime 的用户保留，不强制重新下载。

---

## 4. P1：插话的完整闭环

**2026-11-12 已完成（JS/测试 + 完整引擎真机），轻引擎长回答插话未单独回归**：

- 运行中发送（`sessions.steer`）**请求前**就插入本地乐观 user 回合
  （`meta.pending + steer`），气泡带「插话」标签；
- 宿主权威 user turn 到达 `block.appended` 时原位原子替换：
  只匹配 `role=user && meta.pending && steer`、文本空白折叠后完全相等、同文本 FIFO、
  不同文本互不吞掉；权威回合已在时间线时只删乐观回合，不重复追加；
- steer 失败只回退 `sessions.send` **一次**：
  - 排队成功：气泡标「已排队」，并记 `queuedNextRounds`，当前轮 `run.finished`
    不触发自动回轻（否则排队轮会在完整引擎里跑、轻侧看不到）；
  - 排队失败：移除气泡、只报一次错，正文由 ChatScreen 放回输入框；
- `run.finished` 清掉没等到权威回合的未确认气泡（queued 保留到排队轮结束）；
  stop/断开清全部；新 run 已 started 时旧 run.finished 不再把界面收成 idle；
- 测试：`test/steer-loop.test.ts` 12 条 + `test/commands.test.ts` 扩展；
  `npm run verify` 428/428 通过。

**2026-11-12 真机结果**：

- 完整引擎 `bash sleep 25` 运行中发送 `88888`：消息成功进入会话，`sessions.get` 最终只有一条
  user `88888`，正文/工具结果正确；乐观气泡的「插话」标签在宿主权威 user turn 到达后被替换（正常）。
- **已修**：
  1. 桥的 `project.ts` 给同一 run 的 assistant 段加 `:sN` 后缀，`turn/end` 和客户端
     `run.finished` 都按 runId 收口**所有** assistant 段——插话后不再出现重复文字，
     工具段心跳也会停止；
  2. 完整引擎的 steer 确认是 DSH 的 next-step 语义（不会中断正在执行的工具）；
     试过用 `session/cancel` 模拟中断，模型会把整轮包括已跑的 bash 重做一遍，反而更差，
     已回退；UI 文案改成「当前步骤结束后会带着你的话继续」，不再承诺中断。
- **仍然不是“中断当前 step”**：完整引擎跑 `sleep 15` 时插话，工具仍跑满；这是 DSH 语义，
  真机最后会得到完整结果 + 插话回答，消息不丢。

**还没做**：轻引擎长回答中插话的真机回归；完整引擎的插话仍是 DSH next-step（不中断当前工具），
这是宿主语义不是 UI 问题，产品上如必须“立刻中断”需要改 DSH/agent 或恢复 cancel 方案（已验证会重跑整轮，不建议）。

## 5. P1：命令面板补全

**2026-11-12 基本完成**：

- 首页命令：明确只允许会话页，`homeCommandMessage()` 统一文案，不再把 `/xxx` 当普通消息发给模型；
- 完整引擎 `/plan`：进入时把会话切到 `read-only`（按 value/name 识别宿主别名），
  退出恢复进入前权限；宿主没有只读权限时明确提示“只能靠 prompt 约束”，横幅不假装已强制；
  轻引擎继续走 `planOnly`，不改权限；
- 完整引擎 `/compact`：不再报错，改为 in-app notice「完整引擎由 DSH 自动压缩」；
- `/export`：可选「分享 Markdown」或「导出 ZIP 包（transcript.md + metadata.json + session.json）」，
  ZIP 用 `fflate` 写 document/exports 后走原生分享；web/Expo Go 自动回退文本；
- 键盘：面板打开时回车执行第一个可执行项，跳过 `/skill`；未知命令/禁用项有明确提示；
- **2026-11-12 真机结果**：命令面板能打开（中文输入法全角 `／` 也能开，已修 `normalizeCommandSlash`）；
  `/plan` 完整引擎切到 `read-only` 并显示只读横幅，退出恢复 `workspace-write`；
  `/compact` 完整引擎显示「自动压缩」提示而非报错；首页发 `／plan` 被拦截并提示只在会话页使用；
  `/export` 弹出「分享 Markdown / 导出 ZIP」选择；
- 仍缺：接 DSH 原生 plan mode（当前是 prompt + read-only 双层约束，不是宿主原生计划模式）；
  `/skill` 仍按约定禁用；`/export` ZIP 的原生分享结果还需要在系统分享面板里确认一次；
- 测试：`test/commands.test.ts`、`test/command-actions.test.ts`；新增全角斜杠回归。

## 6. P0：真机 UI 回归清单

以下都改过，但除了轻引擎/存储外，尚未完整真机验收：

| 场景 | 标准 |
|---|---|
| 思考展开 | 流式结束不自动收起；无 2000/12000 UI 截断；长思考不闪、不强制滚底 |
| 流式心跳 | 思考→write 空档 1.5s 后出现「正在准备下一步…已等待 N 秒」，新块到达消失 |
| 流式正文 | 2k 中文 Markdown 无空白/跳回；最终逐字一致；`dumpsys gfxinfo` janky <5% |
| 生成文件 | `/root/work` 与 `/workspace` 都能识别/打开；面板为空时兜底最近文件 |
| 引擎切换 | 轻模式点完整不再自动发消息；当前会话只读；完整出身不提供切轻 |
| 会话行 | 轻/完整只留一行；逻辑 id；标签正确；轻模式只读打开完整会话 |
| 插话 | 运行中发送 → user 消息出现、最终历史只一条；轻引擎中断 step，完整引擎 next-step（不中断工具） |
| 命令面板 | `/plan` 不执行工具；`/compact` 轻引擎生效；`/model`/`/permission`/`/export` 生效 |
| 桌面组件 | 一次点击 4s 内反馈；widgetCount 增加或手动指引 |
| 二维码 | 分享面板只有长图/文字，无 qrcode |

---

## 7. P1：发布与文档收尾

- [x] `RuntimeInstaller.VERSION` 提升到 `…-pruned2`；payload 重新裁剪为 113.7MB
  （sha256 `d8058301…`），`npm run runtime:verify` 通过；
- [ ] `scripts/setup-android.sh` 的 payload hash **暂时保留旧值**：远端 runtime-v1 release
  还没上传新 payload，先改 hash 会让新环境 setup 失败；脚本里已写上新 hash 和上传后替换说明；
- [x] 本机已用新 payload 重打并签名：`dist/dsh-palm-0.2.8-arm64.apk`
  （216.1MB，sha256 `9e7530ab…`，新 release 签名 `5D:07:32:30…`），已安装到 PLR110；
- [ ] 该 APK 尚未上传 GitHub Release；旧 release 签名（`50:DE:06…`）无法覆盖，需在发布说明里写清；
- [ ] `site/assets/release.json` 由构建脚本生成，但 APK 实际未上传；
- [x] 发布材料已备好（2026-11-12 晚，Windows）：[RELEASE-NOTES-0.2.8.md](RELEASE-NOTES-0.2.8.md)、
  [RELEASE-RUNBOOK-0.2.8.md](RELEASE-RUNBOOK-0.2.8.md)、
  [upload-release.mjs](../scripts/upload-release.mjs)（status/payload/sync-setup/apk，
  上传后校验远端 digest，APK 校验新签名证书）；Windows 工作区只有旧包和坏 payload，
  正式上传要在 Mac 上按 runbook 执行；
- [x] README 首次启动说明已改成“首次切到完整引擎时解压”（中英双份）；
- [x] `docs/PITFALLS.md` 已补 C7（裁剪误删 yaml/dist/doc）、`docs/STORAGE.md` 已补事故记录与自检；
- [x] `docs/AI-TASKS.md`、`docs/TECHNICAL.md` 的 0.2.8 回写；
- [x] 代码已 commit（2026-11-12，含本轮运行时修复/自动回轻/插话/命令面板，见 `git log`）；
- [ ] 旧 payload 备份只在 `%TEMP%`，没有纳入 release 流程；新流程建议把
  `dist/payload-<version>.bin` + sha256 一起归档到 release 资产；
- [x] 新增交接文档 [HANDOFF-2026-11-12.md](HANDOFF-2026-11-12.md)，含今晚操作顺序、构建/无线 adb 命令、已知边界。

---

## 8. 推荐下一步顺序（今晚继续）

1. **发布**：上传 113.7MB payload 到 `runtime-v1` → 同步 `scripts/setup-android.sh` 的 hash →
   上传 `dist/dsh-palm-0.2.8-arm64.apk`（sha256 `9e7530ab…`）→ 更新 `site/assets/release.json`；
   发布说明写清新签名不可覆盖旧 `50:DE:06…` 包。**照 [RELEASE-RUNBOOK-0.2.8.md](RELEASE-RUNBOOK-0.2.8.md)
   在 Mac 上执行**（Windows 工作区没有 `9e7530ab…` APK 和 `d8058301…` payload）；
2. **真机 UI 回归**（第 6 项）：长流/思考/滚动/jank、生成文件、会话行、命令面板键盘、
   `/export` ZIP 系统分享、轻引擎插话、杀进程后 `pendingReturn` 重试；
3. Lite APK/runtime pack（第 3 项）；
4. `/plan` 接 DSH 原生 plan mode、`/skill` 按约定后置。

> 2026-11-12 已完成：完整模式启动失败根因修复、运行时自检、完整引擎首解压、
> Python/Office、轻出身自动回轻、插话（含 UI 分段收口）、命令面板主体、文档回写。
> 详细状态和已知边界见 [HANDOFF-2026-11-12.md](HANDOFF-2026-11-12.md)。

> 技能/插件按约定放最后，不在 0.2.8 范围；会话插画不做（上次理解错了）。

---

## 9. 0.2.8 EAS OTA 增量交付记录（2026-11-12 ~ 2026-11-15）

### 已下发 OTA（`production` runtime `0.2.8` / Update Group `5fd41dfa`）
- **键盘避让与面板协同**：重写 `SmoothKeyboardAvoid`（`measureInWindow` 差值平滑推进 + `KeyboardAvoidContext`），打通 `BottomSheet`、`TerminalScreen` 与设置页聚焦输入滚动；附件 `+` 面板与 `/` 命令面板自动互斥并限高。
- **轻量化交互弹窗**：工作权限与预设选择器由底部 `BottomSheet` 升级为精准锚定触发按钮的悬浮气泡菜单 `AnchoredPopover`。
- **轻引擎 `/plan` 单轮闭环**：剥离污染后续轮次的 `[计划模式]` 前缀并对齐 `PLAN_EXECUTE_SYSTEM_HINT`，消除点击“批准并开始执行”后反复出第二份计划的循环。
- **渲染与转场**：流式 store delta 64ms 攒批（首包 TTFT 即时刷新）、`splitStableMarkdown` + `React.memo` 冻结上文块、`ThinkingRow` 改用原生动画+切换态 `LayoutAnimation`，并新增会话详情 `ChatSkeleton` 占位。

### 本轮精修中（纯 JS OTA + 原生悬浮窗同步对齐）
- **流式 60fps 揭示**：重新启用 `useSmoothedText` + `reveal.ts` 帧平滑节奏，增加行内半截 Markdown 保护与尾部流式光标指示。
- **桌宠避让与文案重制**：将 `<CompanionPet>` 锚点提至 `Composer` 顶部，升级为 2D 横向避让 `JumpButton`；重制「小寄 / Deepy / 鲸娘」全 12 态 + 4 互动及 HUD/快捷面板文案（Android 原生 `FloatPetService.kt` 同步改好待下次打 APK 生效）。
- **骨架屏退场去闪烁**：修复详情页 140ms 抢跑计时，等待列表稳态贴底后再以 130ms 原生透明度交叉淡出骨架屏，并通过 `reconcileTurns` 复用未变化 `Turn` 引用消除异步回包微闪。
