/**
 * 真机 UI 回归（E5）：用 adb + uiautomator 跑一遍关键路径。
 *
 * 前置：设备已连接（无线 adb 掉线时先 adb connect）、release APK 已安装。
 *   node --import tsx scripts/device-regression.ts
 *
 * 覆盖：冷启动 → 抽屉筛选/设置入口 → 设置五组 → 文件子页返回设置
 *       → 账号二级页 → 本机引擎页/启停 → 返回首页。
 * 失败时抛出并保留截图。
 */
import assert from 'node:assert/strict';

import { adb, dumpNodes, keyevent, screenshot, tryTap, waitFor } from './device-ui';

const PKG = process.env.DSH_PALM_PKG ?? 'cool.cnb.dshpalm';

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

async function main(): Promise<void> {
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
    // 后面两组在首屏下方，滚动后再断言
    adb(['shell', 'input', 'swipe', '636', '2200', '636', '900', '400']);
    assert.ok(await waitFor('引擎系统', 10), '引擎系统组缺失');
    adb(['shell', 'input', 'swipe', '636', '2200', '636', '900', '400']);
    assert.ok(await waitFor('外观关于', 10), '外观关于组缺失');
    screenshot('ui-regression-settings');
    adb(['shell', 'input', 'swipe', '636', '900', '636', '2400', '400']);
    adb(['shell', 'input', 'swipe', '636', '900', '636', '2400', '400']);
    await waitFor('搜索设置', 5);
  });

  await step('文件子页返回设置', async () => {
    assert.ok(tryTap('文件管理'), '点不到文件管理');
    assert.ok(await waitFor('文件', 10), '文件页没出现');
    assert.ok(hasText('工作区') || hasText('目录') || hasText('文件'), '文件页为空');
    screenshot('ui-regression-files');
    keyevent('BACK');
    assert.ok(await waitFor('搜索设置', 10), '从文件页返回没有回到设置');
  });

  await step('账号二级页', async () => {
    assert.ok(tryTap('DeepSeek 账号'), '点不到账号 tile');
    assert.ok(await waitFor('平台授权', 10), '账号二级页没出现');
    keyevent('BACK');
    assert.ok(await waitFor('搜索设置', 10), '账号页返回设置失败');
  });

  await step('本机引擎页', async () => {
    for (let i = 0; i < 4 && !hasText('完整引擎'); i += 1) {
      adb(['shell', 'input', 'swipe', '636', '2200', '636', '900', '400']);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.ok(tryTap('完整引擎'), '点不到完整引擎 tile');
    assert.ok(await waitFor('本机引擎', 10), '引擎页没出现');
    assert.ok(hasText('引擎'), '引擎状态缺失');
    assert.ok(hasText('桥'), '桥状态缺失');
    screenshot('ui-regression-engine');
  });

  await step('引擎启停', async () => {
    if (!hasText('完整模式')) {
      assert.ok(tryTap('切到完整引擎'), '点不到切到完整引擎');
      assert.ok(await waitFor('完整模式', 90), '完整引擎没起来');
    }
    screenshot('ui-regression-engine-running');
    assert.ok(hasText('完整模式'), '当前不在完整模式');
    assert.ok(tryTap('停止 proot'), '点不到停止 proot');
    assert.ok(await waitFor('轻模式', 60), '完整引擎没停下来');
  });

  await step('返回首页', async () => {
    keyevent('BACK');
    assert.ok(await waitFor('搜索设置', 10), '引擎页返回设置失败');
    keyevent('BACK');
    assert.ok(await waitFor('需要我做点什么？', 10), '返回后没回首页');
  });

  console.log('\n真机 UI 回归通过（E5）');
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
