/**
 * 把真引擎桥打包成单文件 JS，好在手机上直接 `node dsh-palm-bridge.mjs` 跑。
 * 不依赖 tsx、不依赖 node_modules —— 手机上装个 node 就够了。
 *
 *   node scripts/build-bridge.mjs
 */
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const OUT = 'dist/dsh-palm-bridge.cjs';
/** 同时也放进 APK 的 assets：运行时每次启动同步进 rootfs，改桥就不用重打 payload */
const ASSET = 'app/android/app/src/main/assets/patch/dsh-palm-bridge.cjs';

mkdirSync('dist', { recursive: true });
mkdirSync('app/android/app/src/main/assets/patch', { recursive: true });

const result = await build({
  entryPoints: ['engine/src/real/main.ts'],
  outfile: OUT,
  bundle: true,
  platform: 'node',
  target: 'node20',
  // 桥运行在 Node 里，但 just-bash 的 Node 入口带 @mongodb-js/zstd / node-liblzma
  // 这类可选原生模块；我们只需要它的纯 JS 解释器 + 自己的 SandboxFs，所以固定走 browser 入口。
  plugins: [
    {
      name: 'just-bash-browser',
      setup(build) {
        build.onResolve({ filter: /^just-bash$/ }, () => ({
          path: resolve('app/node_modules/just-bash/dist/bundle/browser.js'),
        }));
      },
    },
  ],
  // CJS：ws 这类 CommonJS 依赖里有 require('events')，打成 ESM 会炸（Dynamic require is not supported）
  format: 'cjs',
  banner: {
    js: [
      '#!/usr/bin/env node',
      '// dsh-palm 真引擎桥（单文件版）',
      '// 用法: node dsh-palm-bridge.cjs [--port 8787] [--no-pair]',
    ].join('\n'),
  },
  logLevel: 'info',
  minify: true,
  legalComments: 'none',
});

if (result.errors.length > 0) {
  for (const err of result.errors) console.error(err);
  process.exit(1);
}

const size = statSync(OUT).size;
copyFileSync(OUT, ASSET);
for (const launcher of ['start-pc-host.ps1', 'start-pc-host.bat', 'start-pc-host.command']) {
  copyFileSync(`scripts/host-launcher/${launcher}`, `dist/${launcher}`);
}
mkdirSync('dist/dsh-plugin-palm', { recursive: true });
copyFileSync(OUT, 'dist/dsh-plugin-palm/dsh-palm-bridge.cjs');
for (const pluginFile of ['package.json', 'index.cjs', 'install-plugin.ps1', 'install-plugin.sh']) {
  copyFileSync(`scripts/dsh-plugin-palm/${pluginFile}`, `dist/dsh-plugin-palm/${pluginFile}`);
}
console.log(`\n打包完成: ${OUT}  ${(size / 1024).toFixed(1)} KB`);
console.log(`APK 补丁: ${ASSET}`);
console.log('启动脚本: dist/start-pc-host.{ps1,bat,command}');
console.log('桌面端插件包: dist/dsh-plugin-palm/');
