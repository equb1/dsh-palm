# 锦囊 · 产品路线与待办总览 (Roadmap & Backlog)

> 更新时间：2026-11-25（已落地并合入 A1–A5 核心修复与 P1-1 – P1-7 全部 12 项升级；**本文件为后续工作与发版排期的唯一入口**）  
> 需求底座：[REQUIREMENTS](REQUIREMENTS.md) · 技术实现：[TECHNICAL](TECHNICAL.md) · 海岸着色器：[SEASIDE-THEME](SEASIDE-THEME.md) · 任务台账与规则：[AI-TASKS](AI-TASKS.md) · 踩坑记录：[PITFALLS](PITFALLS.md) · 多端/历史架构：[SESSION-SYNC](SESSION-SYNC.md) · 发布与热更新：[RELEASE](RELEASE.md)

---

## 一、交付通道说明

- **T1 · 纯 JS/TS 体验打磨（可走 EAS OTA 热更新）**：不依赖原生模块升级，需保证 `app.json` 与 `strings.xml` 中 `runtimeVersion` 对齐。
- **T2 · 核心功能与原生能力（需重打本地签名 APK + 同步 `runtimeVersion`）**：涉及 Kotlin、权限、原生依赖、内嵌桥补丁或协议扩展。
- **T3 · 长期跨端生态**：多宿主安全中继、端侧知识库与跨设备同步。

---

## 二、已落地里程碑（`0.2.9 – 0.2.14`）

### `0.2.9 – 0.2.11`（跨端与轻引擎能力闭环）
- **流式阅读与转场**：60fps `useSmoothedText` 正文揭示 + 半截 Markdown 保护 + 尾部呼吸光标；详情页骨架屏稳态贴底后再 130ms 交叉淡出。
- **桌宠基础体系与悬浮窗**：`<CompanionPet>` 锚定 `Composer` 顶部并避让 `JumpButton`；`FloatPetService.kt` 原生悬浮窗支持贴边拖动、震动反馈、气泡提醒与长按跳速搜。
- **跨机扫描防自连与连接页重构**：`LanDiscovery.kt` 与 `host.native.ts` 双层过滤本机网卡 IPv4 及 `kind === 'phone'`；桥 `/health` 增加 `kind`；连接页重制为三标签 + `expo-camera` 扫码。
- **会话持久化与「在电脑继续」**：手机本地 Vault（SAF + ZIP 导入导出）与电脑 `vault.manifest / push / pull` 同步；「在电脑继续」零预扣上下文手递（`pendingRemoteSeeds`）。
- **DeepSeek 轻引擎融合与工程闭环**：`deepseekCaps.ts`（`deepseek-flash` 内置联网 + Tier-0 客户端搜索降级、`Files API` 解析 PDF/PPTX、API Key 语音 ASR/TTS、`vision.ts` 识图）；`HostService` 前台保活通知进度与「停止」按钮；`events.since` 弱网增量续传与 45s/12s 超时重连（`I32–I34`）。

### `0.2.12 – 0.2.14`（长会话性能、完整模式体验与展示修复）
- **计划模式多轮冲突与引导整理**：多计划互斥与过期锁定（仅最新待批可点执行）、连接页引导简化。
- **长会话打字与继续对话性能重构（`I35`）**：`ChatComposerArea` 隔离 `draft` 状态、O(N) `buildChatTimelineMeta` 预计算、严格 `areTurnViewPropsEqual` 与懒挂载 `ShareTurnSheet` / `TableModal`、`parseInlineTokens` 256 项 LRU 缓存、350ms 防抖合批持久化 `uiCache`。
- **完整模式可用性与细节修复（`I36–I38`）**：
  - 完整模式 `已完成 / 已停止 / 出错` 与切回历史会话均准确统计并展示 `，用时 X 秒`；
  - `TurnView` 折叠改同步挂载/卸载（去掉 Android Fabric 闪烁跳变与流式 2400 字预览窗卡顿）；
  - 正文生成的 Markdown 超链接及行内代码工作区文件（`docs/...docx` 等）可点击直接拉起系统打开，`GeneratedFilesSheet` 校验文件存在性并用删除线 + 「已删除」标示已移除文件；
  - `ShareTurnSheet` 启 `forShareCard` 比例列宽折行渲染全表，配合 `HostModule.computeFullBounds()` 限制子 `HorizontalScrollView` 宽度消除长图右侧空白与表格截断；
  - 修复上游 `dsh` `workspace/initializeDefault` 合法返回 `undefined` 引起的崩溃，及 `workspace/follow` 超时清空完整侧工作区缓存的问题。

### `0.2.15 – 0.2.21`（原声管线、旗舰动效壁纸与后台保活自愈）
- **交互与首屏闭环（`0.2.15`）**：`PopoverOverlayProvider` 同窗口浮层消除键盘弹起时弹窗窜位；完整模式模型默认推理等级改为 `low`；待发图片圆角缩略图 + 全屏放大与文档紧凑预览卡；冷启动自动回到最近会话，无会话进入 WorkBuddy 风格纵向能力胶囊首页；接入原生 DSH Web `/?token=` 直连与 `dsh-plugin-palm` 插件。
- **原生语音上传/朗读与轻模式直配 Key（`0.2.19`）**：`HostAudio.kt` 新增原生 RFC-7578 multipart 音频上传与 TTS 二进制落盘，绕开 RN 0.88 `FormDataPart` 报错；轻模式设置页支持直接配置 `DEEPSEEK_API_KEY`（无需找 MI 实验室）。
- **AGSL 液态果冻海动态壁纸（`0.2.19 – 0.2.21`）**：Android 13+ 全新单 Pass GPU `SeasideShaderView`（丁达尔晨光 + 透视果冻海 + 双层折射焦散 + 有机潮汐湿沙），修复 Metro `.ts`/`.native.ts` 解析与 Bridgeless Fabric 门控，真机视觉验收通过。
- **后台切回 4 模式全链路自愈（`0.2.21`）**：`HostService` 持有 `PARTIAL_WAKE_LOCK`；回前台自动校验 WS、拉取终态快照、清理僵尸运行态并重试未完成回轻；`TurnView` 耗时采用权威 `lastStreamActivityAt` 不再归零。

### `0.2.22`（真机体验深度打磨：8 项核心升级）
- **长会话输入框防卡死**：`SmoothKeyboardAvoid` 引入单调 epoch 令牌丢弃过期 `measureInWindow` 异步回调，Android 键盘收起即时归零 `paddingBottom` 并 160ms 二次校正。
- **思考展开零闪屏与完成自动收起**：移除 `useCollapsibleMotion` 的 `opacity: 0` 首帧闪烁，流式 `ThinkingRow` 采用 140ms 节流与固定 204px 滚窗防抖，完成后按设置自动收起。
- **彻底清除 `(未命名会话)` 幽灵条目**：在桥端 `sessions.list`、客户端 `mergeSessionRows` 与 Vault 备份导出三层过滤 0 轮无标题空会话。
- **全局流体动效体系重构**：淘汰高刚度急躁弹簧，统一 `motion.easing.fluid` 与自然阻尼曲线覆盖转场、抽屉、底栏与浮层。
- **450s+ 超长审批防卡死自愈**：轻引擎审批超时放宽至 24 小时；完整引擎批准前校验 WS、批准后挂停滞看门狗，遇 `not_found` 失效审批自动同步并续跑。
- **WorkBuddy 风格按住说话与实时音波**：点击 `🎤` 切入 `⌨ | 按住说话 | +` 模式，按住展示原生 PCM RMS 实时 26 柱翡翠绿音波、上滑 `>64dp` 变红松开取消、正常松开转写后**直接发送**。
- **解锁 120Hz 高刷新率**：`MainActivity` `onCreate`/`onResume` 主动申请同分辨率最高刷新率模式（120Hz+），AGSL 着色器区域早退与无 `pow` 精调压至 `< 2ms/帧`，高频列表 `scrollEventThrottle={8}`。
- **长用户消息气泡默认折叠**：超过 4 行的用户消息默认折为 4 行，点击独立「查看完整内容 ⌄ / 收起 ⌃」展开或收起，不误触回填输入框。

### `0.2.23+`（A1–A5 修复增强与 P1-1 – P1-7 全量能力交付）
- **A1 · 完整模式 `ask_user_question` 作答闭环修复**：`engine/src/real/server.ts`、`project.ts` 与 `store.ts` 修复切换页面重挂载或等待期间丢失选项/取消错乱与误报 `aborted` 问题。
- **A2 · 全局折叠区双向流畅动画（`useCollapsibleMotion` / `collapsibleMotion.ts`）**：思考、工具调用、工具组、长用户气泡与错误卡片统一切为阶段状态机，配合收起期防自动滚跳保护消除闪烁。
- **A3 · DSH 官方口径 Token 与速度指标（`usageMetrics.ts`）**：会前/工具栏汇总会话 `tok/s` 与缓存命中率，回合及单步支持明细 Token 与计费耗时展示。
- **A4 · 模式命名统一为「快速模式 / 完整模式」**：全端文案从「轻引擎/轻模式」切至「快速模式」（内部保留 `'light'` 枚举兼容旧缓存与桥协议）。
- **A5 · 后台持续运行（不中断）**：新增 [NativeSseClient.kt](../app/android/app/src/main/java/cool/cnb/dshpalm/host/NativeSseClient.kt) 原生后台 SSE（绕过切后台 JS 网络冻结）、`HostService.onTimeout` 合规收尾与 30 分钟 `PARTIAL_WAKE_LOCK`；设置页「后台持续运行（不中断）」点击固定弹出引导弹窗，支持直跳系统电池优化设置或开关应用内保活。
- **P1-1 · 原生 DSH Plan Mode 协议对接**：`planMode.ts`、桥端 `server.ts` / `project.ts` 与 `Composer` / `ApprovalCard` 对接原生计划状态、审批放行与退出流转。
- **P1-2 · 桌宠原生悬浮窗 4 向扇形轮盘与截屏直问**：`FloatPetService.kt` 升级 4 向菜单（回活跃会话 / 截屏直问 / 语音速记 / 收起）；新增 `ScreenCaptureActivity.kt` + `ScreenCaptureService.kt`（Android 14–16 合规 `MediaProjection`）自动避让悬浮窗截屏并直带入输入框。
- **P1-3 · 代码块 / 宽表格移动端阅读增强**：`syntax.ts` 扩展 Rust / Go / Kotlin / Java / SQL / YAML / Diff 高亮与行号；`MarkdownView.tsx` 与 `TableModal.tsx` 支持单行点击复制、折行/横滑切换、全屏看码、冻结表头与列快跳标尺。
- **P1-4 · 端侧完全离线 SenseVoice 语音模型（`sherpa-onnx`）**：新增 `scripts/fetch-sherpa-onnx.sh` 拉取 `sherpa-onnx-2.0.3.aar`，[OfflineAsrEngine.kt](../app/android/app/src/main/java/cool/cnb/dshpalm/host/OfflineAsrEngine.kt) 按需下载 ~228 MB 模型至 `noBackupFilesDir`；`store.ts` 按「云端 ASR Key → 本地离线模型 → 系统语音」优先级路由，`ProvidersScreen.tsx` 提供下载进度、开关与清理入口。
- **P1-5 · 运行中消息「插话 | 排队」切换 UI（`steer.ts` / `Composer.tsx`）**：AI 工具执行或生成期间开放无阻塞队列发送，`TurnView` 标注「排队中」并在下一轮开始自动消除标记。
- **P1-6 · 多工作区管理与增量搜索索引**：[workspaceList.ts](../app/src/lib/workspaceList.ts) 与桥端 `searchIndex.ts` 支持工作区排序、分组、置顶/改名/删库与按 `{ path, mtimeMs, size }` 增量刷新搜索索引。
- **P1-7 · 真机 E5 回归脚本加固**：[device-ui.ts](../scripts/device-ui.ts) 与 [device-regression.ts](../scripts/device-regression.ts) 按分辨率比例滑动、自动识别「快速模式 / 完整模式」、离线 ASR 卡与后台持续运行弹窗，支持 `--list` / `--help` / `--skip-full-engine`。

---

## 三、接下来工作内容（按优先级排序）

### P0 · 近期重点（真机回归验收与发版打包）

1. **打包与真机全链路回归验收**
   - 纯 JS 改动（`A1`–`A4`、P1-3/5 等 JS 部分）可直接走 EAS OTA 热更新；涉及原生 Kotlin（`NativeSseClient.kt`、`ScreenCapture*`、`FloatPetService.kt`、`OfflineAsrEngine.kt`、`HostService.kt`、`HostModule.kt`）与内嵌桥 `dsh-palm-bridge.cjs` 的完整能力需重打签名 APK 生效；
   - 运行 `node --import tsx scripts/device-regression.ts` 执行 E5 真机回归，并复测后台持续运行、桌宠截屏直问、离线 SenseVoice 模型下载转写及 450s+ 审批；
   - 发版上传：上传签名 APK 到 GitHub Releases 并更新 `site/assets/release.json`。

---

### P1 · 已完成（待随下一版真机/发版合入清单）

> `P1-1` 至 `P1-7` 全部 7 项已按「一需求一分支」完成编码与单测/编译验证并 `--no-ff` 合入 `develop`（见上方 `0.2.23+`）。

---

### P2 · 跨端安全、知识库与后置规划

1. **多宿主管理与 LAN 安全通道**：支持保存与切换多台电脑宿主（设备密钥分仓）及完整离线状态机；`ws://` 升级 X25519 端到端加密帧与免配置 Relay。
2. **跨设备会话只读/增量镜像（`SESSION-SYNC` B 方案）**、**端侧 PDF 文本抽取**与 **本地向量知识库（`sqlite-vec`）**。
3. **Lite APK + Runtime Pack 按需下载** *(已按需求确认后置)*：基础轻包 + 首次启用完整模式按需下载并校验 `rootfs/payload/python` + 设置页「清理完整运行时」入口。
4. **iOS 遥控器 / Live Activity 与 L1 插件沙箱转译** *(已按需求确认后置)*。

---

## 四、真机 UI 与发版核心回归清单

| 场景 | 通过标准 |
|---|---|
| 首页、长会话与输入法 | 长会话反复呼出/收起键盘，输入框紧贴底栏绝不悬停卡死；长用户消息默认 4 行折叠并流畅展开/收起；支持工具执行期切换「排队」发送 |
| 思考折叠、指标与问答 | 思考/报错/工具折叠双向动画顺滑无闪烁；工具栏展示会话 `tok/s` 与缓存命中率；完整模式 `ask_user_question` 作答切页不丢失 |
| 按住说话、离线语音与朗读 | 优先云端 ASR Key，无 Key 且开启离线 SenseVoice 时免系统弹窗本地转写；上滑变红松开取消；朗读稳定播放 |
| 120Hz 高刷与桌宠悬浮窗 | 120Hz 解锁正常；`seaside` AGSL 果冻海流畅；桌面悬浮球长按弹出 4 向轮盘，点击「截屏直问」自动截当前屏幕回传输入框 |
| 后台持续运行与长耗时审批 | 开启「后台持续运行（不中断）」并放行系统电池优化后，切后台生成不中断；450s+ 审批不卡死；工作区支持置顶/分组与增量搜索 |
| 连接、保活与 Vault | 电脑 DSH 插件/原版入口连接成功；通知「停止」、断网 `seq` 恢复、多工作区同步与 Vault 重装还原均正常 |
