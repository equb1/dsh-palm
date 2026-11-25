/**
 * 真机 UI 回归（E5）：用 adb + uiautomator 跑一遍关键路径。
 *
 * 前置：设备已连接（无线 adb 掉线时先 adb connect）、APK 已安装。
 *   node --import tsx scripts/device-regression.ts [--skip-full-engine]
 *   node --import tsx scripts/device-regression.ts --list
 *   node --import tsx scripts/device-regression.ts --help
 */
import assert from 'node:assert/strict';

import {
  adb,
  dumpNodes,
  keyevent,
  screenshot,
  scrollUntilText,
  swipeRatio,
  tryTap,
  waitFor,
} from './device-ui';

const PKG = process.env.DSH_PALM_PKG ?? 'cool.cnb.dshpalm';

export interface RegressionOptions {
  help: boolean;
  list: boolean;
  skipFullEngine: boolean;
}

export const E5_STEP_NAMES = [
  '冷启动到首页',
  '抽屉筛选与设置入口',
  '设置五组',
  '文件子页返回设置',
  '账号二级页',
  '快速模式渠道与离线语音卡',
  '后台持续运行弹窗',
  '本机引擎页',
  '引擎启停',
  '返回首页',
] as const;

export function parseRegressionArgs(argv: readonly string[]): RegressionOptions {
  return {
    help: argv.includes('--help') || argv.includes('-h'),
    list: argv.includes('--list'),
    skipFullEngine: argv.includes('--skip-full-engine'),
  };
}

function textNodes(): string[] {
  return dumpNodes()
    .map((node) => `${node.text} ${node.desc}`.trim())
    .filter(Boolean);
}

function hasText(needle: string): boolean {
  return textNodes().some((text) => text.includes(needle));
}

function step(name: string, fn: () => Promise<void> | void): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      console.log(`ok - ${name}`);
    })
    .catch((error: unknown) => {
      screenshot(`ui-regression-fail-${name.replace(/[^a-z0-9]+/gi, '-')}`);
      throw error;
    });
}

function printHelp(): void {
  console.log(`DSH-Palm 真机 UI 回归 (E5)

用法:
  node --import tsx scripts/device-regression.ts [选项]

选项:
  --skip-full-engine   跳过耗时的完整模式 (proot) 启停切换验证
  --list               仅打印回归步骤清单并退出
  --help, -h           打印本帮助并退出

环境变量:
  ADB_SERIAL           指定目标 adb 设备序列号
  DSH_PALM_PKG         包名（默认 cool.cnb.dshpalm）`);
}

async function main(): Promise<void> {
  const opts = parseRegressionArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.list) {
    for (const [idx, name] of E5_STEP_NAMES.entries()) {
      console.log(`${idx + 1}. ${name}`);
    }
    return;
  }

  await step('冷启动到首页', async () => {
    adb(['shell', `am force-stop ${PKG}`]);
    adb(['shell', `am start -W -n ${PKG}/cool.cnb.dshpalm.MainActivity`]);
    const home = await waitFor('需要我做点什么？', 45);
    assert.ok(home, '首页问候没出现（bundle/引擎没起？）');
  });

  await step('抽屉筛选与设置入口', async () => {
    assert.ok(tryTap('打开会话列表'), '抽屉按钮没找到');
    assert.ok(await waitFor('设置', 10), '抽屉里没有设置入口');
    assert.ok(hasText('待确认'), '筛选胶囊缺失');
    assert.ok(hasText('未读'), '筛选胶囊缺失');
    assert.ok(tryTap('设置'), '点不到设置');
  });

  await step('设置五组', async () => {
    assert.ok(await waitFor('搜索设置', 10), '设置页没出现');
    assert.ok(hasText('工作区'), '工作区组缺失');
    assert.ok(hasText('扩展'), '扩展组缺失');
    assert.ok(hasText('账号数据'), '账号数据组缺失');
    assert.ok(await scrollUntilText('引擎系统', 'up', 4), '引擎系统组缺失');
    assert.ok(await scrollUntilText('外观关于', 'up', 4), '外观关于组缺失');
    screenshot('ui-regression-settings');
    swipeRatio(0.28, 0.85, 350);
    swipeRatio(0.28, 0.85, 350);
    await waitFor('搜索设置', 5);
  });

  await step('文件子页返回设置', async () => {
    assert.ok(await scrollUntilText('文件管理', 'up', 3), '找不到文件管理入口');
    assert.ok(tryTap('文件管理'), '点不到文件管理');
    assert.ok(await waitFor('文件', 10), '文件页没出现');
    assert.ok(hasText('工作区') || hasText('目录') || hasText('文件'), '文件页为空');
    screenshot('ui-regression-files');
    keyevent('BACK');
    assert.ok(await waitFor('搜索设置', 10), '从文件页返回没有回到设置');
  });

  await step('账号二级页', async () => {
    assert.ok(await scrollUntilText('DeepSeek 账号', 'up', 4), '找不到账号 tile');
    assert.ok(tryTap('DeepSeek 账号'), '点不到账号 tile');
    assert.ok(await waitFor('平台授权', 10), '账号二级页没出现');
    keyevent('BACK');
    assert.ok(await waitFor('搜索设置', 10), '账号页返回设置失败');
  });

  await step('快速模式渠道与离线语音卡', async () => {
    assert.ok(await scrollUntilText('快速模式渠道', 'up', 4), '找不到快速模式渠道入口');
    assert.ok(tryTap('快速模式渠道'), '点不到快速模式渠道');
    assert.ok(await waitFor('本地离线语音识别 (SenseVoice)', 10), '离线语音卡片缺失');
    keyevent('BACK');
    assert.ok(await waitFor('搜索设置', 10), '渠道页返回设置失败');
  });

  await step('后台持续运行弹窗', async () => {
    assert.ok(await scrollUntilText('后台持续运行（不中断）', 'up', 5), '找不到后台持续运行入口');
    assert.ok(tryTap('后台持续运行（不中断）'), '点不到后台持续运行入口');
    assert.ok(await waitFor('去系统设置', 8), '后台持续运行设置引导弹窗没弹出');
    assert.ok(tryTap('关闭'), '关不掉后台持续运行弹窗');
    assert.ok(await waitFor('搜索设置', 8), '关闭弹窗后没留在设置页');
  });

  await step('本机引擎页', async () => {
    assert.ok(await scrollUntilText('完整模式', 'up', 5), '找不到完整模式入口');
    assert.ok(tryTap('完整模式'), '点不到完整模式 tile');
    assert.ok(await waitFor('本机引擎', 10), '引擎页没出现');
    assert.ok(hasText('引擎'), '引擎状态缺失');
    assert.ok(hasText('桥'), '桥状态缺失');
    screenshot('ui-regression-engine');
  });

  await step('引擎启停', async () => {
    if (opts.skipFullEngine) {
      console.log('skip - 已指定 --skip-full-engine，跳过 proot 启停');
      return;
    }
    if (!hasText('完整模式（本机）')) {
      assert.ok(tryTap('切到完整模式'), '点不到切到完整模式');
      assert.ok(await waitFor('完整模式（本机）', 90), '完整模式没起来');
    }
    screenshot('ui-regression-engine-running');
    assert.ok(hasText('完整模式'), '当前不在完整模式');
    assert.ok(tryTap('切回快速模式') || tryTap('停止 proot'), '点不到切回快速模式/停止 proot');
    assert.ok(await waitFor('快速模式', 60), '快速模式没恢复');
  });

  await step('返回首页', async () => {
    keyevent('BACK');
    assert.ok(await waitFor('搜索设置', 10), '引擎页返回设置失败');
    keyevent('BACK');
    assert.ok(await waitFor('需要我做点什么？', 10), '返回后没回首页');
  });

  console.log('\n真机 UI 回归通过（E5）');
}

if (process.argv[1]?.endsWith('device-regression.ts')) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
