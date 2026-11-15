# 0.2.8 发布 runbook（在 Mac 上执行）

> 用途：一次把 0.2.8 的运行时 payload、APK 和落地页元数据发出去。
> Release body 见 [RELEASE-NOTES-0.2.8.md](RELEASE-NOTES-0.2.8.md)，机制和签名见
> [RELEASE.md](RELEASE.md)，交接背景见 [HANDOFF-2026-11-12.md](HANDOFF-2026-11-12.md)。
>
> **不要在当前这台 Windows 上执行**：它只有 03:52 的旧包（sha256 `ECD13F…`，旧签名
> `50:DE:06…`）和修剪坏的 payload（`4ADF…`，缺 `yaml/dist/doc` 与 arm64 原生模块）。
> 2026-11-12 晚核对：要发布的 `9e7530ab…` / `d8058301…` 两个文件只存在于 Mac。

## 0. 前置

在 Mac 的仓库根目录：

- `git status` 干净，HEAD 至少包含 `718a7b0`（含本 runbook、release notes、上传脚本）；
- Node 22（`node -v`），`ANDROID_HOME` 指向 Android SDK（脚本用 build-tools 里的
  `apksigner` 校验签名；没有也能跑，但会跳过自动校验）；
- GitHub token：`export GITHUB_TOKEN=…`（classic 需要 `repo`；fine-grained 需要
  `Contents: Read and write`）。没有环境变量时脚本会读 `git credential fill`
  （macOS 钥匙串），两个都没有会在上传时报错；
- 确认 Mac 上有这两个制品（缺一个就别开始）：

```bash
ls -lh dist/dsh-palm-0.2.8-arm64.apk app/android/app/src/main/assets/payload.bin
```

## 1. 只读预检（不修改任何东西）

```bash
shasum -a 256 dist/dsh-palm-0.2.8-arm64.apk app/android/app/src/main/assets/payload.bin
npm run runtime:verify
node scripts/upload-release.mjs status \
  --expect-apk 9e7530ab5faca4758d28e833ab14cc7f78cd5099d0efee0bb6831c823940376c \
  --expect-payload d8058301c0885a343ca6ee9652bfd77861f0c6988db383a574f683c7cad75802
```

> `runtime:prune:check` 只对**还没裁剪过**的 stage 有意义。Mac 上的 `runtime/build/stage`
> 如果已经被 `prune-payload --write` 删过，它会报“stage 本身缺少必需文件”，这是预期的，
> 不要再拿它当发布阻塞；发布看的是 `payload.bin` 的 `runtime:verify`。

期望值：

| 文件 | 大小 | sha256 |
|---|---:|---|
| `dist/dsh-palm-0.2.8-arm64.apk` | 216.1 MB | `9e7530ab5faca4758d28e833ab14cc7f78cd5099d0efee0bb6831c823940376c` |
| `app/android/app/src/main/assets/payload.bin` | 113.7 MB | `d8058301c0885a343ca6ee9652bfd77861f0c6988db383a574f683c7cad75802` |
| APK 签名证书 | — | `5D:07:32:30:9F:7C:CC:CE:FF:5D:70:E2:76:54:BF:2F:38:C4:82:A1:A2:08:13:30:D2:0B:A5:39:7F:BB:45:8C` |

`status` 通过标准：

- 两个 sha256 与上表一致，最后一行是 `✓ 期望 hash 全部通过；可以按 runbook 上传。`；
- `APK 签名` 是 `✓ 5D:07:32:30:…`（不是 `50:DE:06…`）；
- `runtime-v1/payload.bin` 仍是旧的 `3944…`（说明还没传过）；
- `v0.2.8 不存在（等待创建）`；
- 发布目标提示见第 2 节。

> 如果签名是 `✗`：立即停。说明这个 APK 不是新 release key 签的，传上去会让所有
> 已装 0.2.8 的开发机无法覆盖升级，也让发布说明里的迁移路径对不上。

## 2. 决定 release tag 指向哪

截至 2026-11-12，GitHub 上**没有** `feat/native-baseline` 分支（只有 `main`、`develop`
和一堆旧 feat 分支）。release tag 必须落在一个 GitHub 上存在的分支/提交，二选一：

**方案 A：只发版本，不动 main**

```bash
git push github feat/native-baseline
# 之后的 apk 命令带 --target feat/native-baseline
```

- tag `v0.2.8` 指向 `feat/native-baseline` 的 tip（≥ `40ff2ad`，含发布材料提交），
  源码和 APK 对得上；
- 落地页仍显示 0.2.2（Pages 只从 `main` 的 `site/**` 部署），等分支合进 `main` 后自动更新；
- 适合“今晚先把版本发出去，合主干另开一轮”。

**方案 B：正式发版（推荐）**

先把 `feat/native-baseline` 合进 `main` 并 push（或用你们平时的 MR 流程），
再让命令带 `--target main`：

```bash
# 合并/推送 main 之后
node scripts/upload-release.mjs apk --target main \
  --expect-apk 9e7530ab5faca4758d28e833ab14cc7f78cd5099d0efee0bb6831c823940376c
```

- tag 指向 `main` 的新 HEAD，Pages 在 `site/**` 推上去后自动部署；
- 代价是二十多个提交一起进主干，发布和合并绑在一起。

> 不要“源码还没合就用默认 main 直接发”：tag 会指到 0.2.2 时代的代码，release 页面
> 的 Source code 和 APK 对不上。

## 3. 上传 payload 到 `runtime-v1`

这会**替换** `runtime-v1` 里现有的旧 payload（158.5 MB，`3944…`）：

```bash
node scripts/upload-release.mjs payload --replace \
  --expect-payload d8058301c0885a343ca6ee9652bfd77861f0c6988db383a574f683c7cad75802
```

验收：

- 最后出现 `digest sha256:d8058301…`，和本地一致；
- `https://github.com/equb1/dsh-palm/releases/download/runtime-v1/payload.bin` 能下载；
- 上传完成后跑 `node scripts/upload-release.mjs status`，`runtime-v1/payload.bin` 的
  sha256 应变成 `d805…`。

> 从删除旧资产到新资产上传完成之间，`scripts/setup-android.sh` 会短暂下载不到 payload；
> 这是一次几分钟的窗口，尽量一口气跑完。旧 payload 在 Mac 上如果还留着
> `runtime/build/payload.tar.gz`，它的 sha256 就是 `3944…`，可以用于回滚。

## 4. 同步 `setup-android.sh` 的 payload hash

```bash
node scripts/upload-release.mjs sync-setup
git diff scripts/setup-android.sh
```

验收：`fetch payload.bin` 这一行变成 `d805…`，rootfs、python 两行不动。
脚本会额外提醒：上面“远端 runtime-v1 release 还没上传这份资产”的注释已经过期，
提交前删掉那三行（它只提醒，不自动改注释）。
如果报“远端还不是本地 payload”，说明第 3 步没成功，回去重跑。

## 5. 发布 APK

```bash
# 可选：先看会做什么
node scripts/upload-release.mjs apk --target feat/native-baseline --dry-run \
  --expect-apk 9e7530ab5faca4758d28e833ab14cc7f78cd5099d0efee0bb6831c823940376c

# 真发（方案 A；方案 B 把 --target 换成 main）
node scripts/upload-release.mjs apk --target feat/native-baseline \
  --expect-apk 9e7530ab5faca4758d28e833ab14cc7f78cd5099d0efee0bb6831c823940376c
```

脚本会：建 **draft** release → 上传 216 MB APK → 轮询远端 digest → 发布。
上传失败不会留下一个没有 APK 的公开 release。

验收：

- `✓ …/releases/download/v0.2.8/dsh-palm-0.2.8-arm64.apk` 和 `digest sha256:9e7530ab…`；
- `✓ release 已发布`（如果加了 `--draft` 则停在 draft，需要手动 Publish）；
- 打开 `https://github.com/equb1/dsh-palm/releases/tag/v0.2.8`：
  - 不是 draft，body 是 [RELEASE-NOTES-0.2.8.md](RELEASE-NOTES-0.2.8.md) 的内容；
  - 资产是 216.1 MB；
  - `releases/latest` 已指向 v0.2.8。

## 6. 更新落地页元数据

```bash
node scripts/write-release-meta.mjs 0.2.8 dist/dsh-palm-0.2.8-arm64.apk
git diff site/assets/release.json
```

检查 `version` / `file` / `size` / `sha256`；`builtAt` 变成当前时间，正常。

提交（只提交发布相关文件，别把 `dist/`、`runtime/` 带进去）：

```bash
git add scripts/setup-android.sh site/assets/release.json \
  scripts/upload-release.mjs docs/RELEASE-NOTES-0.2.8.md docs/RELEASE-RUNBOOK-0.2.8.md
git status --short
git commit -m "chore(release): 0.2.8 发布（payload d8058301 / APK 9e7530ab）"
git push origin feat/native-baseline
```

- **方案 A**：`release.json` 先跟着分支走，落地页等合并 `main` 后再更新；
- **方案 B**：把这次提交也带到 `main` 并 push，Pages 部署后落地页显示 0.2.8。

## 7. 发布后验证

```bash
# 远端 digest 与本地对得上、文档元数据已同步
node scripts/upload-release.mjs status

# latest 直链（应 302 到 v0.2.8 的 asset）
curl -sIL https://github.com/equb1/dsh-palm/releases/latest/download/dsh-palm-0.2.8-arm64.apk \
  | grep -iE 'HTTP/|location:|content-length'

# latest release tag
curl -s https://api.github.com/repos/equb1/dsh-palm/releases/latest \
  | grep -E '"tag_name"|"name"'
```

- 方案 B 额外看落地页 `https://equb1.github.io/dsh-palm/` 是否显示 0.2.8 / 新 hash；
- 有真机的话，从 `releases/latest` 下载安装一次（新签名需要先卸载旧包）。

## 8. 回滚

**payload 传错 / 想退回旧运行时**

1. 用旧 payload 文件（`runtime/build/payload.tar.gz`，sha256 `3944…`，158,561,554 B）
   重新上传：

   ```bash
   node scripts/upload-release.mjs payload --replace \
     --payload runtime/build/payload.tar.gz \
     --expect-payload 39447c6fd0dfb287c61d852a13e2417409d3b8589159274e8e589256888e35b1
   ```

2. `node scripts/upload-release.mjs sync-setup`（会写回 `3944…`）；
3. 如果 APK 已经发了，按下面的“APK 传错”处理，或者接受“新 APK + 旧 payload”
   （APK 里的 payload 才是手机实际用的，release 的 payload 只影响从源码 setup 的环境）。

> Mac 上没有旧 payload 时：Windows 工作区的 `runtime/build/payload.tar.gz` 和
> `%TEMP%\payload-0.2.7-backup.bin` 都是同一份（158,561,554 B，sha256 `3944…`），
> 拷过来用 `--payload` 指过去即可。先把文件拷到 Mac，别在 Windows 上直接发。

**APK 传错 / 签名不对**

- 删除 release 的 APK 资产，或直接把整个 v0.2.8 release 删掉（tag 一并删），
  避免 `latest` 继续指向坏包；
- 修好构建后重跑第 5 步；不要用 `--replace` 硬覆盖后再解释，直接删干净重发更清楚。

**setup hash / release.json 提交错了**

```bash
git checkout -- scripts/setup-android.sh site/assets/release.json
```

## 9. 收尾记录

发布完成后更新：

- [HANDOFF-2026-11-12.md](HANDOFF-2026-11-12.md)：发布状态、时间、是否已合 main；
- [OPEN-ITEMS-0.2.8.md](OPEN-ITEMS-0.2.8.md) §7/§8：把“未上传”勾掉；
- [RELEASE.md](RELEASE.md) §8.1：替换成最终 URL / hash / tag；
- 如果走了方案 A，记一条“main 待合并，落地页仍 0.2.2”，别让下一个人以为 Pages 坏了。
