import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  extractReleaseNotesFromManifest,
  parseAppReleaseManifest,
  resolveUnifiedUpdateOffer,
  sanitizeReleaseLine,
  sanitizeReleaseNotes,
} from '../app/src/lib/appRelease';

describe('应用更新弹窗 · 热更新与完整安装包双通道及隐私脱敏', () => {
  it('sanitizeReleaseNotes 彻底脱敏个人账号、仓库用户名、URL、邮箱与 commit hash', () => {
    const cleaned = sanitizeReleaseNotes([
      '- 发布自 @npcdyc/dsh-palm 修复白屏问题',
      '查看 https://github.com/equb1/dsh-palm/releases/tag/v0.2.33 详情',
      '提交 a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2 优化朗读速度',
      '联系 test@example.com 反馈（npcdyc）',
    ]);
    assert.ok(cleaned.length >= 3);
    for (const line of cleaned) {
      assert.equal(/npcdyc|equb1|https?:\/\/|@example\.com|[0-9a-f]{40}/i.test(line), false, line);
    }
    assert.ok(cleaned.some((l) => l.includes('修复白屏问题')));
    assert.ok(cleaned.some((l) => l.includes('优化朗读速度')));
    assert.equal(sanitizeReleaseLine(''), '');
  });

  it('extractReleaseNotesFromManifest 正确读取 Expo EAS manifest 中携带的热更新日志', () => {
    const extracted = extractReleaseNotesFromManifest({
      id: 'upd-1',
      extra: {
        expoClient: {
          version: '0.2.33',
          extra: {
            releaseNotes: {
              title: '体验优化热更新',
              publishedAt: '2026-12-03',
              items: ['优化模型与语音设置结构', '修复部分机型列表闪烁（@npcdyc）'],
            },
          },
        },
      },
    });
    assert.equal(extracted.title, '体验优化热更新');
    assert.equal(extracted.publishedAt, '2026-12-03');
    assert.deepEqual(extracted.notes, ['优化模型与语音设置结构', '修复部分机型列表闪烁']);
  });

  it('resolveUnifiedUpdateOffer 优先提示更高版本完整安装包（APK），同版本时提示热更新（OTA）且均带更新内容', () => {
    const manifest = parseAppReleaseManifest({
      version: '0.2.33',
      versionCode: 53,
      apkUrl: 'https://expo.dev/artifacts/eas/example.apk',
      sizeBytes: 245_000_000,
      publishedAt: '2026-12-03',
      notes: ['支持应用内下载安装新版 APK', '拆分独立语音设置页'],
      ota: {
        runtimeVersion: '0.2.33',
        title: '热更新优化',
        notes: ['修复语音音色展示文案'],
      },
    });
    assert.ok(manifest);

    // 1. 当前 0.2.32 < 0.2.33 -> 优先完整安装包
    const apkOffer = resolveUnifiedUpdateOffer({
      currentVersion: '0.2.32',
      currentRuntimeVersion: '0.2.32',
      releaseManifest: manifest,
      otaCheck: { available: true, notes: ['旧热更新'] },
    });
    assert.equal(apkOffer?.kind, 'apk');
    assert.equal(apkOffer?.version, '0.2.33');
    assert.deepEqual(apkOffer?.notes, ['支持应用内下载安装新版 APK', '拆分独立语音设置页']);

    // 2. 当前已是 0.2.33，但有同版本热更新（manifest 自带 notes）
    const otaFromManifest = resolveUnifiedUpdateOffer({
      currentVersion: '0.2.33',
      currentRuntimeVersion: '0.2.33',
      releaseManifest: manifest,
      otaCheck: { available: true, updateId: 'u-1', notes: ['修复工具栏链接跳转'] },
    });
    assert.equal(otaFromManifest?.kind, 'ota');
    assert.deepEqual(otaFromManifest?.notes, ['修复工具栏链接跳转']);

    // 3. 当前已是 0.2.33，热更新 manifest 没带 notes 时自动回退云端 latest.json 的 ota.notes
    const otaFallback = resolveUnifiedUpdateOffer({
      currentVersion: '0.2.33',
      currentRuntimeVersion: '0.2.33',
      releaseManifest: manifest,
      otaCheck: { available: true, updateId: 'u-2' },
    });
    assert.equal(otaFallback?.kind, 'ota');
    assert.deepEqual(otaFallback?.notes, ['修复语音音色展示文案']);

    // 4. 均无更新 -> null
    const none = resolveUnifiedUpdateOffer({
      currentVersion: '0.2.33',
      currentRuntimeVersion: '0.2.33',
      releaseManifest: manifest,
      otaCheck: { available: false },
    });
    assert.equal(none, null);
  });

  it('隐私守卫：UpdateScreen 与 AppUpdateModal 源码中不得出现个人账号名 npcdyc', () => {
    const updateScreen = fs.readFileSync(
      path.resolve(process.cwd(), 'app/src/ui/settings/UpdateScreen.tsx'),
      'utf8',
    );
    const updateModal = fs.readFileSync(
      path.resolve(process.cwd(), 'app/src/ui/components/AppUpdateModal.tsx'),
      'utf8',
    );
    assert.equal(/npcdyc/i.test(updateScreen), false);
    assert.equal(/npcdyc/i.test(updateModal), false);
  });
});
