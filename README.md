<p align="center">
  <b>简体中文</b> · <a href="README.en.md">English</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://equb1.github.io/dsh-palm/assets/crabstack-hero-zh-dark.png">
    <img src="https://equb1.github.io/dsh-palm/assets/crabstack-hero-zh-light.png" alt="Crabstack · dsh-palm — 把 AI 工作台装进口袋" width="100%">
  </picture>
</p>

<p align="center">
  基于 DeepSeek Harness 的 Android 本机 AI 工作台。<br>
  开箱即答、后台独立守护不断流；每个会话自动收集个人长期记忆，内置 MCP 连接器、离线语音与 App 内预览，<br>
  遇到代码、Python 或复杂文档时自动按需拉起本地运行环境。电脑是可选的第二台宿主。
</p>

<p align="center">
  <a href="https://github.com/equb1/dsh-palm/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/equb1/dsh-palm?style=flat-square&color=2178C8&labelColor=132238"></a>
  <img alt="Android arm64" src="https://img.shields.io/badge/Android-arm64%20~186MB-132238?style=flat-square&logo=android&logoColor=white&labelColor=132238">
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-2178C8?style=flat-square&labelColor=132238"></a>
  <a href="https://equb1.github.io/dsh-palm/"><img alt="Landing page" src="https://img.shields.io/badge/官网落地页-Crabstack-2178C8?style=flat-square&labelColor=132238"></a>
  <a href="https://github.com/equb1/dsh-palm/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/equb1/dsh-palm?style=flat-square&color=2178C8&labelColor=132238"></a>
</p>

<p align="center">
  <a href="https://github.com/equb1/dsh-palm/releases/latest"><img alt="下载 Android APK" src="https://img.shields.io/badge/下载_Android_APK-2178C8?style=for-the-badge&logo=android&logoColor=white&labelColor=132238"></a>&emsp;
  <a href="https://equb1.github.io/dsh-palm/"><img alt="打开官网落地页" src="https://img.shields.io/badge/打开官网-Crabstack-132238?style=for-the-badge&labelColor=2178C8"></a>
</p>

<p align="center">
  <b>如果 Crabstack 帮你省下了开电脑的那一步，顺手点亮一颗 ⭐ Star，让下一个版本来得更快一点。</b>
</p>

<p align="center">
  <sub>无损 Zstandard 压缩打包 · Android arm64 单包约 186 MB（功能零裁剪，自带本地运行环境与离线语音）。<br>
  支持 App 内自动检测完整包更新与热更新；若手机曾装过签名不同的早期测试包，请先卸载后再安装。</sub>
</p>

<br>

<a id="showcase"></a>
<h3 align="center">界面与交互一览</h3>

<p align="center">碧海晴空实时着色器主题、精简 MCP 审批卡、视觉图片缩略图气泡与 App 内 HTML / 文档直览。</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://equb1.github.io/dsh-palm/assets/crabstack-showcase-chat-dark.png">
    <img src="https://equb1.github.io/dsh-palm/assets/crabstack-showcase-chat-light.png" width="100%" alt="Crabstack 核心界面：碧海晴空对话与插话独立分段、精简 MCP 审批卡、图片缩略图气泡与 App 内 HTML 预览">
  </picture>
</p>

<br>

<h3 align="center">小寄寄、Deepy 和鲸娘，陪你干活</h3>

<p align="center">蓝色工具箱里的寄居蟹「小寄寄」领衔登场，和 Deepy、鲸娘一起随思考、调用工具与等待确认实时联动；开启应用外悬浮球还会跟到桌面。</p>

<p align="center">
  <img src="https://equb1.github.io/dsh-palm/assets/pets/preview/xiaoji-working.png" width="108" alt="小寄寄干活">
  <img src="https://equb1.github.io/dsh-palm/assets/pets/preview/xiaoji-thinking.png" width="108" alt="小寄寄思考">
  <img src="https://equb1.github.io/dsh-palm/assets/pets/preview/xiaoji-juggling.png" width="108" alt="小寄寄欢呼">
  <img src="https://equb1.github.io/dsh-palm/assets/pets/preview/xiaoji-sleeping.png" width="108" alt="小寄寄睡觉">
</p>

<p align="center">
  <img src="https://equb1.github.io/dsh-palm/assets/pets/preview/deepy-working.png" width="96" alt="Deepy 敲代码">
  <img src="https://equb1.github.io/dsh-palm/assets/pets/preview/deepy-thinking.png" width="96" alt="Deepy 思考">
  <img src="https://equb1.github.io/dsh-palm/assets/pets/preview/maid-working.png" width="96" alt="鲸娘敲代码">
  <img src="https://equb1.github.io/dsh-palm/assets/pets/preview/maid-attention.png" width="96" alt="鲸娘等你确认">
</p>

<br>

<h3 align="center">每个会话自动收集记忆 · 远程 MCP 与个人技能</h3>

<p align="center">对话结束后自动提炼偏好、项目背景与输出口径写入 <code>/workspace/MEMORY.md</code> 并自动注入每轮对话；单会话支持 360K 滚动摘要不失忆；内置 MCP 连接器市场与个人技能。</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://equb1.github.io/dsh-palm/assets/crabstack-showcase-memory-dark.png">
    <img src="https://equb1.github.io/dsh-palm/assets/crabstack-showcase-memory-light.png" width="100%" alt="个人长期记忆自动收集 MEMORY.md、单会话 360K 滚动压缩、MCP 远程连接器与个人技能">
  </picture>
</p>

<br>

<h3 align="center">全格式文档交付 · 本地运行环境 · 离线语音</h3>

<p align="center">手机直接生成并预览 Word / Excel / PowerPoint / HTML，重任务自动按需拉起 Ubuntu 24.04 + Python 3.12 本地运行环境；内置 Sherpa-ONNX 离线语音识别与 AI 自然朗读。</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://equb1.github.io/dsh-palm/assets/crabstack-showcase-office-dark.png">
    <img src="https://equb1.github.io/dsh-palm/assets/crabstack-showcase-office-light.png" width="100%" alt="全格式文档交付、按需本地运行环境与全链路离线语音交互">
  </picture>
</p>

<br>

<h3 align="center">后台不断流 · 局域网电脑宿主 · Vault 完整备份</h3>

<p align="center">独立后台 Node 守护进程天然免疫 ROM 墓碑冻结；同 Wi-Fi 自动发现电脑宿主无缝接力；支持一键导出/还原 Vault <code>.zip</code> 完整备份与 4×1 桌面搜索栏。</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://equb1.github.io/dsh-palm/assets/crabstack-showcase-hosts-dark.png">
    <img src="https://equb1.github.io/dsh-palm/assets/crabstack-showcase-hosts-light.png" width="100%" alt="独立后台守护进程、局域网电脑宿主、桌面搜索小组件与 Vault 备份">
  </picture>
</p>

<br>

<a id="download"></a>
<h3 align="center">下载 Crabstack</h3>

<p align="center">从 GitHub Releases 下载最新签名 APK（Android arm64，约 186 MB），自带运行时与离线语音，无需电脑即可独立使用。</p>

<p align="center">
  <a href="https://github.com/equb1/dsh-palm/releases/latest"><img alt="从 GitHub Releases 下载" src="https://img.shields.io/badge/GitHub%20Releases-下载%20APK-2178C8?style=for-the-badge&logo=github&logoColor=white&labelColor=132238"></a>&emsp;
  <a href="https://equb1.github.io/dsh-palm/"><img alt="从官网落地页下载" src="https://img.shields.io/badge/equb1.github.io-官网落地页-2178C8?style=for-the-badge&labelColor=132238"></a>
</p>

<br>

## 核心能力

Crabstack 把聊天工作台、个人长期记忆、MCP 连接器、离线语音、本机运行环境与电脑宿主连接放进同一个 Android App，基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 构建。

- **统一无感体验与后台防断流**：日常问答、联网检索与视觉识别开箱即答，底层运行在独立 Node 守护进程中，切后台与锁屏持续续写；遇到 Python、代码或复杂脚本时自动按需调度本地运行环境，空闲自动回收。
- **个人长期记忆（自动收集）与 360K 长会话压缩**：每个会话结束后 AI 自动识别值得长期记住的偏好、项目背景与输出口径写入 `/workspace/MEMORY.md`（支持一键整理最近会话、随时增删改与开关控制）；单会话采用工具输出裁剪 + 滚动 LLM 摘要，长对话不再遗忘前文。
- **MCP 远程连接器与个人技能**：内置连接器市场（腾讯文档、Context7、DeepWiki、Notion、GitHub 等）及自定义 SSE / Streamable HTTP 端点，支持智能路由数百工具；写操作弹出精简审批卡（参数默认折叠可按需展开）；支持创建与一键调用个人技能（Skills）。
- **多模态图片气泡与 App 内全格式预览**：上传照片直连视觉理解并在用户气泡中以圆角缩略图网格展示（点击灯箱缩放）；内置 HTML WebView 渲染、Markdown、代码高亮、表格与图片预览，并支持 Word / Excel / PowerPoint 生成与系统分享。
- **丝滑对话交互**：120Hz 高刷优化、碧海晴空实时 AGSL 着色器壁纸、深浅主题；支持运行中插话（用户输入稳妥保留，新旧回答独立分段不重合）、排队、非阻塞计划模式（Plan Mode）与历史消息按需向上加载。
- **全链路语音**：内置 Sherpa-ONNX 离线语音识别（长按说话 + 实时声纹波形）与男/女音色 AI 语音朗读。
- **DeepSeek 最新模型与多渠道**：支持 DeepSeek 官方账号 OAuth 登录、`V4.1-Flash-1214` 原生联网搜索与思考档位调节，以及 43 个模型提供商目录与自定义 OpenAI 兼容渠道。
- **数据主权与系统入口**：Vault `.zip` 完整备份与一键还原（含会话、工作区与个人记忆）；支持一键添加 4×1 桌面搜索栏、快捷开关磁贴、桌面悬浮球、通知直达与同 Wi-Fi 电脑宿主发现。

## 安装与上手

1. 从 [GitHub Releases](https://github.com/equb1/dsh-palm/releases/latest) 下载最新 Android arm64 APK 并安装。
2. 首次启动登录 DeepSeek 账号，或前往设置配置任意 OpenAI 兼容模型渠道的 API Key。
3. 直接开始对话、传图、语音输入或接入 MCP 服务；需要执行 Python / Shell 脚本时，系统会自动按需准备本地运行环境。

- 目标平台：**Android arm64**（iOS 暂未支持）。
- 首次执行需要本地运行环境的重任务时，会解压内置 Zstandard 压缩的 Ubuntu 24.04 / Python 3.12 运行时（约 15–25 秒），之后打开即用。
- 签名不同的旧测试包不能直接覆盖安装；建议先在「设置 → 备份与还原」导出 Vault `.zip`，卸载旧包后再装新版并一键还原。

## 架构

<p align="center">
  <img src="https://equb1.github.io/dsh-palm/assets/crabstack-flow.png" alt="Crabstack 架构图：React Native App 连接独立后台守护进程、按需本地运行环境与远程 MCP / 电脑宿主" width="960">
</p>

```text
Crabstack App (React Native · 120Hz · 碧海晴空 AGSL · 只认协议)
 ├─ 独立后台守护进程 :8789  ── dsh-light-daemon.cjs（免疫 ROM 墓碑冻结 · 长记忆 · 自动收集 · MCP）
 ├─ 按需本地运行环境 :8787  ── 单文件桥 :8788 ── proot Ubuntu 24.04 / Node 24 / Python 3.12
 ├─ 可选远程扩展            ── 远程 MCP 服务（SSE/HTTP）· 局域网电脑 dsh 宿主
 ├─ 原生服务                ── HostService 前台保活 · Sherpa-ONNX 离线语音 · 4×1 桌面搜索栏 · 悬浮球
 └─ 共享持久化工作区        ── <filesDir>/workspace ↔ /root/work · MEMORY.md · Vault .zip 备份
```

## 文档

| 文档 | 内容 |
|---|---|
| [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | **需求**：产品定位、能力矩阵、插件分层、里程碑与验收 |
| [docs/ROADMAP.md](docs/ROADMAP.md) | **路线图**：版本演进排期、产品待办与真机回归清单 |
| [docs/TECHNICAL.md](docs/TECHNICAL.md) | **技术**：架构、协议、独立守护进程、本地运行环境、路由、登录与构建 |
| [docs/SESSION-SYNC.md](docs/SESSION-SYNC.md) | **多端与备份**：Vault 持久化、`.zip` 导入还原与电脑宿主直连方案 |
| [docs/STORAGE.md](docs/STORAGE.md) | **存储**：工作区目录布局、Zstd 运行时资产与解压自检 |
| [docs/PET-SPECIFICATION.md](docs/PET-SPECIFICATION.md) | **桌宠**：小寄寄 / Deepy / 鲸娘状态机、素材与交互规范 |
| [docs/SEASIDE-THEME.md](docs/SEASIDE-THEME.md) | **视觉**：碧海晴空 AGSL 着色器壁纸与玻璃拟态主题规范 |
| [docs/PITFALLS.md](docs/PITFALLS.md) | **踩坑**：真机排错记录（现象 → 根因 → 修复 → 验证） |
| [docs/AI-TASKS.md](docs/AI-TASKS.md) | **任务**：开发任务、分支 / 提交规范与常用命令 |
| [docs/RELEASE.md](docs/RELEASE.md) | **发布**：APK 构建签名、无损瘦身、EAS OTA 热更新与回滚 |

旧设计归档位于 [docs/archive/](docs/archive/)（只读）。

## 目录结构

```text
app/                    React Native + Expo；App.tsx 入口
  src/lib/              引擎客户端、记忆/技能/MCP 核心、附件预览、Vault 备份、原生封装
  src/protocol/         跨引擎协议契约与回合合并逻辑
  src/state/store.ts    状态管理、自动记忆协同与路由
  src/ui/               首页 / 对话 / 审批卡 / 工作区文件 / 设置 / 碧海晴空主题
  src/engine/           独立守护核心：light / fs / shell / docs / contextCompaction
  android/              原生模块（HostService、TarExtractor Zstd、AGSL Shader、ASR、桌面小组件、悬浮球）
engine/                 独立守护进程入口（light/）、真 dsh 单文件桥（real/）与 mock 引擎
test/                   端到端 / 审批卡 / 记忆 / 插话 / 单元测试套件
scripts/                构建守护进程与桥、Zstd 运行时打包自检、站点资产生成、Android 发布脚本
runtime/                Ubuntu / Node / Python rootfs 分层定义
site/                   GitHub Pages 官网落地页与展示资产
docs/                   需求、技术、踩坑与发布文档
```

## 从源码构建

需要 **Node 22.13+**；打 Android 包还需要 JDK 17/21 与 Android SDK。

```bash
npm install
npm --prefix app install
npm test

node scripts/build-bridge.mjs
cd app/android && sh gradlew :app:assembleRelease
```

Windows PowerShell 可直接执行一键发布脚本（自动清缓存、重打守护进程与桥、自检运行时并签名输出）：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/release-android.ps1 -VersionName 0.2.36 -VersionCode 56
```

只想在浏览器预览 UI 时，可用 mock 引擎快速启动：

```bash
npm run engine
npm --prefix app run web
```

## 已知边界

- **Android arm64 优先**：当前聚焦主流 Android arm64 机型，iOS 尚未支持。
- **本地运行环境首次解压耗时**：首次触发 Python / Linux 重任务时需解压内置运行时约 15–25 秒，空闲自动回收。
- **局域网直连为主**：同 Wi-Fi 电脑宿主自动发现与重连已可用；跨公网中继仍在规划中。
- **模型请求需联网**：手机端运行的是宿主、工作区与离线语音；大模型推理仍由你配置的提供方处理并计费。
- **部分系统省电策略**：虽已内置独立守护进程与前台服务保活，极端省电 ROM 仍建议按 App 内保活指引放行。

## 常见问题

<details>
<summary><b>和 DeepSeek 官方是什么关系？</b></summary>
<br>

没有隶属关系。Crabstack 是社区开源的第三方 Android 宿主，基于开源的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 构建。手机本地运行的是 Agent 宿主与工作区；模型请求发往你自行配置的模型提供方或官方账号。

</details>

<details>
<summary><b>AI 长期记忆是如何工作的？隐私安全吗？</b></summary>
<br>

所有个人长期记忆均以明文 Markdown 存放在设备本地工作区 `/workspace/MEMORY.md` 中。默认开启「每个会话自动收集」后，每次对话结束 AI 会在后台轻量总结稳定的偏好、项目背景与输出口径（不会记录一次性闲聊），你随时可以在「设置 → 个人长期记忆」中编辑、关闭或删除，也可以一键整理最近会话或随 Vault `.zip` 备份带走。

</details>

<details>
<summary><b>切到后台或锁屏会断流吗？</b></summary>
<br>

Crabstack 将日常对话运行在独立后台 Node 守护进程中，并配合 Android 前台服务保活，天然免疫大部分 ROM 对主界面进程的墓碑冻结。如遇个别机型强杀，可按 App 内「后台保活」页放行电池优化。

</details>

<details>
<summary><b>为什么叫 Crabstack / 小寄寄？</b></summary>
<br>

寄居蟹背着自己的移动工具箱四处走——Crabstack 希望 AI 工作台也是这样一件随身装备：平时轻巧秒开、记着你的习惯，遇到重活直接打开随身工具箱里的完整 Linux 和 MCP 生态。仓库名 `dsh-palm` 则寓意「把 DeepSeek Harness 放在掌心」。

</details>

<details>
<summary><b>开源吗？可以二次开发吗？</b></summary>
<br>

完全开源，基于 [AGPL-3.0](LICENSE) 发布。欢迎 fork 学习、自用与二次开发；再发布时请保留许可证与版权声明并标注上游仓库。

</details>

## 参与贡献

欢迎在 [Issues](https://github.com/equb1/dsh-palm/issues) 提交问题反馈与建议。代码与文档贡献请参考 [docs/AI-TASKS.md](docs/AI-TASKS.md)：

- **依赖管理**：工作区与 `app/` 统一使用 **npm**，请勿混用 pnpm。
- **验证要求**：提交前运行 `cd app && npx tsc --noEmit` 与 `npm test`。

## 致谢

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)：Crabstack 运行与连接的底层底座。
- [dsh-go](https://github.com/ccch1mneyyy/dsh-go)：部分桌宠状态机与交互思路参考了其公开设计；Crabstack 的代码与素材独立实现。
- 所有参与真机测试、提交反馈与贡献代码的社区朋友。

## 许可

[AGPL-3.0](LICENSE)。Crabstack 为社区非官方开源项目，与 DeepSeek 无隶属关系；DeepSeek Harness 及相关名称归其权利人所有。

<br>

<p align="center"><sub>Crabstack · dsh-palm — 把 AI 工作台装进口袋。</sub></p>
