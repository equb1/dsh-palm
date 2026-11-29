import React from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import type { Approval } from '../../protocol';
import type { QaView } from '../../protocol/qa';
import { store } from '../useStore';
import { Btn } from '../parts';
import { font, radius, riskTone, useTheme, useThemedStyles, type Theme } from '../theme';
import { ChatCard, ChatCardCodeBox, type ChatCardTone } from './ChatCard';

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
  const [submitting, setSubmitting] = React.useState(false);
  const locked = disabled || submitting;
  const options = approval.options ?? [];
  const questionId = approval.questionId ?? '';
  // 只有"确认型"提问才有推荐项：引擎用 intent.approve 指明了哪个选项是批准。
  // 普通提问不标推荐——引擎不排优先级，标了就是编的。
  const recommended = approval.intent?.approve ?? null;

  const submitAnswer = React.useCallback(
    (selected: string[], custom?: string): void => {
      if (locked) return;
      setSubmitting(true);
      void store.answerQuestion(approval.id, questionId, selected, custom).finally(() => {
        setSubmitting(false);
      });
    },
    [approval.id, locked, questionId],
  );

  return (
    <View style={styles.qWrap}>
      {options.map((opt) => (
        <Pressable
          key={opt.label}
          accessibilityRole="button"
          disabled={locked}
          onPress={() => submitAnswer([opt.label])}
          style={({ pressed }) => [
            styles.qOption,
            locked && { opacity: 0.52 },
            pressed && !locked && styles.qOptionPressed,
          ]}
        >
          <View style={styles.qOptionHead}>
            <Text style={styles.qOptionLabel}>{opt.label}</Text>
            {recommended !== null && opt.label === recommended ? (
              <Text style={styles.qRecommend}>推荐</Text>
            ) : null}
          </View>
          {opt.description ? <Text style={styles.qOptionDesc}>{opt.description}</Text> : null}
        </Pressable>
      ))}

      <View style={styles.qInputRow}>
        <TextInput
          style={styles.qInput}
          editable={!locked}
          value={draft}
          onChangeText={setDraft}
          placeholder={disabled ? '切回所属引擎后可继续作答…' : '或者直接说你的需求…'}
          placeholderTextColor={palette.textFaint}
          multiline
          numberOfLines={2}
        />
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
      </View>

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
 * 同壳原地审批/提问卡槽：
 * - 实时弹出的交互卡带轻柔 GPU 淡入上浮（220ms），历史只读卡零动画直接展示；
 * - 点击「批准 / 拒绝」立即锁定并反馈状态，决议完成后在同一张 `<ChatCard>` 外壳内原地转为只读态，
 *   不卸载重挂，彻底消除点击同意瞬间的闪屏与高度硬跳。
 */
export const ApprovalCardSlot = React.memo(function ApprovalCardSlot({
  view,
  disabled = false,
}: {
  view: ApprovalSlotView;
  disabled?: boolean;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [submitting, setSubmitting] = React.useState<'approve' | 'reject' | null>(null);

  const animateOnMount = React.useRef(view.mode === 'interactive').current;
  const entrance = React.useRef(new Animated.Value(animateOnMount ? 0 : 1)).current;

  React.useEffect(() => {
    if (!animateOnMount) return;
    const anim = Animated.timing(entrance, {
      toValue: 1,
      duration: 220,
      easing: Easing.bezier(0.22, 1, 0.36, 1),
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [animateOnMount, entrance]);

  React.useEffect(() => {
    if (view.mode === 'readonly') {
      setSubmitting(null);
    }
  }, [view.mode]);

  const handleDecision = React.useCallback(
    (approvalId: string, decision: 'approve' | 'reject'): void => {
      if (disabled || submitting) return;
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

        <Text style={styles.summary}>{approval.summary}</Text>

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

        {qa.question ? <Text style={styles.roQuestion}>{qa.question}</Text> : null}
        {qa.kind === 'approval' && qa.summary && qa.summary !== qa.question ? (
          <Text style={styles.summary}>{qa.summary}</Text>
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

  if (!animateOnMount) return cardElement;
  const opacity = entrance.interpolate({ inputRange: [0, 1], outputRange: [0, 1] });
  const translateY = entrance.interpolate({ inputRange: [0, 1], outputRange: [8, 0] });
  return (
    <Animated.View style={{ opacity, transform: [{ translateY }] }}>
      {cardElement}
    </Animated.View>
  );
});

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
  summary: { color: c.textDim, fontSize: 12.5, lineHeight: 19 },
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
  qOptionHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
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
});
