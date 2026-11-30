import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildBackgroundHealthSummary,
  detectOemBrand,
  getOemKeepaliveGuide,
} from '../app/src/lib/backgroundHealth';

describe('纯本机合规后台保活健康体检（backgroundHealth）', () => {
  it('detectOemBrand：准确识别国内主流手机品牌及子品牌', () => {
    assert.equal(detectOemBrand('OPPO', 'OPPO'), 'oppo');
    assert.equal(detectOemBrand('OnePlus', 'OnePlus'), 'oppo');
    assert.equal(detectOemBrand('realme', 'realme'), 'oppo');
    assert.equal(detectOemBrand('Xiaomi', 'Redmi'), 'xiaomi');
    assert.equal(detectOemBrand('vivo', 'iQOO'), 'vivo');
    assert.equal(detectOemBrand('HONOR', 'HONOR'), 'honor');
    assert.equal(detectOemBrand('HUAWEI', 'HUAWEI'), 'huawei');
    assert.equal(detectOemBrand('samsung', 'samsung'), 'samsung');
    assert.equal(detectOemBrand('Google', 'Pixel'), 'generic');
  });

  it('buildBackgroundHealthSummary：三步体检状态随通知权限、电池白名单与总开关准确联动', () => {
    const disabled = buildBackgroundHealthSummary(false, {
      notificationsGranted: true,
      batteryWhitelisted: true,
      manufacturer: 'OPPO',
      brand: 'OnePlus',
      model: 'PLR110',
      sdkInt: 36,
      hasOemRoute: true,
    });
    assert.equal(disabled.level, 'disabled');
    assert.equal(disabled.guide.brand, 'oppo');

    const needsAction = buildBackgroundHealthSummary(true, {
      notificationsGranted: false,
      batteryWhitelisted: false,
      manufacturer: 'Xiaomi',
      brand: 'Redmi',
      model: '23113RKC6C',
      sdkInt: 35,
      hasOemRoute: true,
    });
    assert.equal(needsAction.level, 'needs_action');
    assert.equal(needsAction.items.length, 3);
    assert.equal(needsAction.items[0]!.status, 'warn');
    assert.equal(needsAction.items[1]!.status, 'warn');
    assert.equal(needsAction.items[2]!.status, 'guide');
    assert.ok(needsAction.guide.steps.includes('无限制'));

    const ready = buildBackgroundHealthSummary(true, {
      notificationsGranted: true,
      batteryWhitelisted: true,
      manufacturer: 'vivo',
      brand: 'iQOO',
      model: 'V2405A',
      sdkInt: 35,
      hasOemRoute: true,
    });
    assert.equal(ready.level, 'ready');
    assert.equal(ready.items[0]!.status, 'ok');
    assert.equal(ready.items[1]!.status, 'ok');
    assert.equal(getOemKeepaliveGuide('honor').brand, 'honor');
  });
});
