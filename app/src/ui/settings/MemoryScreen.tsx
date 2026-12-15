import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import {
  MEMORY_CATEGORY_LABELS,
  type MemoryCandidate,
  type MemoryCategory,
} from '../../lib/memoryCore';
import { store, useStore } from '../useStore';
import { Btn, IconButton, Pill } from '../parts';
import { SmoothKeyboardAvoid } from '../SmoothKeyboardAvoid';
import { font, radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';

const CATEGORIES: MemoryCategory[] = ['preference', 'project', 'style', 'fact'];

export function MemoryScreen({ onClose }: { onClose: () => void }): React.ReactElement {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);

  const [category, setCategory] = React.useState<MemoryCategory>('preference');
  const [draft, setDraft] = React.useState('');
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editText, setEditText] = React.useState('');
  const [rawMode, setRawMode] = React.useState(false);
  const [rawMarkdown, setRawMarkdown] = React.useState('');
  const [candidates, setCandidates] = React.useState<MemoryCandidate[]>([]);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [distilling, setDistilling] = React.useState(false);

  React.useEffect(() => {
    void store.refreshPersonalMemory();
  }, []);

  const flash = (msg: string): void => {
    setNotice(msg);
  };

  const handleAutoDistillRecent = async (): Promise<void> => {
    if (distilling) return;
    setDistilling(true);
    setNotice('正在让 AI 扫描最近会话，提炼长期偏好与背景…');
    try {
      const res = await store.distillRecentSessionsMemory(5);
      if (res.error) {
        flash(res.error);
      } else if (res.scanned === 0) {
        flash('还没有可整理的对话记录，聊完任意会话后 AI 会自动为你收集。');
      } else if (res.added > 0) {
        flash(`已整理最近 ${res.scanned} 个会话，新增 ${res.added} 条长期记忆。`);
      } else {
        flash(`已检查最近 ${res.scanned} 个会话，暂未发现需要新增的长期记忆。`);
      }
    } finally {
      setDistilling(false);
    }
  };

  const handleAdd = async (): Promise<void> => {
    const clean = draft.trim();
    if (!clean) return;
    const ok = await store.addMemoryEntry(category, clean);
    if (ok) {
      setDraft('');
      flash('已写入 MEMORY.md，新会话将自动生效并随备份同步。');
    }
  };

  const handleExtractFromCurrent = (): void => {
    const found = store.extractMemoryCandidatesFromCurrent();
    setCandidates(found);
    if (found.length === 0) {
      flash('当前对话里没有识别到新的显式偏好或背景（你也可以直接在上方手动添加）。');
    } else {
      flash(`从当前对话提炼出 ${found.length} 条候选记忆，点击即可确认保存。`);
    }
  };

  const handleAcceptCandidate = async (candidate: MemoryCandidate): Promise<void> => {
    await store.addMemoryEntry(candidate.category, candidate.text);
    setCandidates((prev) => prev.filter((item) => item.text !== candidate.text));
    flash('已加入个人长期记忆。');
  };

  const openRawEditor = async (): Promise<void> => {
    const md = await store.readRawMemoryMarkdown();
    setRawMarkdown(md);
    setRawMode(true);
  };

  const saveRawEditor = async (): Promise<void> => {
    await store.saveRawMemoryMarkdown(rawMarkdown);
    setRawMode(false);
    flash('已保存原始 MEMORY.md。');
  };

  const enabledCount = state.memory.entries.filter((e) => e.enabled).length;
  const autoCollect = state.memory.autoCollect !== false;

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton icon="back" label="返回" onPress={onClose} />
        <Text style={styles.title}>个人长期记忆</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={rawMode ? '切回卡片视图' : '编辑原始 Markdown'}
          onPress={() => (rawMode ? setRawMode(false) : void openRawEditor())}
          style={({ pressed }) => [styles.headerAction, pressed && { opacity: 0.7 }]}
        >
          <Text style={styles.headerActionText}>{rawMode ? '卡片视图' : '源码'}</Text>
        </Pressable>
      </View>

      <SmoothKeyboardAvoid style={styles.body}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          {notice ? (
            <View style={styles.noticeBox}>
              <Text style={styles.noticeText}>{notice}</Text>
            </View>
          ) : null}

          <View style={styles.card}>
            <View style={styles.rowTop}>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitle}>自动注入长期记忆</Text>
                <Text style={styles.cardSub}>
                  保存于 /workspace/MEMORY.md · 启用 {enabledCount} / {state.memory.entries.length} 条
                </Text>
              </View>
              <Pressable
                accessibilityRole="switch"
                accessibilityState={{ checked: state.memory.enabled }}
                onPress={() => void store.setMemoryEnabled(!state.memory.enabled)}
                style={[
                  styles.switchPill,
                  state.memory.enabled && { backgroundColor: palette.blueSoft, borderColor: palette.blue },
                ]}
              >
                <Text
                  style={[
                    styles.switchPillText,
                    state.memory.enabled && { color: palette.blue },
                  ]}
                >
                  {state.memory.enabled ? '已开启' : '已暂停'}
                </Text>
              </Pressable>
            </View>

            <View style={styles.divider} />

            <View style={styles.rowTop}>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitle}>每个会话自动收集</Text>
                <Text style={styles.cardSub}>
                  每次对话完成后，AI 在后台自动总结你的偏好、项目背景与输出习惯
                </Text>
              </View>
              <Pressable
                accessibilityRole="switch"
                accessibilityState={{ checked: autoCollect }}
                onPress={() => void store.setMemoryAutoCollect(!autoCollect)}
                style={[
                  styles.switchPill,
                  autoCollect && { backgroundColor: palette.blueSoft, borderColor: palette.blue },
                ]}
              >
                <Text
                  style={[
                    styles.switchPillText,
                    autoCollect && { color: palette.blue },
                  ]}
                >
                  {autoCollect ? '已开启' : '已暂停'}
                </Text>
              </Pressable>
            </View>

            <Text style={styles.hint}>
              所有长期记忆会自动注入每轮对话（气泡界面保持清爽不刷屏），并随备份一起打包带走，随时可改可删。
            </Text>

            <Btn
              label={distilling ? '正在整理最近会话…' : '立即从最近会话整理记忆'}
              kind="ghost"
              disabled={distilling}
              onPress={() => void handleAutoDistillRecent()}
            />
          </View>

          {rawMode ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>编辑原始 MEMORY.md</Text>
              <TextInput
                style={styles.rawInput}
                value={rawMarkdown}
                onChangeText={setRawMarkdown}
                multiline
                textAlignVertical="top"
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="# 个人长期记忆（Crabstack）"
                placeholderTextColor={palette.textFaint}
              />
              <View style={styles.btnRow}>
                <Btn label="取消" kind="ghost" onPress={() => setRawMode(false)} style={{ flex: 1 }} />
                <Btn label="保存 MEMORY.md" kind="primary" onPress={() => void saveRawEditor()} style={{ flex: 1 }} />
              </View>
            </View>
          ) : (
            <>
              <View style={styles.card}>
                <Text style={styles.cardTitle}>新增一条记忆</Text>
                <View style={styles.catRow}>
                  {CATEGORIES.map((cat) => {
                    const active = category === cat;
                    return (
                      <Pressable
                        key={cat}
                        accessibilityRole="button"
                        onPress={() => setCategory(cat)}
                        style={[
                          styles.catChip,
                          active && { backgroundColor: palette.blueSoft, borderColor: palette.blue },
                        ]}
                      >
                        <Text style={[styles.catText, active && { color: palette.blue }]}>
                          {MEMORY_CATEGORY_LABELS[cat]}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <TextInput
                  style={styles.input}
                  value={draft}
                  onChangeText={setDraft}
                  placeholder="例如：周报一律按「结论-进展-风险」输出，不要客套话"
                  placeholderTextColor={palette.textFaint}
                  multiline
                />
                <View style={styles.btnRow}>
                  <Btn
                    label="添加到记忆"
                    kind="primary"
                    disabled={!draft.trim()}
                    onPress={() => void handleAdd()}
                    style={{ flex: 1 }}
                  />
                  {state.detail && state.detail.turns.length > 0 ? (
                    <Btn
                      label="从当前对话提炼"
                      kind="ghost"
                      onPress={handleExtractFromCurrent}
                      style={{ flex: 1 }}
                    />
                  ) : null}
                </View>

                {candidates.length > 0 ? (
                  <View style={styles.candidateWrap}>
                    <Text style={styles.subHead}>待确认候选记忆（点击保存）</Text>
                    {candidates.map((item) => (
                      <Pressable
                        key={`${item.category}:${item.text}`}
                        accessibilityRole="button"
                        onPress={() => void handleAcceptCandidate(item)}
                        style={({ pressed }) => [styles.candidateRow, pressed && { opacity: 0.7 }]}
                      >
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text style={styles.candidateCat}>{MEMORY_CATEGORY_LABELS[item.category]}</Text>
                          <Text style={styles.candidateText}>{item.text}</Text>
                        </View>
                        <Text style={styles.candidateAdd}>+ 保存</Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </View>

              <View style={styles.card}>
                <View style={styles.rowTop}>
                  <Text style={styles.cardTitle}>已保存记忆</Text>
                  <Pill>
                    <Text style={styles.pillText}>{state.memory.entries.length} 条</Text>
                  </Pill>
                </View>
                {state.memory.entries.length === 0 ? (
                  <Text style={styles.hint}>
                    还没有保存个人记忆。聊完任意会话后 AI 会自动整理长期偏好，也可以点击上方「立即从最近会话整理记忆」或手动添加。
                  </Text>
                ) : (
                  state.memory.entries.map((item) => {
                    const isEditing = editingId === item.id;
                    return (
                      <View key={item.id} style={styles.entryRow}>
                        {isEditing ? (
                          <View style={{ flex: 1, gap: 8 }}>
                            <TextInput
                              style={styles.input}
                              value={editText}
                              onChangeText={setEditText}
                              multiline
                            />
                            <View style={styles.btnRow}>
                              <Btn
                                label="取消"
                                kind="ghost"
                                onPress={() => setEditingId(null)}
                                style={{ flex: 1 }}
                              />
                              <Btn
                                label="保存"
                                kind="primary"
                                onPress={() => {
                                  void store
                                    .updateMemoryEntry(item.id, item.category, editText)
                                    .then(() => setEditingId(null));
                                }}
                                style={{ flex: 1 }}
                              />
                            </View>
                          </View>
                        ) : (
                          <>
                            <Pressable
                              accessibilityRole="checkbox"
                              accessibilityState={{ checked: item.enabled }}
                              onPress={() => void store.toggleMemoryEntry(item.id)}
                              style={[
                                styles.checkBox,
                                item.enabled && { backgroundColor: palette.blue, borderColor: palette.blue },
                              ]}
                            >
                              {item.enabled ? <Text style={styles.checkMark}>✓</Text> : null}
                            </Pressable>
                            <View style={{ flex: 1, gap: 3 }}>
                              <Text style={styles.entryCat}>
                                {MEMORY_CATEGORY_LABELS[item.category]}
                              </Text>
                              <Text
                                style={[
                                  styles.entryText,
                                  !item.enabled && { color: palette.textFaint, textDecorationLine: 'line-through' },
                                ]}
                              >
                                {item.text}
                              </Text>
                            </View>
                            <View style={styles.entryActions}>
                              <Pressable
                                accessibilityRole="button"
                                onPress={() => {
                                  setEditingId(item.id);
                                  setEditText(item.text);
                                }}
                                style={styles.miniAction}
                              >
                                <Text style={styles.miniActionText}>改</Text>
                              </Pressable>
                              <Pressable
                                accessibilityRole="button"
                                onPress={() => void store.deleteMemoryEntry(item.id)}
                                style={styles.miniAction}
                              >
                                <Text style={[styles.miniActionText, { color: palette.danger }]}>删</Text>
                              </Pressable>
                            </View>
                          </>
                        )}
                      </View>
                    );
                  })
                )}
              </View>
            </>
          )}
        </ScrollView>
      </SmoothKeyboardAvoid>
    </View>
  );
}

const createStyles = (t: Theme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: t.palette.bg },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: space.md,
      paddingTop: topInset + space.sm,
      paddingBottom: space.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.palette.border,
    },
    title: { fontSize: 17, fontWeight: '700', color: t.palette.text },
    headerAction: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: t.palette.glass,
    },
    headerActionText: { fontSize: 12, fontWeight: '600', color: t.palette.blue },
    body: { flex: 1 },
    scroll: { padding: space.md, gap: space.md, paddingBottom: space.xxl },
    noticeBox: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      padding: space.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
    },
    noticeText: { fontSize: 12.5, color: t.palette.text, lineHeight: 18 },
    card: {
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.lg,
      padding: space.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      gap: space.sm,
    },
    rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
    divider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: t.palette.border,
      marginVertical: 2,
    },
    cardTitle: { fontSize: 15, fontWeight: '600', color: t.palette.text },
    cardSub: { fontSize: 12, color: t.palette.textFaint, marginTop: 2 },
    hint: { fontSize: 12.5, color: t.palette.textDim, lineHeight: 18 },
    pillText: { fontSize: 11.5, fontWeight: '600', color: t.palette.textDim },
    switchPill: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.borderStrong,
      backgroundColor: t.palette.glass,
    },
    switchPillText: { fontSize: 12, fontWeight: '600', color: t.palette.textDim },
    catRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    catChip: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.border,
      backgroundColor: t.palette.glass,
    },
    catText: { fontSize: 11.5, fontWeight: '600', color: t.palette.textDim },
    input: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.borderStrong,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: t.palette.text,
      fontSize: 13.5,
      minHeight: 46,
    },
    rawInput: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.palette.borderStrong,
      padding: 12,
      color: t.palette.text,
      fontSize: 12.5,
      fontFamily: font.mono,
      minHeight: 260,
      lineHeight: 19,
    },
    btnRow: { flexDirection: 'row', gap: space.sm },
    candidateWrap: { gap: 6, marginTop: 4 },
    subHead: { fontSize: 12, fontWeight: '600', color: t.palette.textDim },
    candidateRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      padding: 10,
      borderRadius: radius.md,
      backgroundColor: t.palette.blueSoft,
    },
    candidateCat: { fontSize: 10.5, fontWeight: '600', color: t.palette.blue },
    candidateText: { fontSize: 13, color: t.palette.text, lineHeight: 18 },
    candidateAdd: { fontSize: 12, fontWeight: '700', color: t.palette.blue },
    entryRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 10,
      paddingVertical: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.palette.border,
    },
    checkBox: {
      width: 20,
      height: 20,
      borderRadius: 6,
      borderWidth: 1.5,
      borderColor: t.palette.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 2,
    },
    checkMark: { color: '#fff', fontSize: 12, fontWeight: '700' },
    entryCat: { fontSize: 11, color: t.palette.textFaint, fontWeight: '500' },
    entryText: { fontSize: 13.5, color: t.palette.text, lineHeight: 19 },
    entryActions: { flexDirection: 'row', gap: 6 },
    miniAction: {
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: radius.sm,
      backgroundColor: t.palette.glass,
    },
    miniActionText: { fontSize: 11.5, fontWeight: '600', color: t.palette.textDim },
  });
