/**
 * 计划回合时间线保序分段 & dsh-Go 从容步骤接棒动效单元测试：
 *  - segmentCompletedTurnBlocks: 普通回合保持单段默认折叠；
 *  - segmentCompletedTurnBlocks: 执行到一半/完成/重开的计划回合严格按 PlanCard 锚点分段（规划过程 → PlanCard → 执行过程），
 *    展开思考时绝不会把 PlanCard 顶到执行工具最底部；
 *  - segmentCompletedTurnBlocks: 多轮修订计划回合逐段保序；
 *  - computeStepRelayTiming: 思考 → 工具 → 下一段思考具备从容错峰延迟与柔和时长；
 *  - 守卫：CardEntrance 源码不再包含易抽搐的离流 position:absolute 测高与 JS heightAnim 撑高。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import type { Approval, Block } from '../app/src/protocol';
import {
  CHAT_MOTION_DURATION,
  computeStepRelayTiming,
} from '../app/src/ui/chat/chatMotionLogic';
import {
  computeDisclosureTransition,
  DISCLOSURE_KEEP_ALIVE_MS,
  DISCLOSURE_MIN_REVERSAL_DURATION_MS,
  shouldCommitDisclosureCallback,
} from '../app/src/ui/chat/disclosureMotionLogic';
import { segmentCompletedTurnBlocks } from '../app/src/ui/chat/turnSegments';
import { computeStackPressRetentionOffset } from '../app/src/ui/components/screenStackGeometry';

function makePlanApproval(id: string, approved: boolean, kept = false): Approval {
  return {
    id,
    callId: `call_${id}`,
    sessionId: 's_seg_1',
    runId: 'run_1',
    createdAt: 100,
    kind: 'question',
    title: 'Plan Review',
    summary: '实施计划',
    detail: '# 改造计划\n1. 步骤一\n2. 步骤二',
    risk: 'low',
    actions: [],
    questionId: 'plan-review',
    intent: { kind: 'plan-review', approve: 'Approve', callId: `call_${id}` },
    resolution: approved
      ? { decision: 'approve', selected: ['Approve'], by: 'user', at: 200 }
      : kept
        ? { decision: 'reject', custom: 'plan_kept', by: 'user', at: 200 }
        : { decision: 'reject', selected: ['Keep planning'], custom: '补充回滚', by: 'user', at: 200 },
  };
}

describe('segmentCompletedTurnBlocks 计划回合时间线保序分段', () => {
  it('普通回合（无 plan-review）归并为单一 default 过程段，保持原结构不变', () => {
    const blocks: Block[] = [
      { kind: 'thinking', id: 'th1', text: '先看一下目录结构' },
      { kind: 'tool', id: 'tl1', name: 'read_file', summary: '读 package.json', state: 'done' },
      { kind: 'tool', id: 'tl2', name: 'grep', summary: '搜导出', state: 'done' },
      { kind: 'text', id: 'tx1', text: '分析完成。', done: true },
    ];
    const res = segmentCompletedTurnBlocks(blocks, new Set());
    assert.equal(res.segmented, false);
    assert.equal(res.segments.length, 1);
    assert.equal(res.segments[0]?.kind, 'process');
    if (res.segments[0]?.kind === 'process') {
      assert.equal(res.segments[0].phase, 'default');
      assert.equal(res.segments[0].stepCount, 3);
      // 2 个相邻 tool 合并为一个 tools group
      assert.equal(res.segments[0].entries.length, 2);
      assert.equal(res.segments[0].entries[1]?.kind, 'tools');
    }
  });

  it('执行到一半重开的计划回合：规划过程在 PlanCard 上方，执行过程在 PlanCard 下方，绝不倒置', () => {
    const approvedPlan = makePlanApproval('p1', true);
    const blocks: Block[] = [
      { kind: 'thinking', id: 'th_plan', text: '评估改动影响模块' },
      { kind: 'tool', id: 'tl_read', name: 'read_file', summary: '读 TurnView.tsx', state: 'done' },
      { kind: 'approval', id: 'ap_p1', approvalId: approvedPlan.id, snapshot: approvedPlan },
      { kind: 'thinking', id: 'th_exec', text: '开始按计划修改文件' },
      { kind: 'tool', id: 'tl_edit', name: 'edit_file', summary: '改 chatMotion.tsx', state: 'done' },
      { kind: 'tool', id: 'tl_test', name: 'bash', summary: 'npm run verify', state: 'done' },
    ];
    const res = segmentCompletedTurnBlocks(blocks, new Set());
    assert.equal(res.segmented, true);
    assert.equal(res.segments.length, 3);

    const [seg0, seg1, seg2] = res.segments;
    assert.equal(seg0?.kind, 'process');
    if (seg0?.kind === 'process') {
      assert.equal(seg0.phase, 'planning');
      assert.equal(seg0.label, '规划过程');
      assert.equal(seg0.stepCount, 2);
    }

    assert.equal(seg1?.kind, 'notice');
    if (seg1?.kind === 'notice') {
      assert.equal(seg1.block.kind, 'approval');
      assert.equal(seg1.block.approvalId, approvedPlan.id);
    }

    assert.equal(seg2?.kind, 'process');
    if (seg2?.kind === 'process') {
      assert.equal(seg2.phase, 'execution');
      assert.equal(seg2.label, '执行过程');
      assert.equal(seg2.stepCount, 3);
    }
  });

  it('多轮修订后再批准执行的计划回合：每版计划卡都锚定在各自思考之后，批准后切入执行过程', () => {
    const v1 = makePlanApproval('p1', false, false);
    const v2 = makePlanApproval('p2', true, false);
    const blocks: Block[] = [
      { kind: 'thinking', id: 'th1', text: '初版分析' },
      { kind: 'approval', id: 'ap1', approvalId: v1.id, snapshot: v1 },
      { kind: 'thinking', id: 'th2', text: '补充回滚步骤' },
      { kind: 'approval', id: 'ap2', approvalId: v2.id, snapshot: v2 },
      { kind: 'thinking', id: 'th3', text: '开始落实代码' },
      { kind: 'tool', id: 'tl1', name: 'edit_file', summary: '改文件', state: 'done' },
    ];
    const res = segmentCompletedTurnBlocks(blocks, new Set());
    assert.equal(res.segmented, true);
    assert.deepEqual(
      res.segments.map((s) => (s.kind === 'process' ? `process:${s.phase}` : `notice:${s.block.id}`)),
      ['process:planning', 'notice:ap1', 'process:planning', 'notice:ap2', 'process:execution'],
    );
  });

  it('仅保留未执行的计划回合：只有上方规划过程与 PlanCard，不产生多余执行段', () => {
    const keptPlan = makePlanApproval('p_kept', false, true);
    const blocks: Block[] = [
      { kind: 'thinking', id: 'th1', text: '分析影响范围' },
      { kind: 'approval', id: 'ap1', approvalId: keptPlan.id, snapshot: keptPlan },
    ];
    const res = segmentCompletedTurnBlocks(blocks, new Set());
    assert.equal(res.segmented, true);
    assert.deepEqual(
      res.segments.map((s) => (s.kind === 'process' ? `process:${s.phase}` : 'notice')),
      ['process:planning', 'notice'],
    );
  });
});

describe('dsh-Go 从容步骤接棒节拍 & CardEntrance 防抽搐守卫', () => {
  it('computeStepRelayTiming 对思考↔工具切换给出从容留白延迟与柔和时长', () => {
    const thinkToTool = computeStepRelayTiming('thinking', 'tool');
    assert.ok(thinkToTool.delayMs >= 100, 'thinking → tool 应有呼吸感留白停顿');
    assert.ok(thinkToTool.durationMs >= 260, 'thinking → tool 入场应从容不急促');

    const toolToThink = computeStepRelayTiming('tool', 'thinking');
    assert.ok(toolToThink.delayMs >= 90, 'tool → thinking 应等工具 ✓ 落定再浮现');
    assert.ok(toolToThink.durationMs >= 260);

    const toolToTool = computeStepRelayTiming('tool', 'tool');
    assert.ok(toolToTool.delayMs > 0 && toolToTool.delayMs < thinkToTool.delayMs);

    assert.ok(CHAT_MOTION_DURATION.thinkingDwell >= 220, '思考结束应保留留白缓冲期');
    assert.ok(CHAT_MOTION_DURATION.toolSettle >= 220, '工具完成定格应柔和不闪烁');
  });

  it('CardEntrance 采用纯 GPU 淡入轻浮，不包含易抽搐的离流 heightAnim 测高裁剪', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'app/src/ui/chat/chatMotion.tsx'),
      'utf8',
    );
    const start = src.indexOf('export const CardEntrance =');
    assert.ok(start >= 0);
    const end = src.indexOf('export function AnimatedBannerSlot', start);
    const cardEntranceSrc = src.slice(start, end > start ? end : undefined);
    assert.equal(cardEntranceSrc.includes('heightAnim'), false);
    assert.equal(cardEntranceSrc.includes('measuringHidden'), false);
    assert.equal(cardEntranceSrc.includes('useNativeDriver: true'), true);
  });

  it('思考/正文交错输出时不重放旧正文，且思考/工具展开使用纯 GPU 动画（防 Android Fabric 卡顿）', () => {
    const smoothSrc = readFileSync(
      resolve(process.cwd(), 'app/src/ui/streaming/useSmoothedText.ts'),
      'utf8',
    );
    assert.ok(
      smoothSrc.includes('recordRevealedText(turnId, streamKey, curTarget.slice(0, nextLen))'),
      'useSmoothedText 必须在 RAF 推进与追平时持久化已展示文本长度，防止续思考后旧正文重播',
    );

    const mdSrc = readFileSync(
      resolve(process.cwd(), 'app/src/ui/MarkdownView.tsx'),
      'utf8',
    );
    assert.ok(
      mdSrc.includes('seenSectionCountRef'),
      'MarkdownSectionList 必须记录已渲染段落数，防止新段落或后续思考导致旧段落重播浮入动画',
    );

    const turnSrc = readFileSync(
      resolve(process.cwd(), 'app/src/ui/chat/TurnView.tsx'),
      'utf8',
    );
    assert.ok(
      turnSrc.includes('function useSmoothDisclosure(') &&
        turnSrc.includes('function SmoothDisclosurePanel('),
      'TurnView 应使用单树无克隆 useSmoothDisclosure 同步平滑收放高度与透明度，避免空洞瞬移',
    );
    assert.ok(
      turnSrc.includes('justCompletedFromStreamRef') && turnSrc.includes('skipNextEnter'),
      '流式回合完成切入折叠态必须带 skipNextEnter 防首帧闪黑',
    );
    assert.ok(
      turnSrc.includes('epochRef') &&
        turnSrc.includes('keepAliveTimerRef') &&
        turnSrc.includes('autoCollapseTimerRef') &&
        turnSrc.includes('userToggledProcessRef'),
      'TurnView 必须具备单调 epoch 守卫、热保活定时器及手动点击取消自动收起保护',
    );
    assert.ok(
      turnSrc.includes('DISCLOSURE_PINNED_STYLE') &&
        turnSrc.includes('innerAnimStyle') &&
        turnSrc.includes('outerClipStyle') &&
        turnSrc.includes("position: 'absolute'"),
      '动画与关闭保活期间必须采用固定引用的 Animated 样式与纯 View 绝对定位，避免 Fabric 动画节点反复断连及子节点重排',
    );
    const turnCodeLines = turnSrc
      .split(/\r?\n/)
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join('\n');
    assert.equal(
      turnCodeLines.includes('useCollapsibleMotion') || turnCodeLines.includes('measuringHidden'),
      false,
      'TurnView 不得包含会触发双树重复渲染的 useCollapsibleMotion / measuringHidden',
    );
    assert.ok(
      turnSrc.includes('streamingOrderedBlocks'),
      '流式渲染应保持真实时间线交错（Text1 → Thinking2 → Text2），避免每段正文合并错位重播',
    );
  });

  it('设置页首击必响应守卫：全部设置 ScrollView 带 keyboardShouldPersistTaps="handled" 且 ScreenStack 不误设 accessible', () => {
    const settingsScrollFiles = [
      'app/src/ui/SettingsScreen.tsx',
      'app/src/ui/settings/AccountScreen.tsx',
      'app/src/ui/settings/HostScreen.tsx',
      'app/src/ui/settings/LabScreen.tsx',
      'app/src/ui/settings/ThemeScreen.tsx',
      'app/src/ui/settings/UpdateScreen.tsx',
      'app/src/ui/settings/VaultScreen.tsx',
    ];
    for (const rel of settingsScrollFiles) {
      const src = readFileSync(resolve(process.cwd(), rel), 'utf8');
      assert.ok(
        src.includes('keyboardShouldPersistTaps="handled"'),
        `${rel} 的 ScrollView 必须设置 keyboardShouldPersistTaps="handled"，防止第一次点击被焦点吞掉`,
      );
    }
    const stackSrc = readFileSync(
      resolve(process.cwd(), 'app/src/ui/components/ScreenStack.tsx'),
      'utf8',
    );
    assert.equal(
      stackSrc.includes('accessible={isActive}'),
      false,
      'ScreenStack 外层容器不应设置 accessible={isActive}',
    );
    assert.ok(
      stackSrc.includes('Animated.spring(progress,') && stackSrc.includes('...motion.spring.page'),
      'ScreenStack 必须完整保留原版 motion.spring.page 120Hz 物理弹簧曲线，不得降级为生硬 timing',
    );
    assert.match(
      stackSrc,
      /<Animated\.View[\s\S]{0,80}pointerEvents=\{isActive \? 'auto' : 'none'\}/,
      'ScreenStack 退场页外层 Animated.View 必须具备 pointerEvents 穿透，防止返回后吞掉首击',
    );
    assert.ok(
      stackSrc.includes('zIndex: isActive ? stack.length + 2 : index + 1') &&
        stackSrc.includes('ScreenTransitionOffsetContext') &&
        stackSrc.includes('useStackPressRetentionOffset'),
      'ScreenStack 必须保证激活页 zIndex 置顶，并向下提供过渡期横向 pressRetentionOffset 补偿',
    );

    for (const rel of [
      'app/src/ui/components/IconButton.tsx',
      'app/src/ui/settings/SettingsTile.tsx',
      'app/src/ui/parts.tsx',
      'app/src/ui/HomeScreen.tsx',
    ]) {
      const src = readFileSync(resolve(process.cwd(), rel), 'utf8');
      assert.ok(
        src.includes('useStackPressRetentionOffset') && src.includes('pressRetentionOffset'),
        `${rel} 必须接入 useStackPressRetentionOffset，防止 Fabric 切页期间 dom::measure 屏幕外误判取消首击`,
      );
    }

    assert.equal(computeStackPressRetentionOffset(0), undefined);
    assert.deepEqual(computeStackPressRetentionOffset(0, { top: 10 }), {
      top: 10,
      bottom: 30,
      left: 20,
      right: 20,
    });
    assert.deepEqual(computeStackPressRetentionOffset(448), {
      top: 20,
      bottom: 30,
      left: 468,
      right: 468,
    });
    assert.deepEqual(computeStackPressRetentionOffset(896, { left: 16, right: 16 }), {
      top: 20,
      bottom: 30,
      left: 912,
      right: 912,
    });
  });

  it('可打断折叠动效压力测试：20 次快速连点平滑折返，旧代次回调严格丢弃绝不误关新展开面板', () => {
    assert.ok(DISCLOSURE_KEEP_ALIVE_MS >= 4000, '收起后需保留足够热保活窗口避免连点重建子树');

    const halfClose = computeDisclosureTransition({
      open: false,
      currentProgress: 0.45,
      measuredHeight: 300,
      maxAnimatedHeight: 640,
      expandDurationMs: 205,
      collapseDurationMs: 205,
    });
    assert.equal(halfClose.alreadyAtTarget, false);
    assert.equal(halfClose.startHeight, 135);
    assert.equal(halfClose.targetHeight, 0);
    assert.ok(
      halfClose.durationMs >= DISCLOSURE_MIN_REVERSAL_DURATION_MS && halfClose.durationMs < 130,
      `半途收起应等比缩短时长，实际 ${halfClose.durationMs}ms`,
    );

    let epoch = 0;
    let progress = 0;
    for (let i = 0; i < 20; i += 1) {
      const prevEpoch = epoch;
      epoch += 1;
      const targetOpen = i % 2 === 0;
      const plan = computeDisclosureTransition({
        open: targetOpen,
        currentProgress: progress,
        measuredHeight: 320,
        maxAnimatedHeight: 640,
        expandDurationMs: 200,
        collapseDurationMs: 200,
      });
      assert.equal(plan.targetProgress, targetOpen ? 1 : 0);
      assert.equal(
        shouldCommitDisclosureCallback({ callbackEpoch: prevEpoch, currentEpoch: epoch, finished: true }),
        false,
        '旧代次动画回调必须被丢弃，绝不能把新展开的卡片突然收起',
      );
      assert.equal(
        shouldCommitDisclosureCallback({ callbackEpoch: epoch, currentEpoch: epoch, finished: false }),
        false,
        '被打断(finished=false)的动画回调不得提交终态',
      );
      progress = targetOpen
        ? Math.min(1, progress + (1 - progress) * 0.35)
        : Math.max(0, progress - progress * 0.35);
    }
    assert.equal(
      shouldCommitDisclosureCallback({ callbackEpoch: epoch, currentEpoch: epoch, finished: true }),
      true,
    );
  });

  it('单一统一模式 UI 守卫：核心主界面与设置页全面使用「本地运行环境」，不暴露双模式切换文案', () => {
    const checkedFiles = [
      'app/src/ui/HomeScreen.tsx',
      'app/src/ui/ChatScreen.tsx',
      'app/src/ui/SessionDrawer.tsx',
      'app/src/ui/SettingsScreen.tsx',
      'app/src/ui/EngineScreen.tsx',
      'app/src/ui/chat/CapabilityCard.tsx',
      'app/src/ui/settings/UpdateScreen.tsx',
    ];
    for (const rel of checkedFiles) {
      const src = readFileSync(resolve(process.cwd(), rel), 'utf8');
      const codeLines = src
        .split(/\r?\n/)
        .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
        .join('\n');
      assert.equal(
        /快速模式|完整模式|轻引擎/.test(codeLines),
        false,
        `${rel} 不应包含旧双模式用户文案（快速模式/完整模式/轻引擎）`,
      );
    }

    const settingsSrc = readFileSync(resolve(process.cwd(), 'app/src/ui/SettingsScreen.tsx'), 'utf8');
    const engineSrc = readFileSync(resolve(process.cwd(), 'app/src/ui/EngineScreen.tsx'), 'utf8');
    assert.ok(settingsSrc.includes("title: '高级运行环境（诊断）'"));
    assert.ok(engineSrc.includes('<Text style={styles.title}>高级运行环境（诊断）</Text>'));
  });
});
