# 发布、首装与升级（E8）

## 0. GitHub 镜像 / Pages / Release

- 仓库：<https://github.com/equb1/dsh-palm>（默认分支 `main`，AGPL-3.0）
- 落地页：<https://equb1.github.io/dsh-palm/>（GitHub Actions 部署 `site/`）
- 最新 APK：<https://github.com/equb1/dsh-palm/releases/latest>
- 构建运行时：GitHub Release `runtime-v1`（pre-release）包含 `rootfs.bin` / `payload.bin` / `python.bin`；
  `scripts/setup-android.sh` 默认从这里下载，`DSH_PALM_RUNTIME_BASE` 可覆盖，失败回退 cnb。
- 当前主线基线为 `0.2.14`（`versionCode 34`）；已公开的 Release 页面资产以 GitHub Releases 为准，本地最新版构建好后使用同证书上传覆盖。

> 状态：2026-11-18。当前统一采用 Windows 本机 release keystore（`CN=DSH Palm`）构建发布包，支持同签名覆盖升级保留数据（`debug` 切换为 `release` 时若签名不同仍需确认卸载首装）。

## 1. 当前制品

| 项 | 值 |
|---|---|
| APK | `dist/dsh-palm-0.2.14-arm64.apk`（构建产物在 `app/android/app/build/outputs/apk/release/app-release.apk`） |
| 大小 / sha256 | `217,893,681 B`（约 `207.8 MiB`）/ `979756a6c0e4bd74ac5be27df4f868a468291071c50ce4bb81eb6fd67f99e01b` |
| applicationId | `cool.cnb.dshpalm` |
| versionName / versionCode | `0.2.14` / `34` |
| 签名 | V2，`CN=DSH Palm`，证书 SHA-256 `50de0609c1f781651301906c0781fe0dd039288bd5efc32883d03b9dac86628c` |
| keystore | `app/android/keystore/release.jks` + `app/android/keystore.properties`（gitignore） |
| 签名备份 | `D:\dsh-palm-backup\keystore-2026-11-05\`、`C:\Users\chenf\Desktop\dsh-palm-keystore-backup-2026-11-05\` |

构建：`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/release-android.ps1 -VersionName 0.2.14 -VersionCode 34`；脚本会清 Metro 缓存、重打内置桥补丁 `dsh-palm-bridge.cjs`、校验运行时资产、执行 `:app:assembleRelease`，把 APK 复制到 `dist/dsh-palm-<version>-arm64.apk`，并写出 `site/assets/release.json`（落地页读取版本、大小、SHA-256 与直链）。

> 注：检查发现 `app/android/app/src/main/res/values/strings.xml` 的 `expo_runtime_version` 当前仍为 `0.2.12`；下一轮发正式原生包时需与 `app.json`（`version`/`runtimeVersion`）一并递增对齐，确保纯 JS EAS OTA 通道准确命中。

> 2026-11-09：新图标（锦囊袋 + 抽绳 + 四芒星）、Material Design 3 落地页、明暗双语 README 展示图；
> versionCode `18` / versionName `0.2.2`，APK 需上传到同一个 GitHub Release 后落地页直链才会生效。
>
> 2026-11-09 已用 `scripts/upload-release.ps1 -Draft` 创建 `v0.2.2` **draft** release 并上传
> `dsh-palm-0.2.2-arm64.apk`（260,473,021 B，GitHub 侧 SHA-256 校验一致）。推送代码触发 Pages
> 部署后，到 GitHub Releases 点 **Publish**；发布后
> `/releases/latest/download/dsh-palm-0.2.2-arm64.apk` 直链生效。

> 2026-11-06 05:05 用合并后的 `feat/settings-pages`（含 U2/U4/U5/U6/U8/E2/E3/E5）重新构建，
> 新 sha256 见上表；versionCode 仍是 1，首装可用，覆盖升级前必须 bump。
>
> 2026-11-06 05:20 真机首装已执行（用户确认）：debug 卸载 → release 安装成功，首启解压
> runtime 约 46s；**发现 release 完整引擎桥卡在 95%，90 秒超时回轻引擎**。
> 根因：release 的 `android:usesCleartextTraffic` 默认 false，Java 健康检查访问
> `http://127.0.0.1:8788/health` 被系统拦掉；debug manifest 允许 cleartext，所以只在 release 复现。
> 修复：manifest 加 `android:usesCleartextTraffic="true"`，并把首启超时调到 180s。
> 修复后真机：`本机 dsh · 完整` 就绪；浏览器 OAuth 显示「授权已完成」，账号登录成功，
> 模型 V4.1-Flash 可选。release 首装链路通过。
> 2026-11-06 06:10 又修了 release 发消息报错：patch 脚本 CRLF + 完整引擎默认 provider
> `deepseek-official` 不可路由（缺 `DEEPSEEK_API_KEY`）。现在 bridge 会自动切到
> `deepseek-account`，真机完整引擎 `hi` 正常回复。当前 sha256 见上表。
>
> 2026-11-06 夜间：versionCode `2` / versionName `0.2.0`，同签名 `adb install -r`
> 覆盖升级（保留 release 数据）；包含完整引擎 delete/search/shell、深色主题、M2.1–M2.4、
> LAN 发现、QS/小组件/通知直达。升级后先跑 `npm run release:preflight` 和
> `npm run device:regression`。

## 2. 预检（只读，随时可跑）

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/release-preflight.ps1
```

2026-11-06 夜间输出摘要：APK/元数据/签名/设备/keystore 备份全部 PASS；
设备已装 `0.2.0 (2)`（release 证书 `55df28b9`），预检仍会打一条“debug/release 证书不同”
的通用 WARN（脚本按 debug 基线比较，设备本身是 release）。

## 3. 关键事实：debug → release 不能直接覆盖（当前设备已经是 release）

- 设备当前 debug 包签名与 release 证书不同，`adb install -r app-release.apk` 会报
  `INSTALL_FAILED_UPDATE_INCOMPATIBLE`。
- release 默认 `debuggable=false`，装完后 **`run-as` 不可用**；因此
  「卸载前 `run-as tar` 备份 files/shared_prefs → 装 release → 再 restore」这条路**不成立**。
- 结论：在这台设备上，**debug → release 的切换必然丢 App 数据**（会话、SecureStore 渠道、登录态）。
  重装后需要重新登录/配置渠道。工作区文件如果重要，先手动 `adb pull` 出来。

## 4. 路径 A：干净首装（推荐用来验证 release）

需要用户确认后执行；会清掉当前 debug 包的 App 数据。

```bash
# 0) 预检 + 记录当前版本
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/release-preflight.ps1
adb shell dumpsys package cool.cnb.dshpalm | findstr version

# 1) 备份还能拿到的外部资产（工作区文件；App 私有数据 release 里读不回）
adb shell "run-as cool.cnb.dshpalm tar -cf /sdcard/workspace.tar files/workspace" || true
adb pull /sdcard/workspace.tar scratch/workspace-backup.tar || true

# 2) 卸载 debug
adb uninstall cool.cnb.dshpalm

# 3) 装 release、启动
adb install -r app/android/app/build/outputs/apk/release/app-release.apk
adb shell am start -W -n cool.cnb.dshpalm/.MainActivity
```

验收清单：

- [ ] 首启 15–25s（解压 rootfs/python），之后秒开；
- [ ] 首页/会话抽屉/设置 6 组正常，`npm run device:regression` 9 步全绿；
- [ ] 轻引擎渠道需要重新配置：账号模式要在设置里重新登录（M2.7），或填 API Key；
- [ ] 文件页能列 `/workspace`（新装为空）；
- [ ] 收不到通知/后台被杀时按「保活」页处理。

回滚：`adb uninstall cool.cnb.dshpalm` 后装 debug APK（同样会清数据）。

## 5. 路径 B：保留数据的升级（release → release / 同签名 debug）

只有**签名相同**时 `adb install -r` 才能覆盖并保留数据：

- release → release：递增 `DSH_PALM_VERSION_CODE` 后 `assembleRelease`，直接 `adb install -r`；
- debug → debug：同机 debug keystore，可直接 `-r`；
- 想让这台设备以后 debug↔release 无损切换：从现在起让 debug 变体也用 release keystore
  重新构建并**卸载装一次**（这次仍会清数据），之后两者同签名即可互覆盖。

## 6. 发布检查单

1. `npm run verify` + `npm --prefix app run typecheck` 全绿；
2. `npm run device:regression` 真机 9 步全绿；
3. 版本号已递增；`scripts/release-preflight.ps1` 全 PASS；
4. keystore + 密码两处备份存在且可解密；
5. 用户确认后再执行路径 A 的卸载/安装；
6. 装完跑「验收清单」，失败按回滚步骤退回 debug。

## 7. 0.2.8 运行时资产更新清单（2026-11-12）

0.2.8 重新裁剪了 `payload.bin`（158.6MB → 113.7MB，sha256
`d8058301c0885a343ca6ee9652bfd77861f0c6988db383a574f683c7cad75802`）。
这次裁剪修掉了误删 `yaml/dist/doc` / `linux-arm64` 原生模块的问题；如果还用旧
106.8MB 的 payload，完整引擎会启动失败。

发布前按顺序：

1. `npm run runtime:prune:check`（有 stage 时）；
2. `npm run runtime:verify`（payload/rootfs/python 三个资产）；
3. 重打 APK（`scripts/release-android.ps1` 已内置上面两步）；
4. 把新 `payload.bin` 上传到 GitHub Release `runtime-v1`，并**同时**更新
   `scripts/setup-android.sh` 的 `fetch payload.bin <sha256>`；
5. 上传 APK 到 `v0.2.8` release，确认 `site/assets/release.json` 的版本/大小/sha256；
6. 真机升级后先切一次完整模式，看 `logs/engine.log` 是否出现 `token=`；若出现
   「运行时缺关键文件」，先修 payload 再发版。

> 注意：新 payload 没上传前不要先改 setup 脚本的 hash，否则新环境 setup 会下载失败。
> 本分支暂时保留旧 hash，注释里已写新值。


## 8. 2026-11-12 新 release keystore 与 0.2.8 本机签名

- 本机原来没有 dsh-palm 的 release keystore（只有 `debug.keystore`）。2026-11-12 重新生成：
  - 文件：`app/android/keystore/release.jks`（alias `dshpalm`，PKCS12）
  - 密码：`app/android/keystore.properties`（gitignore）
  - 备份：`~/dsh-palm-keystore-backup-2026-11-12/`（含 jks + properties + README，权限 600）
  - 证书 SHA-256：`5D:07:32:30:9F:7C:CC:CE:FF:5D:70:E2:76:54:BF:2F:38:C4:82:A1:A2:08:13:30:D2:0B:A5:39:7F:BB:45:8C`
- 旧 0.2.8 的签名是 Windows 机器上的 `50:DE:06:09…`，私钥不在这台 Mac；新签名无法覆盖升级，
  2026-11-12 已按用户确认卸载重装（旧 data/会话/凭据清空）。
- 构建：`bash scripts/release-android.sh 0.2.8 28`；产物 `dist/dsh-palm-0.2.8-arm64.apk`
  （216.1MB，sha256 `9e7530ab…`），已安装到 PLR110；完整引擎首解压、Python/Office、
  轻出身自动回轻均已真机验证。
- 关于 Expo/EAS：这是带 `app/android` 原生工程和 Kotlin/proot 的 bare 项目。`eas build`
  本质也是在云端跑 Gradle，但会把项目上传；`rootfs.bin/payload.bin/python.bin` 被 `.gitignore`
  忽略，EAS 默认不会带上（需要 `.easignore` 显式反排除，约 180MB），且 EAS 需要上传 keystore
  或使用 EAS 托管的新密钥。当前继续用本地 `scripts/release-android.sh`（Gradle + Expo autolinking）。

### 8.1 发布步骤（0.2.8 历史归档）

完整 0.2.8 阶段命令与发布说明已归档至 [archive/57-release-runbook-0.2.8.md](archive/57-release-runbook-0.2.8.md) 与 [archive/56-release-notes-0.2.8.md](archive/56-release-notes-0.2.8.md)。核心上传脚本要点：

1. `node scripts/upload-release.mjs status` 检查本地 APK/payload 哈希与签名证书；
2. `node scripts/upload-release.mjs payload --replace` 上传新 `payload.bin` 到 `runtime-v1`；
3. `node scripts/upload-release.mjs apk --target …` 创建 draft release 并校验 digest 后发布。

---

## 9. EAS OTA 热更新与 0.2.9 原生基线（整合自原 `UPDATES.md`）

从 `0.2.4` 起接入 `expo-updates`（EAS Update 通道 `production`）。纯 JS/TS/资源修改可直接发 OTA；涉及 Kotlin、权限、原生包或 `runtimeVersion` 时必须重新打 APK：

- **Project ID**：`ad6383fb-4e39-4086-b79a-789f22d84eba`（`https://u.expo.dev/ad6383fb-4e39-4086-b79a-789f22d84eba`）
- **发布纯 JS OTA**（在 `app/` 目录执行）：

```powershell
$env:NODE_OPTIONS='--max-old-space-size=4096'
npx expo export --platform android --output-dir dist
npx eas-cli update --skip-bundler --input-dir dist --branch production --platform android --environment production --message "<更新说明>"
```

- **必须重打 APK 的条件**：修改 `app/android/**`（Kotlin/Gradle/Manifest/权限，如 `0.2.9` 修改 `LanDiscovery.kt`、新增 `CAMERA` 权限）或增删原生依赖（如 `0.2.9` 引入 `expo-camera`）。
- **版本升级四件套**：同步提升 `app/app.json`（`version` / `runtimeVersion`）、`app/package.json`（`version`）、`app/android/app/src/main/res/values/strings.xml`（`expo_runtime_version`）和 `app/android/app/build.gradle`（`versionCode` / `versionName`），随后在仓库根目录跑 `scripts/release-android.ps1`（Windows）或 `scripts/release-android.sh`（macOS/Linux）。
- **本地构建注意**：`createReleaseUpdatesResources` 在 `build.gradle` 中配置了强制重算，避免新图片/asset hash 过期；OTA 包按 `runtimeVersion` 严格隔离。
