# 锦囊 · 产品路线与待办总览 (Roadmap & Backlog)

> 更新时间：2026-11-19（同步至 `0.2.14` 基线与新一轮体验/连接重构规划；**本文件为后续工作与发版排期的唯一入口**）  
> 需求底座：[REQUIREMENTS](REQUIREMENTS.md) · 技术实现：[TECHNICAL](TECHNICAL.md) · 任务台账与规则：[AI-TASKS](AI-TASKS.md) · 踩坑记录：[PITFALLS](PITFALLS.md) · 多端/历史架构：[SESSION-SYNC](SESSION-SYNC.md) · 发布与热更新：[RELEASE](RELEASE.md)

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

---

## 三、接下来工作内容（按优先级排序）

### P0 · 近期重点（当前体验重构闭环 & `0.2.15` 真机验收）

1. **交互与界面体验批处理（按「一需求一分支」从 `develop` 推进并合回 `develop` / `main`）**
   - **`fix/popover-keyboard-anchor`**：修复键盘顶起时点「工作区内修改 / 预设·标准」弹窗窜位及收键盘回弹（同窗口根级浮层 + 键盘态实时重测）。
   - **`fix/full-default-effort-low`**：完整模式模型默认推理等级统一改为 `low`（兼容用户手动切换）。
   - **`feat/attachment-preview`**：输入区附件改版——图片渲染方形圆角缩略图且点击全屏放大；文档/文件渲染紧凑卡片且点击直接预览。
   - **`feat/home-skills-resume`**：启动若有最近打开的会话则直接展示该会话；否则进入新版首页（参考 WorkBuddy 纵向能力胶囊排列，基于真实能力注册表驱动、可扩展，点击进入推荐提示与输入框模式标签态）。
   - **`feat/themes-seaside`**：重设计全套预设主题色盘（`light / dark / deepy / violet / emerald`），并新增海/沙/蓝天元素的动态微动效主题 **`seaside`（碧海晴空）**，确保底纹绝不遮挡正文阅读。
   - **`feat/pet-rework`**：重设计桌宠状态逻辑、原生微动效与三角色气泡文案（含截屏反应、搬运、长任务鼓励等）。
   - **`feat/screenshot-detect`**：接入 Android 14+ 官方 `ScreenCaptureCallback`（`DETECT_SCREEN_CAPTURE`）识别应用内截屏行为并提供快捷提问/附入浮条。
   - **`feat/native-voice-asr`**：接入免 API Key 的 Android 系统原生 `SpeechRecognizer` 实时语音输入识别（轻/完整/账号模式全通用），保留 WAV + `/v1/tools/asr` 回退。
   - **`feat/pc-connect-ux`（方案 A + B）**：手机端直接适配原版 DSH Web 协议（免桥连接） + 电脑侧打包为 **DSH 原生插件**（装一次随电脑桌面 DSH 自动启动，免终端运行脚本），并简化 `ConnectScreen` 入口。

2. **真机全链路回归验收（随 `0.2.15` 正式签名包一起验收）**
   - 本批 P0 新增改动实机核验（键盘弹窗、默认 `low`、附件预览、启动续聊与首页胶囊、`seaside` 主题不挡字、桌宠新动效、截屏检测、双模式语音输入、免脚本电脑直连）；
   - 既有核心链路复测：完整模式多工作区与用时、`TurnView` 折叠不闪烁、正文超链接打开与已删除删除线、长图表格无右侧空白、保活通知「停止」、`seq` 断网续传、Vault 还原与 DeepSeek 轻引擎工具。
   - 发版对齐：同步 `strings.xml` 的 `expo_runtime_version`、上传最新签名 APK 到 GitHub Releases 并推送更新 `site/assets/release.json`。

---

### P1 · 核心体验深化

1. **`/plan` 对接宿主 DSH 原生 Plan Mode 协议**
   - **现状**：轻引擎为单轮受控计划闭环；完整引擎为 `read-only` 权限 + Prompt 约束与多计划过期互斥；已观察到上游含 `dsh-plan-mode` 包。
   - **目标**：对接上游原生 Plan Mode 状态字段与审批动作。
2. **桌宠原生悬浮窗扇形快捷轮盘与截屏直问（`FloatPetService`）**
   - **现状**：悬浮窗支持拖动贴边、震动、气泡与长按速搜。
   - **目标**：长按升级为 4 向扇形轮盘（回活跃会话 / 截当前屏幕直问 / 语音速记 / 收起），接入 `MediaProjection`。
3. **代码块 / 宽表格移动端阅读增强**
   - 支持代码块按行/块快捷复制、超宽表格全屏横滑标尺等细节打磨。
4. **端侧完全离线语音模型（`sherpa-onnx` / SenseVoice，可选扩展）**
   - 作为无系统语音服务精简 ROM 且无 API Key 时的纯离线保底识别。
5. **真机自动化回归脚本巩固（`E5`）**
   - 修复 `scripts/device-regression.ts` 搜索焦点 flake，并将完整模式、导出与长图回归纳入脚本。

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
| 首页与对话续接 | 有上次打开会话直接进该会话；无会话/新开进入 WorkBuddy 式能力胶囊页，点选出推荐词与模式标签 |
| 键盘与弹窗 / 附件 | 键盘弹起时点权限与预设菜单紧贴胶囊不窜位；附件图片显缩略图可点击放大，文件卡片可点击预览 |
| 语音与截屏 / 桌宠 | 轻/完整/账号模式均可麦克风实时转文字；截屏弹出快捷附入提示；桌宠状态切换带流畅微动效 |
| 主题与正文阅读 | 各预设配色层级清晰；`seaside` 碧海晴沙微动效流畅且绝不遮挡正文；表格长图无右侧空白与截断 |
| 完整模式与文件链路 | 多工作区正常显示、新建会话不报错；完成/出错均显示用时；折叠不闪；正文文件链接可打开、已删项带删除线 |
| 连接、保活与 Vault | 电脑 DSH 插件/原版入口免手动脚本连接成功；后台通知「停止」与断网 `seq` 恢复、Vault 重装还原均正常 |
