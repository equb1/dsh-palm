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
  - 删除 `.d.ts/.d.mts/.d.cts`（约 65.7MB）、`.map`（39MB）、tests/docs（约 74.7MB）、
    `.pdb/.exe/.dll`/win32 prebuild（24.3MB）、未使用 voice sherpa（38MB）+ sharp wasm（8.7MB）；
  - 本次 dry-run：删除 5569 项，约 185.2MB；stage 629.9MB → 444.6MB；
    `payload.bin` 158.6MB → 106.8MB。
- 提升 `RuntimeInstaller.VERSION`，已安装设备升级后会自动清旧 runtime、下次完整模式重新解压裁剪版。
- 完整引擎成功跑过一次后 `keepFullWarm=true`：回轻不杀 proot，后台冷启动会热备，
  避免每次临时切完整都重新等 13.7 秒。

## 3. 目标与边界

| 形态 | 目标 |
|---|---|
| 未装完整运行时（纯轻引擎） | 约 300–450 MB（APK + 会话/缓存） |
| 完整运行时（裁剪版，含 Python/Office） | 约 0.8–0.9 GB |
| 轻量 + 手动清理运行时后 | 回到约 300–450 MB |

完整引擎是 Linux + Node + Python，解压后存在硬下限；`<500MB` 需要后续做
Lite APK/运行时按需下载包或更小的 Node/Ubuntu 构建。本次先把“默认常驻 1.29GB”
和“启动无条件解压”消掉。

## 4. 构建/验证

```bash
npm run runtime:prune            # dry-run，打印会删什么
npm run runtime:prune -- --write # 真正裁剪并重打 payload.bin
npm run typecheck
npm test
```

真机：

```bash
adb shell cmd package get-package-storage-stats --user 0 cool.cnb.dshpalm
adb shell dumpsys meminfo cool.cnb.dshpalm
```

注意：`--write` 会改写 `app/android/app/src/main/assets/payload.bin`；发布前需要
同步 `scripts/setup-android.sh` 的 payload 哈希和 release 资产。
