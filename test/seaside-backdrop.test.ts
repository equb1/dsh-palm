import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  buildSeamlessWavePaths,
  buildSeaSparklePoints,
} from '../app/src/ui/components/seasideMath';
import { seasideShaderAvailable } from '../app/src/ui/components/SeasideShaderView';

describe('碧海晴空无缝波浪与波光分布校验', () => {
  it('双周期无缝波浪在 0 / W / 2W 处均精准回到 baseY', () => {
    const spec = buildSeamlessWavePaths({
      periodWidth: 390,
      baseY: 44,
      amplitude: 16,
      svgHeight: 168,
    });
    assert.equal(spec.periodWidth, 390);
    assert.ok(spec.crestPath.startsWith('M 0 44'));
    assert.ok(spec.crestPath.includes(' 390 44 '));
    assert.ok(spec.crestPath.endsWith(' 780 44'));
    assert.ok(spec.fillPath.endsWith('L 780 168 L 0 168 Z'));
  });

  it('窄屏夹断至少 320px 且星芒避开底部输入框完全暴露在海平面上方', () => {
    const spec = buildSeamlessWavePaths({
      periodWidth: 280,
      baseY: 40,
      amplitude: 12,
      svgHeight: 140,
    });
    assert.equal(spec.periodWidth, 320);

    const points = buildSeaSparklePoints(412);
    assert.equal(points.length, 6);
    for (const pt of points) {
      assert.ok(pt.x >= 0 && pt.x <= 412);
      assert.ok(pt.bottomOffset >= 200, '波光星芒需位于底部输入区之上以保证清晰可见');
    }
  });

  it('V4 原生 AGSL 着色器视图已注册且节点环境安全降级', () => {
    assert.equal(seasideShaderAvailable, false);
    const shaderKt = readFileSync(
      join(process.cwd(), 'app/android/app/src/main/java/cool/cnb/dshpalm/ui/SeasideShaderView.kt'),
      'utf8',
    );
    assert.ok(shaderKt.includes('RuntimeShader'));
    assert.ok(shaderKt.includes('waterCaustics'));
    assert.ok(shaderKt.includes('Choreographer'));
    const hostPkg = readFileSync(
      join(process.cwd(), 'app/android/app/src/main/java/cool/cnb/dshpalm/host/HostPackage.kt'),
      'utf8',
    );
    assert.ok(hostPkg.includes('SeasideShaderViewManager'));
    // 防止 Metro 扩展名不对称导致 Android 跳过 .native 实现（统一成对使用 .ts + .native.ts）
    assert.equal(
      existsSync(join(process.cwd(), 'app/src/ui/components/SeasideShaderView.ts')),
      true,
    );
    assert.equal(
      existsSync(join(process.cwd(), 'app/src/ui/components/SeasideShaderView.native.ts')),
      true,
    );
    assert.equal(
      existsSync(join(process.cwd(), 'app/src/ui/components/SeasideShaderView.native.tsx')),
      false,
    );
  });
});
