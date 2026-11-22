# 锦囊 · 产品路线与待办总览 (Roadmap & Backlog)

> 更新时间：2026-11-22（已落地并合入 `0.2.19 – 0.2.22` 全部原生语音、后台自愈、AGSL 动效壁纸、120Hz 高刷、流体动效与按住说话改造；**本文件为后续工作与发版排期的唯一入口**）  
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

---

## 三、接下来工作内容（按优先级排序）

### P0 · 近期重点（`0.2.22` 真机回归验收与发版）

1. **真机全链路回归验收（随 `0.2.22` 正式签名包一起验收）**
   - 核验 `0.2.22` 全部 8 项改造：长会话键盘收起输入框归位、思考中展开无闪烁且完成后收起、会话列表无 `(未命名会话)`、全 App 120Hz 流体动效顺滑、等待 450s+ 后审批不卡死、按住说话实时音波 + 上滑取消 + 松开直发、长用户消息 4 行折叠/展开；
   - 发版上传：上传 `0.2.22` 签名 APK 到 GitHub Releases 并推送更新 `site/assets/release.json`。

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
| 首页、长会话与输入法 | 长会话反复呼出/收起键盘，输入框紧贴底栏绝不悬停卡死；长用户消息默认 4 行折叠，点「查看完整内容 ⌄」展开不误填输入框 |
| 思考折叠与幽灵会话 | 思考流式展开流畅无白闪、完成后按设置自动收起；会话列表与备份导出均不再出现 `(未命名会话)` 0 轮孤儿条目 |
| 按住说话与朗读 | 点击 `🎤` 进 `⌨ \| 按住说话 \| +` 模式；按住呈 26 柱实时翡翠绿音波，上滑变红松开取消，正常松开转写后直接发送；朗读稳定播放 |
| 120Hz 高刷与流体动效 | 120Hz 屏幕下帧率解锁至 120fps；页面切换、抽屉、弹层顺滑不生硬；`seaside` 碧海晴空 AGSL 果冻海焦散流畅且不遮挡文字 |
| 后台恢复与长耗时审批 | 4 种会话态切后台再回来能自动同步或续跑；审批弹窗静置 450s+ 后点击同意不卡死在「正在准备下一步」 |
| 连接、保活与 Vault | 电脑 DSH 插件/原版入口免手动脚本连接成功；后台通知「停止」与断网 `seq` 恢复、Vault 重装还原均正常 |
