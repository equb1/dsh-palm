import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  acquireFullModuleLease,
  canUnmountFullModule,
  clearAllFullModuleLeases,
  createFullModuleState,
  describeFullModuleStatus,
  FULL_MODULE_UNMOUNT_COOLDOWN_MS,
  fullModuleLeaseCount,
  releaseFullModuleLease,
} from '../app/src/state/fullRuntimeModule';

describe('FullRuntimeModule · 本地执行能力模块按需租约与自动卸载', () => {
  it('多租约并存时不卸载；全部归零后进入 120s 短冷却，到期自动卸载', () => {
    const t0 = 1_700_000_000_000;
    let mod = createFullModuleState();
    assert.equal(describeFullModuleStatus(mod, 'light', false), 'unloaded');

    mod = acquireFullModuleLease(mod, { id: 'turn:s1', kind: 'turn', reason: '运行脚本', now: t0 });
    mod = acquireFullModuleLease(mod, { id: 'view:terminal', kind: 'terminal', reason: '打开终端', now: t0 + 100 });
    assert.equal(fullModuleLeaseCount(mod), 2);
    assert.equal(mod.releasedAt, null);
    assert.equal(describeFullModuleStatus(mod, 'full', true), 'active');

    // 只释放 1 份租约：仍持有终端租约，不进冷却
    mod = releaseFullModuleLease(mod, 'turn:s1', t0 + 1000);
    assert.equal(fullModuleLeaseCount(mod), 1);
    assert.equal(mod.releasedAt, null);
    assert.equal(
      canUnmountFullModule(mod, {
        now: t0 + 1_000_000,
        engineMode: 'light',
        prootWarm: true,
        tier: 'trigger',
        busy: false,
        pendingApprovals: 0,
      }),
      false,
    );

    // 释放全部租约：进入 120s 冷却态
    const releaseTime = t0 + 5000;
    mod = releaseFullModuleLease(mod, 'view:terminal', releaseTime);
    assert.equal(fullModuleLeaseCount(mod), 0);
    assert.equal(mod.releasedAt, releaseTime);
    assert.equal(describeFullModuleStatus(mod, 'light', true), 'cooling');

    // 冷却未满 120s -> 不卸载
    assert.equal(
      canUnmountFullModule(mod, {
        now: releaseTime + FULL_MODULE_UNMOUNT_COOLDOWN_MS - 1,
        engineMode: 'light',
        prootWarm: true,
        tier: 'trigger',
        busy: false,
        pendingApprovals: 0,
      }),
      false,
    );

    // 冷却满 120s -> 触发自动卸载
    assert.equal(
      canUnmountFullModule(mod, {
        now: releaseTime + FULL_MODULE_UNMOUNT_COOLDOWN_MS,
        engineMode: 'light',
        prootWarm: true,
        tier: 'trigger',
        busy: false,
        pendingApprovals: 0,
      }),
      true,
    );

    // 常备档 / 忙碌 / 待审批 / 电脑宿主均阻止卸载
    for (const guard of [
      { tier: 'always' as const },
      { busy: true },
      { pendingApprovals: 1 },
      { isRemote: true },
    ]) {
      assert.equal(
        canUnmountFullModule(mod, {
          now: releaseTime + FULL_MODULE_UNMOUNT_COOLDOWN_MS + 10_000,
          engineMode: 'light',
          prootWarm: true,
          tier: 'trigger',
          busy: false,
          pendingApprovals: 0,
          ...guard,
        }),
        false,
      );
    }

    // 清空租约幂等
    const cleared = clearAllFullModuleLeases(mod, releaseTime + 10);
    assert.equal(cleared, mod);
  });
});
