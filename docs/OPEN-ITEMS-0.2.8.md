# 锦囊 0.2.8 · 未完成项与后续验收

> 更新时间：2026-11-12
> 背景：0.2.8 已构建并覆盖安装到真机 PLR110；轻引擎、存储回收、启动不预热已验证。
> 本文只列**还没做完/还没真机验证**的部分，已完成项见 `docs/STORAGE.md`、`docs/STREAMING-FIX.md` 和 git 工作区。

## 0. 当前已验证状态

| 项 | 结果 |
|---|---|
| 真机安装 | `versionName=0.2.8`，`versionCode=28`，APK 217.76 MB |
| 升级后 data | 23.19 MB（完整 runtime 未解压） |
| 升级后 cache | 11.69 MB |
| 启动 | 冷启动成功，无 node/proot 子进程 |
| App PSS | 约 179 MB（升级后轻引擎实测） |
| 自动化 | `npm run verify` 371 tests / 370 pass / 1 skip |
| 长流回放 | `npm run stream:replay -- 100000` 约 144ms |
| 构建 | `dist/dsh-palm-0.2.8-arm64.apk` 已生成；尚未上传 GitHub Release |

> 注意：升级时旧 runtime 被 `RuntimeInstaller.cleanupStale()` 回收，所以当前 data 只有 23MB；
> **完整引擎第一次使用会重新解压裁剪版 runtime**，预计 15–25 秒，这一步尚未完成真机 smoke。

---

## 1. P0：完整引擎裁剪版首次 smoke（阻塞发布）

**为什么没完成**：切完整模式时无线 adb 反复掉线（设备未重启，但连接断开），没能确认
裁剪后的 `payload.bin` 能正常解压、dsh 能启动、Python/Office 能用。

**现状**：

- payload 已从 158.6MB 裁到 106.8MB；
- stage 629.9MB → 444.6MB；
- 删除了 `.d.ts/.map/tests/docs/.pdb/.exe/.dll/win32 prebuild/sherpa/sharp wasm` 等；
- `RuntimeInstaller.VERSION` 已提升到 `...-pruned1`；
- 旧 payload 备份在 `%TEMP%\payload-0.2.7-backup.bin`。

**验收步骤**：

1. 真机点「运行模式 → 完整模式」，等待解压/启动；
2. `adb logcat -s dsh-palm` 确认 HostRuntime 出现 `runtime 解压`、`engine ready`、`bridge ready`；
3. `ps -A -o PID,PPID,RSS,NAME | grep node` 应出现 node + 桥；
4. 发一条普通消息，确认完整引擎有回答；
5. 跑一次 Python/Office smoke（`python3`、docx/xlsx/pptx 任一）；
6. 确认 `RuntimeInstaller.pruneRuntime()` 没有删坏 Python/Office；
7. 记一次 `cmd package get-package-storage-stats` 的 data 和 `dumpsys meminfo`。

**通过标准**：完整引擎正常回答、Python/Office 正常、data 约 0.7–0.8GB、无 crash。

**失败回滚**：`RuntimeInstaller.VERSION` 回退，`payload.bin` 用备份恢复，重新打包 APK；
同时检查是否 `sherpa/sharp-wasm32` 被错误删除导致插件加载失败。

**相关文件**：

- [RuntimeInstaller.kt](app/android/app/src/main/java/cool/cnb/dshpalm/host/RuntimeInstaller.kt)
- [HostService.kt](app/android/app/src/main/java/cool/cnb/dshpalm/host/HostService.kt)
- [prune-payload.mjs](scripts/prune-payload.mjs)
- [STORAGE.md](docs/STORAGE.md)

---

## 2. P0：轻出身会话的完整租约自动回轻 + `appendImport`

**当前现状**：

- 轻模式点完整角标不再自动交接/发 seed（已修）；
- 但轻会话临时用完整引擎跑完一轮后，**不会自动回轻**，标签仍会停在「完整」；
- 目前只能手动点「在轻引擎继续（摘要交接）」，它会走 `continueFullInLight` 复制出一个新轻会话；
- 完整出身会话已不提供切轻（按你的规则），但还没有持久化的 `origin` 字段做严格区分。

**还缺**：

1. `ConversationLink.origin: 'light' | 'full'` / UI cache 持久化；旧 link 用
   `handoffDirection === 'light_to_full'` 或 lightSessionId 推断；
2. `lease` 状态：`starting / running / waiting_approval / returning`；
3. `run.finished` 后自动回灌并回轻：
   - 轻引擎新增 `sessions.appendImport`（原会话原地追加 turns/history，seed 过滤、幂等、不截断）；
   - 切回轻时 `keepHost=true`，保留完整引擎热备；
   - 失败保留 `pendingReturn`，可重试，不丢正文；
4. 自动回轻只针对 light 出身；full 出身永远不自动回；
5. 审批/后台任务未完成时不回；
6. 测试：append 幂等、seed 过滤、user 回合补全、自动回轻取消/重试、标签变化。

**相关文件**：

- [store.ts](app/src/state/store.ts)
- [handoff.ts](app/src/lib/handoff.ts)
- [light/host.ts](app/src/engine/light/host.ts)
- [sessionList.ts](app/src/state/sessionList.ts)
- [ChatScreen.tsx](app/src/ui/ChatScreen.tsx)

---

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

**当前现状**：

- Composer 运行中显示「插话」提示，发送键无障碍标签改为「插话并继续」；
- 轻/完整引擎的 `sessions.steer` 已存在；
- 本地乐观气泡、steer 失败排队回退、真机“长回答中插话”回归还没做。

**还缺**：

1. 发送后本地立即显示带「插话」标签的 user 气泡，权威 user turn 到达后原子替换；
2. steer 失败回退 `sessions.send` 排队，并标「已排队」；
3. 最终历史只出现一次用户消息；
4. 真机轻/完整各跑一次长回答中插话。

**相关文件**：

- [Composer.tsx](app/src/ui/Composer.tsx)
- [ChatScreen.tsx](app/src/ui/ChatScreen.tsx)
- [store.ts](app/src/state/store.ts)

---

## 5. P1：命令面板补全

**当前现状**：

- 会话页 Composer 已支持 `/` 面板；
- `/plan`：轻引擎真正不暴露工具；完整引擎只是 prompt 约束，没有强制只读/DSH plan mode；
- `/compact`：轻引擎已实现；完整引擎返回 unsupported 提示；
- `/model`、`/permission`、`/export` 已接；
- `/skill` 按约定禁用；
- 首页 Composer 还没有命令面板。

**还缺**：

1. 首页 HomeScreen 接入命令面板，或明确只允许会话页；
2. 完整引擎 `/plan` 设只读权限，尽量接 DSH plan mode；
3. 完整引擎 `/compact` 接 DSH 自动压缩或明确提示；
4. 命令面板 UI 回归（过滤、键盘、未知命令、禁用项）；
5. `/export` ZIP 版本（当前只分享 Markdown/文本）。

**相关文件**：

- [commands.ts](app/src/lib/commands.ts)
- [CommandPalette.tsx](app/src/ui/CommandPalette.tsx)
- [Composer.tsx](app/src/ui/Composer.tsx)
- [ChatScreen.tsx](app/src/ui/ChatScreen.tsx)

---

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
| 插话 | 运行中发送 → 当前 step 中断、user 消息出现、最终历史只一条 |
| 命令面板 | `/plan` 不执行工具；`/compact` 轻引擎生效；`/model`/`/permission`/`/export` 生效 |
| 桌面组件 | 一次点击 4s 内反馈；widgetCount 增加或手动指引 |
| 二维码 | 分享面板只有长图/文字，无 qrcode |

---

## 7. P1：发布与文档收尾

- [ ] `RuntimeInstaller.VERSION` 已提升，但 `scripts/setup-android.sh` 的 payload hash 暂时保留旧值
  （远端 release 资产还没上传新 payload，改 hash 会让新环境 setup 失败）；
- [ ] `dist/dsh-palm-0.2.8-arm64.apk` 尚未上传 GitHub Release；
- [ ] `site/assets/release.json` 由构建脚本生成，但 APK 实际未上传；
- [ ] README 首次启动说明仍写“首次启动解压”，需要改成“首次使用完整引擎时解压”；
- [ ] `docs/AI-TASKS.md`、`docs/TECHNICAL.md`、`docs/PITFALLS.md` 还没有回写 0.2.8；
- [ ] 代码尚未 commit；
- [ ] 旧 payload 备份只在 `%TEMP%`，没有纳入 release 流程。

---

## 8. 推荐下一步顺序

1. **完整引擎首解压 smoke**（第 1 项）——这是发布前唯一阻塞项；
2. 轻出身自动回轻 + `appendImport`（第 2 项）；
3. 真机 UI 回归（第 6 项）；
4. 插话闭环 + 命令面板补全（第 4/5 项）；
5. Lite APK/runtime pack（第 3 项）；
6. 发布/文档收尾（第 7 项）。

> 技能/插件按约定放最后，不在 0.2.8 范围；会话插画不做（上次理解错了）。
