# 锦囊 · 产品路线与待办总览 (Roadmap & Backlog)

> 更新时间：2026-11-15（整合原 `OPEN-ITEMS-0.2.8.md`、`UNFINISHED-REQUIREMENTS.md` 与 `0.2.9` 产品规划）  
> 需求底座：[REQUIREMENTS](REQUIREMENTS.md) · 任务规范与命令：[AI-TASKS](AI-TASKS.md) · 多端/历史架构：[SESSION-SYNC](SESSION-SYNC.md) · 发布与热更新：[RELEASE](RELEASE.md)

---

## 一、交付通道说明

- **T1 · 纯 JS/TS 体验打磨（可走 EAS OTA 热更新）**：不依赖原生模块升级，验证通过后可直接发 OTA。
- **T2 · 核心功能与原生能力（需重新打 APK + 提升 `runtimeVersion`）**：涉及 Kotlin、权限、原生依赖或协议扩展。
- **T3 · 长期跨端生态**：本地 RAG、多模态增强与扩展沙箱。

---

## 二、0.2.9 本轮已落地（从 0.2.8 OTA 至 0.2.9 原生闭环）

- **流式阅读与转场**：60fps `useSmoothedText` 正文揭示 + 半截 Markdown 保护 + 尾部呼吸光标；详情页骨架屏稳态贴底后再 130ms 交叉淡出，消除回包微闪。
- **桌宠交互与人格文案**：`<CompanionPet>` 锚定 `Composer` 顶部，2D 横向避让 `JumpButton`；「小寄 / Deepy / 鲸娘」12 态 + 4 互动及悬浮窗气泡文案重制完成。
- **跨机扫描自连修复（Native Kotlin + JS）**：`LanDiscovery.kt` 与 `host.native.ts` 过滤本机全部 IPv4 与 `kind === 'phone'`；桥 `/health` 增加 `kind: 'desktop' | 'phone'`，手机端桥默认关闭 mDNS/UDP 广播；`store.attach` 拒绝将手机桥挂成远程电脑。
- **连接页三态重构 & 扫码配对**：重制为「局域网扫描 / 扫码或直连 / 异地穿透（Tailscale·CF·Termux SSH）」三标签；顶部统一 6 位配对码输入；集成 `expo-camera` 原生扫码modal 与 PC CLI 终端二维码；SSH 隧道允许通过 `allowLoopbackRemote` 连入并仍校验 `caps.host.kind !== 'phone'`。
- **会话持久化（手机 Vault + 电脑同步）**：轻/完整双引擎会话及元信息自动增量同步到手机本地 Vault（SAF）；新增 `.zip` 导出与一键选包还原；电脑端新增 `vault.manifest / vault.push / vault.pull`（存 `~/.dsh-palm/vault/<deviceId>/`），支持零数据丢失重装还原。
- **「在电脑继续」零预扣上下文手递**：点选接力只建远端会话并在本地缓存 `pendingRemoteSeeds`，等到用户在电脑会话发出首条提问时再拼入历史上下文，彻底消除无谓 token 消耗。

---

## 三、待推进事项（按产品价值排序）

### P0 · 近期重点（体验闭环与后台稳态）

1. **真机全链路回归（0.2.9 APK 安装后必测）**
   - 局域网扫描真机 vs 电脑双端：确认不再扫出手机自身 IP，连接电脑 `pc:8788` 一次成功；
   - 摄像头扫电脑终端二维码 + 输入 6 位配对码直连；
   - 本地 Vault 导出 `.zip` / 授权目录 → 模拟重装后从电脑 Vault 或本地 ZIP 恢复历史（含轻/完整会话、置顶/归档元数据）；
   - 「在电脑继续」不触发预扣费轮次，发首句提问后上下文衔接正常；
   - 轻出身会话跑完整引擎自动回轻（`appendImport`）、弱网断连后回前台 `seq` 同步、`/export` ZIP 系统分享。
2. **Android 前台保活服务（Foreground Service + 常驻进度条，T2 原生）**
   - **现状**：`HostService.kt` / `HostModule.kt` / `store.ts` 已补齐 `ACTION_RUN_PROGRESS` 实时进度、`ACTION_STOP_RUN` 通知栏「停止」按钮与结束后自动退出前后台闭环；**待重打 APK 后真机验收**。
3. **弱网/切后台 `seq` 断点续传与增量事件校准（T1 OTA）**
   - **现状**：协议已新增 `events.since`（轻宿主与真实桥均保留 500 条事件环形缓冲），`EngineClient` 与 `store.ts` 已接重连增量回放（越界自动退回 `sessions.get`），`dshClient.openStream` 已加指数退避重连；**待真机断网复测**。
4. **PC 桥一键运行优化（T1/T2 工具链）**
   - **现状**：`engine/src/real/launcher.ts` 已补齐局域网 IPv4 排序、终端扫码二维码与 Tailscale / Cloudflare Tunnel / Termux SSH / `adb reverse` 快速引导，根目录新增 `npm run bridge:pc`。
5. **DeepSeek Chatbot 全家桶轻引擎融合（不含内容安全，T1/T2）**
   - **现状**：已通过探针实测区分账号模式（`x-dsh-auth-token`）与 API Key 能力边界；落地 `deepseek-flash` / `deepseek-v4` 视觉识别、首轮自动标题、内置联网搜索与引用、`Files API`（PDF/PPTX 云端解析）及 API Key 模式下的原生录音转写（ASR）/ 朗读（TTS）UI；**待真机验收**。

### P1 · 核心体验深化（T2 原生 / T1 体验）

1. **Lite APK + Runtime Pack 按需下载（包体瘦身）**
   - **现状**：当前完整安装包含完整 `rootfs.bin / payload.bin / python.bin`（约 216MB+）。
   - **目标**：默认发布 Lite APK，用户首次启用「完整模式」时再由原生 `RuntimePackManager` 下载并校验 SHA-256；提供设置页「清理完整运行时」入口，释放手机存储。
2. **`/plan` 对接宿主 DSH 原生 Plan Mode 协议**
   - **现状**：轻引擎为单轮受控计划闭环；完整引擎为 `read-only` 权限 + Prompt 约束。
   - **目标**：待上游 DSH 暴露原生 Plan Mode 状态字段与审批动作后直接桥接。
3. **原生桌面悬浮窗扇形快捷轮盘与截屏提问（`FloatPetService`）**
   - **现状**：悬浮窗支持拖动贴边、震动反馈、分角色气泡与长按直达速搜。
   - **目标**：长按升级为 4 向扇形轮盘（回活跃会话 / 截当前屏幕直问 / 语音速记 / 收起悬浮窗），接入 `MediaProjection`。
4. **代码块 / 宽表格 / 生成产物移动端阅读增强（T1 OTA）**
   - 支持按行/块一键复制、超宽表格横向滚动标尺与快速刷新工作区生成文件。
5. **移动端离线语音输入（Sherpa-ONNX / SenseVoice，T2 原生）**
   - 按住语音键端侧离线转写进入输入框，适合通勤/口述记要场景。

### P2 · 长期生态与多端协同（T3）

1. **跨网免折腾中继（Relay / 账号穿透）**：结合端到端加密通道，让未装 Tailscale 的用户也能在外网无缝接管电脑宿主。
2. **多模态附件解析（端侧 PDF 文本抽取与页码缩略图）**：补足当前 PDF「仅存路径不解析」的限制。
3. **端侧本地向量知识库（`sqlite-vec`）**：对本地历史会话与收藏文档建增量索引，离线可检索。
4. **`/skill` 动态扩展沙箱与 iOS 遥控端**：待安全沙箱与权限模型定型后开放自定义技能，并探索 iOS 遥控/Live Activities。

---

## 四、真机 UI 与发版核心回归清单

| 场景 | 通过标准 |
|---|---|
| 连接与配对 | 局域网扫描只显示桌面宿主，不显示本机 IP；扫码 + 6 位配对码直连成功；SSH 回环能连电脑并拒连手机自身 |
| 历史与重装恢复 | 本地 Vault 自动同步 + 手动 ZIP 导入可用；连电脑后可一键 push/pull 还原手机轻/完整会话 |
| 在电脑继续 | 点击不提前调模型扣费；到电脑会话发出首条提问时正确携带手机上下文 |
| 保活通知与弱网续传 | 后台生成时常驻通知显示进度与「停止」按钮且点按有效；切网重连后增量补齐不丢尾 |
| DeepSeek 轻引擎融合 | `deepseek-flash` 识图、首轮自动标题、内置联网搜索引用、PDF/PPTX `Files API` 解析；API Key 下按麦克风 ASR / 回合「朗读」TTS 正常 |
| 思考与流式正文 | 流式结束思考不自动收起；长正文 60fps 平滑揭示无跳回；骨架屏退场无闪烁；桌宠横向避让 `JumpButton` |
| 命令与生成文件 | `／` 全角与 `/` 半角均可触发命令面板；`/plan` `/compact` `/export` 生效；`/root/work` 与工作区文件正常打开 |
