# 原生基线：先把需要 APK 的能力一次装进去

> 状态：2026-11-11。  
> 分支：`feat/native-baseline`（从 `main` 当前工作区收口）。  
> 目标：**一次打包，把所有需要原生的能力都测完；以后设置/发送/UI 等纯 JS 改动只走 OTA。**

## 0. 为什么要先做原生基线

当前工作区里混着两类改动：

1. **必须进 APK 的**：Kotlin、Android 资源、bridge、widget、图标/名称、runtimeVersion；
2. **可以走 OTA 的**：`app/src` 里的 JS/TS、设置分组、发送逻辑、文案、主题。

如果先把 JS 发 OTA、原生没跟上，就会出现：

- JS 调用了新 native 方法，旧 APK 没有 → 功能静默失败；
- widget 改了 XML，但旧 APK 没有 → 桌面还是旧样式；
- runtimeVersion 没变，新 JS 发给了旧原生 → 不可预期。

所以顺序必须是：

```text
原生基线 APK（本文件）
  → 真机把原生能力全测一遍
  → 之后再发 JS/OTA（设置合并、发送降级、UI）
```

## 1. 原生基线包含什么

本分支工作区已包含：

| 能力 | 位置 | 类型 |
|---|---|---|
| 账号凭据同步到 `.credentials.yaml` | `HostModule.kt` `syncDshAccountGrant` | native |
| LAN 发现 / 扫码 / 连接 | `LanDiscovery.kt`、`ConnectScreen.tsx`、`engine/src/real/{detector,discovery,qr}.ts` | native + JS |
| bridge 更新 | `engine/src/*` → `scripts/build-bridge.mjs` → `assets/patch/dsh-palm-bridge.cjs` | 原生资源 |
| 4x1 桌面搜索栏尺寸/文案 | `dsh_widget_info.xml`、`dsh_widget.xml`、`DshWidgetProvider.kt` | native |
| Vault（SAF/ZIP） | `vaultSync*`、`VaultScreen.tsx`、Settings/Store | JS（依赖已有 expo-file-system） |
| 版本/运行时 | `app.json` `0.2.7` / `runtimeVersion 0.2.7` | native config |
| Release 脚本 | `scripts/release-android.sh`、`package.json` `build:android` | 构建 |
| Gradle 临时目录修复 | `gradle.properties` 去掉 `D:/...` | 构建 |
| 首页设置按钮、Features 新分组、SessionDrawer badge、Composer/Account 调整 | `app/src/ui/*`、`store.ts` | JS，但随基线一起测 |

> `design/` 是设计源（约 11MB），**不提交 app 仓**；生产图标已在 `app/assets` 和 `res/mipmap-*`。

## 2. APK 与 OTA 的边界

### 只能新 APK

- Kotlin / Java / native modules；
- `app/android/**` 资源（widget、图标、splash、strings）；
- `engine/src/**` 和 `assets/patch/dsh-palm-bridge.cjs`；
- `app.json` 的 `version` / `runtimeVersion` / `icon` / `name`；
- 权限、Service、悬浮窗、通知渠道；
- App 桌面图标、Launcher 名称。

### 基线 APK 装好之后可 OTA

- 设置与 Features 合并的 UI；
- 设置分组、搜索、返回栈；
- 首页/抽屉/SessionDrawer/Composer 布局；
- 轻 → 完整发消息的交接/降级 JS；
- Vault 页面 UI；
- 文案、主题、字号、空状态；
- JS 引用的 `app/assets/pets` 等资源。

### 仍然不能 OTA

- 新增 native 方法/权限/Service；
- widget 的 XML/layout/Provider；
- App 图标/名称；
- `runtimeVersion`。

## 3. 构建与当前阻塞

### 已做

```bash
node scripts/build-bridge.mjs
npm --prefix app run typecheck
npm run verify   # 345 pass / 0 fail
```

### Debug（原生联调）

```bash
cd app/android
JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home" \
ANDROID_HOME="$HOME/Library/Android/sdk" \
sh gradlew :app:assembleDebug
```

Debug 包用于原生测试，但：

- 如果设备上已有 **release 签名**的 `cool.cnb.dshpalm`，debug 不能覆盖；
- 需要卸载 release（会清数据），或在有 release keystore 的机器上打 release；
- 当前设备 `adb devices` 为空，未做安装验收。

### Release（正式包）

本机没有：

```text
app/android/keystore.properties
app/android/keystore/release.jks
```

直接 `assembleRelease` 会退回 debug 签名，**不能发布**。

有 keystore 的机器上：

```bash
bash scripts/release-android.sh 0.2.7 27
```

脚本会：

1. 重建 bridge；
2. Gradle `assembleRelease`；
3. 归档 `dist/dsh-palm-0.2.7-arm64.apk`；
4. 更新 release meta。

### 版本链

- `app.json`: `0.2.7` / `runtimeVersion 0.2.7`
- release script 默认: `0.2.7 / 27`
- OTA channel: `production`（现有 `expo-updates`）

> 0.2.7 有 native 变化（后台活跃回合保活 / wake lock），runtimeVersion 必须 bump；
> 旧 0.2.6 客户端不会收到 0.2.7 的 JS 更新。

## 4. 原生测试清单（装好基线包后逐项过）

### 4.1 启动与 bridge

- [ ] 冷启动能进首页；
- [ ] 轻引擎 ready；
- [ ] 切完整模式，bridge `/health` 正常；
- [ ] `[light]` / `[bridge]` 日志无异常；
- [ ] 杀进程重启，bridge 能恢复。

### 4.2 账号与凭据

- [ ] App 内 DeepSeek 登录（PKCE）成功；
- [ ] 登录后 `.credentials.yaml` 有 `deepseek-account-platform/default`；
- [ ] 轻引擎用账号 token 发消息（无需 API Key）；
- [ ] 切完整模式，完整引擎能列模型、发消息；
- [ ] 退出登录后凭据清理正常。

### 4.3 LAN / 连接（本次 native 改动）

- [ ] 同 Wi-Fi 发现电脑宿主；
- [ ] 扫码配对/手填地址；
- [ ] 连接后会话列表、发消息正常；
- [ ] 断网/拒绝连接有可读错误；
- [ ] 不影响本机轻/完整模式。

### 4.4 Widget（本次 native 改动）

- [ ] 桌面添加 4x1 搜索栏，默认不是 1x1；
- [ ] 点击打开快速搜索；
- [ ] `+` 新建会话；
- [ ] 文案是 `Crabstack`，不再是“锦囊”；
- [ ] Android 8–11 与 12+ 都测试；
- [ ] 从设置点“桌面搜索栏”直接弹系统添加面板；
- [ ] 拒绝/不支持时有手动指引。

### 4.5 Vault / 文件

- [ ] SAF 目录绑定；
- [ ] 增量镜像；
- [ ] ZIP 导出/导入；
- [ ] 卸载重装后能恢复（按设计范围）；
- [ ] 轻/完整会话目录都能读到。

### 4.6 系统入口

- [ ] 通知权限/完成提醒；
- [ ] 快捷设置磁贴；
- [ ] 桌面快捷方式；
- [ ] 悬浮球/桌宠（main 已有 CompanionPet）；
- [ ] 电池优化白名单。

### 4.7 桌宠（main 已有，确认没被基线破坏）

- [ ] 小寄 idle/working/error 切换；
- [ ] 悬浮桌宠权限；
- [ ] 退出/重进位置恢复；
- [ ] 不遮挡 Composer/键盘。

## 5. 基线之后再做（全部优先走 OTA）

后续不要再轻易改 native；按下面顺序做 JS：

### 5.1 `refactor/settings-hub`

- 删除 `view:'features'`、`FeaturesScreen`；
- 设置改 5 组（工作区、扩展、账号数据、引擎系统、外观关于）；
- 增加 `viewReturn`，从设置进 files/search/terminal/workspace/plugins 返回设置；
- 更新 `SessionDrawer`、`App.tsx`、`device-regression`、`BRAND-UI`；
- 全部是 JS，走 OTA。

### 5.2 `fix/light-to-full-send`

- `continueCurrentInFull(text, files)` 接收新消息；
- `HandoffOutcome` 分阶段（before seed / seed sent / linked）；
- 只有 seed 前失败才降级回轻引擎，避免重复；
- 纯 JS，走 OTA。

### 5.3 Widget 的 JS 文案/设置行

- 设置里的“桌面搜索栏”文案、点击逻辑是 JS，可 OTA；
- widget 的 XML/layout/Provider 文案已经进基线，不能再 OTA 改。

### 5.4 Release / OTA 发布

- native 基线 release 后，JS 更新走 `expo-updates` production；
- 只有 native 变化才 bump runtimeVersion + 新 APK。

## 6. 当前工作区提交范围

本分支提交包含：

- 29 个已改/新增文件（vault、LAN、账号、UI、widget、release、bridge）；
- `docs/NATIVE-BASELINE.md`（本文件）；
- 不包含 `design/`（11MB 设计源，保持本地）。

提交后：

```bash
git log --oneline -1
git status -sb
```

后续从该分支出 release/debug，不要从 `main` HEAD 重新开始，否则会丢工作区改动。

## 7. 未决/阻塞

| 项 | 状态 |
|---|---|
| 真机 adb | 已连 `192.168.1.2:45713`；无线 adb 会因息屏/省电掉线，重连即可 |
| release keystore | 本机 `app/android/keystore/release.jks` + `keystore.properties` 可用；release 签名已验证 |
| runtimeVersion | 已设 0.2.7；APK 资源 `expo_runtime_version` 已同步为 0.2.7 |
| OTA 发布 | release 后可走现有 expo-updates production 通道 |
| `design/` | 未提交；如需入库另开设计仓/LFS |
| 桌面小组件 pin | ColorOS 启动器未弹系统 pin 面板；设置里已有手动指引 |
| 快捷方式 pin | 系统要求「创建桌面快捷方式」权限；部分 ROM 会关闭提示，需手动授权 |

## 8. 2026-11-11 执行记录（原生基线收口）

本轮已在 `feat/native-baseline` 上完成原生基线打包与真机验收：

- **构建**：`scripts/release-android.ps1` 默认改为 `0.2.6 / 26`，构建前自动重建 bridge；
  产物 `dist/dsh-palm-0.2.6-arm64.apk`，release 签名 SHA-256
  `50:DE:06:09:C1:F7:81:65:...:62:8C`，`versionCode 26 / versionName 0.2.6`。
- **修复的原生问题**：
  1. `expo_runtime_version` 仍是 0.2.4 → 已改 0.2.6（否则 OTA 会按旧 runtime 匹配）。
  2. `syncDshAccountGrant` 写成了 `service/account/type`，完整引擎不认；已改为 dsh 的
     `kind: grant` + `payload.token/issuer`，并按缩进原子替换/删除记录。
  3. Android 16 增加 `ACCESS_LOCAL_NETWORK` 运行时申请；`NEARBY_WIFI_DEVICES` 同时保留。
  4. LAN 发现过滤 `vgate0/tun/rmnet` 等虚拟网卡，避免把手机自己 192.168.1.2 的桥当电脑；
     UDP 探测绑定 Wi-Fi Network，并补发本网段广播。
  5. 原生品牌残留：快捷方式、磁贴、通知渠道、快速搜索标题、分享目标标签统一为 Crabstack。
- **真机验证通过**：冷启动/轻引擎、完整引擎启动与切换（bridge `/health` 正常）、
  LAN 扫描发现电脑宿主、SAF 目录绑定/增量镜像、通知权限与前台服务通知、
  快捷设置磁贴添加、桌宠首页显示。
- **JS/OTA 已同步修**：Vault ZIP 分享（`shareFile` 未导出）、设置五组 + `viewReturn`、
  轻 → 完整发消息不重复、版本号显示、品牌文案。这些不再改 native，后续可 OTA。

## 8.1 2026-11-11 第二轮（0.2.7 / 27）

- **构建**：`scripts/release-android.ps1` 默认 `0.2.7 / 27`；产物
  `dist/dsh-palm-0.2.7-arm64.apk`，SHA-256
  `a5d890ca890b784867eb7ec82691c6fee78dafd82569430fd6cd6f3b578b3715`。
- **原生**：`HostRuntime` 在活跃回合期间不停 proot，并持有 `PARTIAL_WAKE_LOCK`；
  `shouldStopOnTrim` 只在没有活跃回合时才按内存等级回收。
- **后台审批**：撤销“进后台自动切完全权限”。新增显式「自动批准命令」设置（默认关），
  后台审批默认保持 pending，用户回来再处理。
- **桌宠**：任务数按 canonical session id 去重，`state.detail` 只在列表没有时补一次；
  小寄补 `juggling.png` / `sweeping.png` 两帧动作图（任务卡片 / 扫帚+灰尘）。
- **交接**：完整 → 轻支持「在轻引擎继续（复制上下文）」或「仅切回轻引擎」；
  模型 `provider + model + reasoningEffort` 整体持久化并在双向交接中保留。
- **会话列表**：同一完整会话被多次反向交接时，只显示最新轻侧 link，旧 link 只用于隐藏旧副本。
- **阅读区**：键盘弹出后延迟再贴底一次，底部 padding 增大，避免最后一行被 Composer 挡住。
- **轻引擎思考**：轻引擎选中的模型 / reasoningEffort 写回 SecureStore，重启后不再回退到
  `deepseek-chat`；请求会透传 `reasoning_effort`，切回完整时也能保留 Low/High。
- **提问卡片**：`ask_user_question` 的 timed 超时从 15 改成 86400，并在启动时自动修补
  已有 profile；桥重启后会从会话记录恢复未回答的提问卡片，不再直接变成
  “tool call was interrupted”。

## 9. 一句话

**0.2.7 原生基线已装到真机；后续 UI/逻辑改动优先走 OTA，只有 Kotlin/资源/权限/runtimeVersion 变化才重新打包。**
