# 存储与运行时体积（0.2.8）

## 1. 问题：不是 APK 大，是解压膨胀

2026-11-12 在 PLR110 实测：

| 应用 | APK | data | cache | 合计 |
|---|---:|---:|---:|---:|
| WorkBuddy 2.8.0 | 360.20 MB | 81.12 MB | 41.85 MB | **约 459 MB** |
| 锦囊 0.2.7 | 251.86 MB | 1.01 GB | 5.48 MB | **约 1.29 GB** |

WorkBuddy 是 Flutter，`extractNativeLibs=false`，运行时代码/资源留在 APK 里，所以 data 只有 81MB。
锦囊的 APK 里是压缩的 `rootfs.bin/payload.bin/python.bin`，首次启动又解压约 900MB 到
`files/runtime`，APK 和 data 各存一份；加上启动无条件预热 proot，所以只用轻引擎也会膨胀。

## 2. 0.2.8 已做

- 冷启动不再无条件 `warmLocalHost()`；trigger 档不预热/不解压。
- 升级启动时 `RuntimeInstaller.cleanupStale()` 删除版本不一致的旧 `runtime/rootfs`，
  保留 `home/.dsh`、`workspace`、`bridge`。
- `RuntimeInstaller.pruneRuntime()` 在解压后删除 docs/man/apt 缓存/非中文 locale/
  Python test/tkinter/ensurepip 等。
- `scripts/prune-payload.mjs` 裁剪 payload：
  - 删除 `.d.ts/.d.mts/.d.cts`、`.map`、tests/docs、`.pdb/.exe/.dll`/非目标平台 prebuild、
    未使用的 sharp wasm；
  - 手机架构 `linux-arm64` 的原生模块**必须保留**，`yaml/dist/doc` 这类被运行时
    `require('./doc/…')` 的目录也必须保留（见第 3 节事故记录）；
  - 2026-11-12 重新裁剪：32707 个条目，`payload.bin` 158.6MB → 113.7MB，
    sha256 `d8058301c0885a343ca6ee9652bfd77861f0c6988db383a574f683c7cad75802`。
- 提升 `RuntimeInstaller.VERSION`，已安装设备升级后会自动清旧 runtime、下次完整模式重新解压裁剪版。
- 完整引擎成功跑过一次后 `keepFullWarm=true`：回轻不杀 proot，后台冷启动会热备，
  避免每次临时切完整都重新等 13.7 秒。

2026-11-12 真机（PLR110，完整 runtime 已解压）：

| 项 | 实测 |
|---|---:|
| APK | 216.1 MB（sha256 `9e7530ab…`） |
| data | 958.52 MB |
| cache | 约 0.84 MB |
| lib | 17.43 MB |
| App PSS（完整模式） | 154.7 MB（不含 proot 子进程） |
| 首解压耗时 | rootfs 0s / payload 7s / python 0s |

data 比目标 0.8–0.9GB 略高，主要是本次保留了 `sherpa-onnx-linux-arm64`（运行时引用保护）
并多了 Python/Office 层；要再降只能做 Lite/runtime pack 或更小的 Node/Ubuntu 构建。

## 3. 裁剪事故：完整模式启动失败（2026-11-12）

0.2.8 第一次裁剪把目录名命中 `doc/test/spec` 的**运行时目录**也删了，最典型的是：

```text
opt/dsh/node_modules/yaml/dist/doc/   ← YAML 包的运行时模块（Document/parse）
```

`dsh-settings`、`dsh-config-editor`、`dsh-credentials-local` 都在启动时 `import { parse } from "yaml"`，
`yaml/dist/index.js` 又 `require('./doc/Document.js')`。文件被删后完整引擎一启动就
`MODULE_NOT_FOUND`，表现为「完整模式启动失败 / 引擎没在 40 秒内打印 token」。

同一次裁剪还会删掉 `node-pty/prebuilds/linux-arm64/pty.node`（手机自己的架构），
终端/PTY 相关功能会坏。

现在的规则（`scripts/lib/prune-rules.mjs`）：

1. 目录名命中 `doc/test/spec/docs/examples…` 时，先跳过：
   - 包根（目录里有 `package.json`，例如 `@standard-schema/spec`）；
   - 被存活 JS 相对引用的目录（扫描 `require('./doc/…')` / `import … from './doc/…'`）；
2. 原生 `*.node` 只删非目标平台（win32/darwin/linux-x64/musl）；`linux-arm64`、`linux_arm64`、
   `android-arm64`、`glibc` 段一律保留；
3. `.d.ts` 用后缀匹配（`path.extname('x.d.ts')` 只会得到 `.ts`，旧脚本其实没删掉声明文件）；
4. `pruneRuntime()` 不再删 `pip/_vendor`（pip 自己 `import pip._vendor.requests`）。

新增自检：

```bash
npm run runtime:prune:check   # 规则自检：必需文件不会被误删
npm run runtime:verify        # 校验 assets/payload.bin / rootfs.bin / python.bin
```

`RuntimeInstaller.install()` 写 marker 前会校验 `bin/sh`、`opt/node/bin/node`、
`@deepseek-ai/dsh/lib/bin.js`、`yaml/dist/index.js`、`yaml/dist/doc/Document.js`；
缺任何一个直接报「运行时缺关键文件」，不再等 60 秒超时。

## 4. 目标与边界

| 形态 | 目标 |
|---|---|
| 未装完整运行时（纯轻引擎） | 约 300–450 MB（APK + 会话/缓存） |
| 完整运行时（裁剪版，含 Python/Office） | 约 0.8–0.9 GB |
| 轻量 + 手动清理运行时后 | 回到约 300–450 MB |

完整引擎是 Linux + Node + Python，解压后存在硬下限；`<500MB` 需要后续做
Lite APK/运行时按需下载包或更小的 Node/Ubuntu 构建。本次先把“默认常驻 1.29GB”
和“启动无条件解压”消掉。

## 5. 构建/验证

```bash
npm run runtime:prune            # dry-run，打印会删什么/保护了什么
npm run runtime:prune:check      # 规则自检（CI 用）
npm run runtime:prune -- --write # 真正裁剪并重打 payload.bin
npm run runtime:verify           # 校验三个运行时资产
npm run typecheck
npm test
```

真机：

```bash
adb shell cmd package get-package-storage-stats --user 0 cool.cnb.dshpalm
adb shell dumpsys meminfo cool.cnb.dshpalm
```

注意：`--write` 会改写 `app/android/app/src/main/assets/payload.bin`；发布前需要
同步 `scripts/setup-android.sh` 的 payload 哈希和 release 资产。**新 payload 没上传前
不要先改 setup 脚本的 hash**，否则新环境 setup 会 404/校验失败；本分支暂时保留旧 hash。
