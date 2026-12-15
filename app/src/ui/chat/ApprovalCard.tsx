import React from 'react';
import {
  Animated,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
} from 'react-native';

import type { Approval } from '../../protocol';
import type { QaView } from '../../protocol/qa';
import { hapticConfirm, hapticTap, hapticWarn } from '../../lib/haptics';
import { store } from '../useStore';
import { BrandIcon } from '../components/BrandIcon';
import { Btn } from '../parts';
import { font, radius, riskTone, useTheme, useThemedStyles, type Theme } from '../theme';
import { ChatCard, ChatCardCodeBox, type ChatCardTone } from './ChatCard';
import { CardEntrance, CHAT_EASING } from './chatMotion';
import { CHAT_MOTION_DURATION, computeMorphDurationMs } from './chatMotionLogic';
import { isExclusiveQuestionOption, toggleMultiSelectOption } from './questionSelectLogic';

/**
 * 把审批卡摘要与冗长参数分离：
 * - 新版 MCP 审批直接通过 `detail` 携带参数；
 * - 旧历史快照若把 `· 参数：{...}` 塞在 `summary` 里，也在这里自动拆成简洁摘要 + 可展开参数详情。
 */
function splitApprovalSummaryAndDetail(
  rawSummary: string,
  explicitDetail?: string,
): { summary: string; detail?: string } {
  const trimmed = (rawSummary ?? '').trim();
  const explicit = explicitDetail?.trim();
  if (explicit) {
    return { summary: trimmed, detail: explicit };
  }
  const paramIdx = trimmed.indexOf('· 参数：');
  if (paramIdx > 0) {
    const head = trimmed.slice(0, paramIdx).trim();
    const rawParam = trimmed.slice(paramIdx + '· 参数：'.length).trim();
    return { summary: head, detail: rawParam || undefined };
  }
  return { summary: trimmed };
}

function ApprovalSummarySection({
  summary,
  detail,
  isQuestion,
}: {
  summary: string;
  detail?: string;
  isQuestion?: boolean;
}): React.ReactElement | null {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [detailOpen, setDetailOpen] = React.useState(false);

  const parsed = React.useMemo(
    () => (isQuestion ? { summary: summary.trim(), detail: undefined } : splitApprovalSummaryAndDetail(summary, detail)),
    [summary, detail, isQuestion],
  );

  if (!parsed.summary && !parsed.detail) return null;

  const summaryLong = !isQuestion && parsed.summary.length > 110;
  const hasExpandable = Boolean(parsed.detail) || summaryLong;

  return (
    <View style={styles.summaryWrap}>
      {parsed.summary ? (
        <Text
          style={styles.summary}
          numberOfLines={!isQuestion && !detailOpen ? 2 : undefined}
          ellipsizeMode="tail"
        >
          {parsed.summary}
        </Text>
      ) : null}

      {hasExpandable ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={detailOpen ? '收起参数详情' : '查看参数详情'}
          hitSlop={6}
          onPress={() => {
            hapticTap();
            setDetailOpen((v) => !v);
          }}
          style={({ pressed }) => [styles.detailToggle, pressed && { opacity: 0.7 }]}
        >
          <Text style={styles.detailToggleText}>
            {detailOpen ? '收起参数' : parsed.detail ? '查看参数详情' : '展开说明'}
          </Text>
          <View style={detailOpen ? { transform: [{ rotate: '180deg' }] } : undefined}>
            <BrandIcon
              name="chevronDown"
              size={12}
              color={palette.blue}
              strokeWidth={2.2}
            />
          </View>
        </Pressable>
      ) : null}

      {detailOpen && parsed.detail ? (
        <ScrollView
          style={styles.detailBox}
          contentContainerStyle={styles.detailBoxContent}
          nestedScrollEnabled
          showsVerticalScrollIndicator
        >
          <Text style={styles.detailCode} selectable>
            {parsed.detail}
          </Text>
        </ScrollView>
      ) : null}
    </View>
  );
}

/**
 * 提问卡片：官方卡片的样子——推荐选项竖排（带说明）、可以自己输入、也可以跳过。
 * dsh 的答案 schema 本来就有 custom 字段，之前只用了 selected。
 */
function QuestionActions({
  approval,
  disabled = false,
}: {
  approval: Approval;
  disabled?: boolean;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [draft, setDraft] = React.useState('');
  const [selectedLabels, setSelectedLabels] = React.useState<string[]>([]);
  const [submitting, setSubmitting] = React.useState(false);
  const locked = disabled || submitting;
  const options = approval.options ?? [];
  const questionId = approval.questionId ?? '';
  const isMultiSelect =
    approval.multiSelect === true ||
    /可以多选|支持多选|可多选|multi[- ]?select/i.test(approval.summary ?? '');
  // 只有"确认型"提问才有推荐项：引擎用 intent.approve 指明了哪个选项是批准。
  // 普通提问不标推荐——引擎不排优先级，标了就是编的。
  const recommended = approval.intent?.approve ?? null;

  React.useEffect(() => {
    setSelectedLabels([]);
    setDraft('');
  }, [approval.id]);

  const submitAnswer = React.useCallback(
    (selected: string[], custom?: string): void => {
      if (locked) return;
      hapticConfirm();
      setSubmitting(true);
      void store.answerQuestion(approval.id, questionId, selected, custom).finally(() => {
        setSubmitting(false);
      });
    },
    [approval.id, locked, questionId],
  );

  const toggleMultiOption = React.useCallback(
    (label: string): void => {
      if (locked) return;
      hapticTap();
      setSelectedLabels((prev) => toggleMultiSelectOption(prev, label, options));
    },
    [locked, options],
  );

  const canSubmitMulti = selectedLabels.length > 0 || draft.trim().length > 0;

  return (
    <View style={styles.qWrap}>
      {options.map((opt) => {
        const checked = isMultiSelect && selectedLabels.includes(opt.label);
        const exclusive = isMultiSelect && isExclusiveQuestionOption(opt);
        return (
          <Pressable
            key={opt.label}
            accessibilityRole={isMultiSelect ? (exclusive ? 'radio' : 'checkbox') : 'button'}
            accessibilityState={isMultiSelect ? { checked } : undefined}
            disabled={locked}
            onPress={() =>
              isMultiSelect ? toggleMultiOption(opt.label) : submitAnswer([opt.label])
            }
            style={({ pressed }) => [
              styles.qOption,
              checked && styles.qOptionSelected,
              locked && { opacity: 0.52 },
              pressed && !locked && styles.qOptionPressed,
            ]}
          >
            <View style={styles.qOptionHead}>
              {isMultiSelect ? (
                <View
                  style={[
                    styles.qCheckBox,
                    exclusive && styles.qRadioBox,
                    checked && styles.qCheckBoxChecked,
                  ]}
                >
                  {checked ? (
                    exclusive ? (
                      <View style={styles.qRadioDot} />
                    ) : (
                      <BrandIcon name="check" size={12} color={palette.onAccent} strokeWidth={2.6} />
                    )
                  ) : null}
                </View>
              ) : null}
              <Text style={[styles.qOptionLabel, { flex: 1 }]}>{opt.label}</Text>
              {exclusive ? <Text style={styles.qExclusiveTag}>单选</Text> : null}
              {recommended !== null && opt.label === recommended ? (
                <Text style={styles.qRecommend}>推荐</Text>
              ) : null}
            </View>
            {opt.description ? (
              <Text style={[styles.qOptionDesc, isMultiSelect && { paddingLeft: 26 }]}>
                {opt.description}
              </Text>
            ) : null}
          </Pressable>
        );
      })}

      <View style={styles.qInputRow}>
        <TextInput
          style={styles.qInput}
          editable={!locked}
          value={draft}
          onChangeText={setDraft}
          placeholder={
            disabled
              ? '切回所属引擎后可继续作答…'
              : isMultiSelect
                ? '可选补充说明…'
                : '或者直接说你的需求…'
          }
          placeholderTextColor={palette.textFaint}
          multiline
          numberOfLines={2}
        />
        {!isMultiSelect ? (
          <Pressable
            accessibilityRole="button"
            disabled={locked}
            onPress={() => {
              const text = draft.trim();
              if (!text || locked) return;
              setDraft('');
              submitAnswer([], text);
            }}
            style={({ pressed }) => [
              styles.qSend,
              locked && { opacity: 0.5 },
              pressed && !locked && { opacity: 0.7 },
            ]}
          >
            <Text style={styles.qSendText}>发送</Text>
          </Pressable>
        ) : null}
      </View>

      {isMultiSelect ? (
        <Btn
          label={
            submitting
              ? '正在提交…'
              : selectedLabels.length > 0
                ? `确认提交（已选 ${selectedLabels.length} 项）`
                : '请勾选至少一项或输入补充'
          }
          kind="primary"
          disabled={locked || !canSubmitMulti}
          onPress={() => {
            if (!canSubmitMulti || locked) return;
            const custom = draft.trim() || undefined;
            submitAnswer(selectedLabels, custom);
          }}
        />
      ) : null}

      <Pressable
        accessibilityRole="button"
        disabled={locked}
        onPress={() => submitAnswer([])}
        style={[styles.qSkip, locked && { opacity: 0.45 }]}
      >
        <Text style={styles.qSkipText}>
          {disabled ? '当前只读展示（需对应引擎）' : submitting ? '正在提交…' : '跳过这个问题'}
        </Text>
      </Pressable>
    </View>
  );
}

/** 卡片描边只提示风险；低风险/提问保持中性，避免聊天流里出现大色块 */
function cardTone(approval: Approval): ChatCardTone {
  if (approval.kind === 'question') return 'neutral';
  if (approval.risk === 'high') return 'danger';
  if (approval.risk === 'medium') return 'warn';
  return 'neutral';
}

function badgeTone(approval: Approval): ChatCardTone {
  if (approval.kind === 'question') return 'neutral';
  if (approval.risk === 'high') return 'danger';
  if (approval.risk === 'medium') return 'warn';
  return 'success';
}

function readonlyTone(qa: QaView): ChatCardTone {
  if (qa.status === 'answered' || qa.status === 'approved') return 'success';
  if (qa.status === 'rejected') return 'danger';
  return 'neutral';
}

export function ApprovalCard({
  approval,
  disabled = false,
}: {
  approval: Approval;
  disabled?: boolean;
}): React.ReactElement {
  return <ApprovalCardSlot view={{ mode: 'interactive', approval }} disabled={disabled} />;
}

export type ApprovalSlotView =
  | { mode: 'interactive'; approval: Approval }
  | { mode: 'readonly'; qa: QaView };

/**
 * 同壳原地审批/提问卡槽（对标 Codex / Antigravity 原地坍缩确认体验）：
 * - 实时弹出的交互卡统一走 CardEntrance（220ms 轻柔上浮 + 微缩放 0.985 -> 1），历史只读卡零动画直出；
 * - 点击「批准 / 拒绝 / 问答选项」转为只读态时：
 *   1. 立刻锁定变形前高度并通知列表抑制硬跳；
 *   2. 外框高度以 180–260ms fluid 曲线丝滑收拢至只读态高度（彻底消除 1 帧高度骤降闪屏）；
 *   3. 只读结论摘要与状态角标以 180ms GPU 淡入并微缩定格（0.97 -> 1）。
 */
export const ApprovalCardSlot = React.memo(function ApprovalCardSlot({
  view,
  disabled = false,
  animateEntrance = false,
  onMorphStart,
}: {
  view: ApprovalSlotView;
  disabled?: boolean;
  animateEntrance?: boolean;
  onMorphStart?: () => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [submitting, setSubmitting] = React.useState<'approve' | 'reject' | null>(null);
  const [morphing, setMorphing] = React.useState(false);

  const animateOnMount = React.useRef(Boolean(animateEntrance && view.mode === 'interactive')).current;
  const prevModeRef = React.useRef(view.mode);
  const measuredHeightRef = React.useRef(0);
  const currentHeightRef = React.useRef(0);
  const waitingTargetMeasureRef = React.useRef(false);
  const heightAnim = React.useRef(new Animated.Value(0)).current;
  const settleAnim = React.useRef(new Animated.Value(1)).current;
  const activeHeightAnimRef = React.useRef<Animated.CompositeAnimation | null>(null);
  const activeSettleAnimRef = React.useRef<Animated.CompositeAnimation | null>(null);
  const onMorphStartRef = React.useRef(onMorphStart);
  onMorphStartRef.current = onMorphStart;

  React.useEffect(() => {
    const id = heightAnim.addListener(({ value }) => {
      currentHeightRef.current = value;
    });
    return () => {
      heightAnim.removeListener(id);
      activeHeightAnimRef.current?.stop();
      activeSettleAnimRef.current?.stop();
    };
  }, [heightAnim]);

  const startMorphTo = React.useCallback(
    (targetHeight: number): void => {
      activeHeightAnimRef.current?.stop();
      activeSettleAnimRef.current?.stop();
      const fromHeight = currentHeightRef.current || measuredHeightRef.current;
      const toHeight = Math.max(1, targetHeight);
      const duration = computeMorphDurationMs(fromHeight, toHeight);

      const hAnim = Animated.timing(heightAnim, {
        toValue: toHeight,
        duration,
        easing: CHAT_EASING.enter,
        useNativeDriver: false,
      });
      const sAnim = Animated.timing(settleAnim, {
        toValue: 1,
        duration: CHAT_MOTION_DURATION.ticker,
        easing: CHAT_EASING.enter,
        useNativeDriver: true,
      });
      activeHeightAnimRef.current = hAnim;
      activeSettleAnimRef.current = sAnim;

      sAnim.start(({ finished }) => {
        if (activeSettleAnimRef.current === sAnim) activeSettleAnimRef.current = null;
        if (finished) settleAnim.setValue(1);
      });
      hAnim.start(({ finished }) => {
        if (activeHeightAnimRef.current === hAnim) activeHeightAnimRef.current = null;
        if (finished) {
          currentHeightRef.current = toHeight;
          measuredHeightRef.current = toHeight;
          setMorphing(false);
        }
      });
    },
    [heightAnim, settleAnim],
  );

  // 同步检测 interactive -> readonly：在本次提交立即锁住旧高度，避免 1 帧硬塌陷
  if (prevModeRef.current !== view.mode) {
    const wasInteractive = prevModeRef.current === 'interactive';
    prevModeRef.current = view.mode;
    if (wasInteractive && view.mode === 'readonly' && measuredHeightRef.current > 0) {
      heightAnim.setValue(measuredHeightRef.current);
      currentHeightRef.current = measuredHeightRef.current;
      settleAnim.setValue(0);
      waitingTargetMeasureRef.current = true;
    }
  }

  React.useEffect(() => {
    if (view.mode === 'readonly') {
      setSubmitting(null);
      if (waitingTargetMeasureRef.current) {
        onMorphStartRef.current?.();
        setMorphing(true);
      }
    }
  }, [view.mode]);

  const handleCardLayout = React.useCallback(
    (e: LayoutChangeEvent): void => {
      const h = e.nativeEvent.layout.height;
      if (h <= 0) return;
      if (waitingTargetMeasureRef.current && view.mode === 'readonly') {
        waitingTargetMeasureRef.current = false;
        if (Math.abs(h - currentHeightRef.current) <= 2) {
          measuredHeightRef.current = h;
          currentHeightRef.current = h;
          settleAnim.setValue(1);
          setMorphing(false);
          return;
        }
        startMorphTo(h);
        return;
      }
      if (!morphing) {
        measuredHeightRef.current = h;
        currentHeightRef.current = h;
      }
    },
    [morphing, settleAnim, startMorphTo, view.mode],
  );

  const handleDecision = React.useCallback(
    (approvalId: string, decision: 'approve' | 'reject'): void => {
      if (disabled || submitting) return;
      if (decision === 'approve') hapticConfirm();
      else hapticWarn();
      setSubmitting(decision);
      void store.resolveApproval(approvalId, decision).finally(() => {
        setSubmitting((cur) => (cur === decision ? null : cur));
      });
    },
    [disabled, submitting],
  );

  let cardElement: React.ReactElement;
  if (view.mode === 'interactive') {
    const { approval } = view;
    const isQuestion = approval.kind === 'question';
    const risk = riskTone(approval.risk, palette);
    const locked = disabled || submitting !== null;

    cardElement = (
      <ChatCard
        title={approval.title}
        tone={cardTone(approval)}
        badge={
          isQuestion
            ? { label: disabled ? '只读' : '等你选', tone: badgeTone(approval) }
            : {
                label:
                  submitting === 'approve'
                    ? '批准中…'
                    : submitting === 'reject'
                      ? '拒绝中…'
                      : risk.label,
                tone: badgeTone(approval),
              }
        }
        actions={
          isQuestion ? undefined : (
            <>
              <Btn
                label={submitting === 'reject' ? '拒绝中…' : '拒绝'}
                kind="ghost"
                disabled={locked}
                onPress={() => handleDecision(approval.id, 'reject')}
                style={{ flex: 1 }}
              />
              <Btn
                label={submitting === 'approve' ? '批准中…' : '批准'}
                disabled={locked}
                onPress={() => handleDecision(approval.id, 'approve')}
                style={{ flex: 1.2 }}
              />
            </>
          )
        }
      >
        {approval.command ? <ChatCardCodeBox>{approval.command}</ChatCardCodeBox> : null}

        <ApprovalSummarySection
          summary={approval.summary}
          detail={approval.detail}
          isQuestion={isQuestion}
        />

        {approval.diff ? (
          <ChatCardCodeBox>
            {approval.diff.split('\n').map((line, i) => (
              <Text
                key={i}
                style={[
                  styles.diffLine,
                  line.startsWith('+') && { color: palette.ok },
                  line.startsWith('-') && { color: palette.danger },
                ]}
              >
                {line}
              </Text>
            ))}
          </ChatCardCodeBox>
        ) : null}

        {isQuestion ? <QuestionActions approval={approval} disabled={disabled} /> : null}
      </ChatCard>
    );
  } else {
    const { qa } = view;
    const tone = readonlyTone(qa);
    const hasAnswer = qa.selected.length > 0 || Boolean(qa.custom);
    cardElement = (
      <ChatCard title={qa.title} tone={tone} badge={{ label: qa.statusLabel, tone }}>
        {qa.kind === 'approval' && qa.command ? (
          <ChatCardCodeBox>{qa.command}</ChatCardCodeBox>
        ) : null}

        {qa.question ? (
          qa.kind === 'approval' ? (
            <ApprovalSummarySection summary={qa.summary || qa.question} detail={qa.detail} />
          ) : (
            <Text style={styles.roQuestion}>{qa.question}</Text>
          )
        ) : null}
        {qa.kind === 'approval' && !qa.question && (qa.summary || qa.detail) ? (
          <ApprovalSummarySection summary={qa.summary} detail={qa.detail} />
        ) : null}

        {qa.selected.length > 0 ? (
          <View style={styles.roAnswerBlock}>
            <Text style={styles.roAnswerLabel}>你的选择</Text>
            <View style={styles.roChoiceRow}>
              {qa.selected.map((item) => (
                <View key={item} style={styles.roChoice}>
                  <Text style={styles.roChoiceText}>{item}</Text>
                </View>
              ))}
            </View>
          </View>
        ) : null}

        {qa.custom ? (
          <View style={styles.roAnswerBlock}>
            <Text style={styles.roAnswerLabel}>
              {qa.selected.length > 0 ? '你的补充' : '你的回答'}
            </Text>
            <Text style={styles.roCustom} selectable>
              {qa.custom}
            </Text>
          </View>
        ) : null}

        {!hasAnswer ? (
          <Text style={styles.roEmpty}>
            {qa.kind === 'approval'
              ? qa.status === 'approved'
                ? '已批准本次操作'
                : '已拒绝本次操作'
              : qa.status === 'rejected'
                ? '已拒绝回答'
                : '已跳过，没有作答'}
          </Text>
        ) : null}
      </ChatCard>
    );
  }

  const settleOpacity = settleAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.42, 1],
  });

  const isMorphClipped = morphing || waitingTargetMeasureRef.current;
  const morphedCard = (
    <Animated.View
      style={
        isMorphClipped
          ? { height: heightAnim, overflow: 'hidden' }
          : undefined
      }
    >
      <Animated.View
        onLayout={handleCardLayout}
        style={[
          isMorphClipped && styles.morphInner,
          isMorphClipped && { opacity: settleOpacity },
        ]}
      >
        {cardElement}
      </Animated.View>
    </Animated.View>
  );

  return (
    <CardEntrance animate={animateOnMount}>
      {morphedCard}
    </CardEntrance>
  );
});

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
  summaryWrap: { gap: 6 },
  summary: { color: c.textDim, fontSize: 12.5, lineHeight: 19 },
  detailToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 4,
    paddingVertical: 2,
  },
  detailToggleText: { color: c.blue, fontSize: 12, fontWeight: '600' },
  detailBox: {
    maxHeight: 180,
    backgroundColor: c.bgElevated,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
  },
  detailBoxContent: {
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  detailCode: {
    fontFamily: font.mono,
    fontSize: 11.5,
    lineHeight: 17,
    color: c.textDim,
  },
  diffLine: { fontFamily: font.mono, fontSize: 11.5, color: c.textDim, lineHeight: 17 },

  qWrap: { gap: 8, marginTop: 4 },
  qOption: {
    backgroundColor: c.glass,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.borderStrong,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 3,
  },
  qOptionPressed: { backgroundColor: c.glassStrong },
  qOptionSelected: {
    backgroundColor: c.blueSoft,
    borderColor: c.blue,
  },
  qOptionHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  qCheckBox: {
    width: 18,
    height: 18,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: c.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: c.bgElevated,
  },
  qCheckBoxChecked: {
    backgroundColor: c.blue,
    borderColor: c.blue,
  },
  qRadioBox: {
    borderRadius: 999,
  },
  qRadioDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
    backgroundColor: c.onAccent,
  },
  qExclusiveTag: {
    color: c.textFaint,
    fontSize: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.borderStrong,
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  qOptionLabel: { color: c.text, fontSize: 14, fontWeight: '600' },
  qRecommend: {
    color: c.blue,
    fontSize: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.blue,
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  qOptionDesc: { color: c.textFaint, fontSize: 12, lineHeight: 17 },
  qInputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginTop: 2 },
  qInput: {
    flex: 1,
    backgroundColor: c.glass,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.borderStrong,
    color: c.text,
    fontSize: 13.5,
    paddingHorizontal: 12,
    paddingVertical: 8,
    maxHeight: 96,
  },
  qSend: {
    backgroundColor: c.blue,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  qSendText: { color: c.onAccent, fontSize: 13, fontWeight: '600' },
  qSkip: { alignSelf: 'flex-start', paddingVertical: 4 },
  qSkipText: { color: c.textFaint, fontSize: 12.5 },
  roQuestion: { color: c.text, fontSize: 13.5, lineHeight: 20 },
  roAnswerBlock: { gap: 6, marginTop: 2 },
  roAnswerLabel: { color: c.textFaint, fontSize: 11, fontWeight: '600' },
  roChoiceRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  roChoice: {
    backgroundColor: c.glassStrong,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.borderStrong,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  roChoiceText: { color: c.text, fontSize: 12.5 },
  roCustom: {
    color: c.text,
    fontSize: 13,
    lineHeight: 20,
    backgroundColor: c.bgElevated,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  roEmpty: { color: c.textFaint, fontSize: 12, lineHeight: 18 },
  morphInner: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
});
