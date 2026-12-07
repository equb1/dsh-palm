import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { Turn } from '../../protocol';
import {
  buildSessionOutline,
  searchSessionOutline,
  type SessionOutlineItem,
} from '../../lib/chatJumpCore';
import { hapticTap } from '../../lib/haptics';
import { BottomSheet } from '../components/BottomSheet';
import { radius, space, typography, useTheme, useThemedStyles, type Theme } from '../theme';

export interface SessionJumpSheetProps {
  visible: boolean;
  turns: Turn[];
  onClose: () => void;
  onJumpToTurn: (item: SessionOutlineItem) => void;
}

export function SessionJumpSheet({
  visible,
  turns,
  onClose,
  onJumpToTurn,
}: SessionJumpSheetProps): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [query, setQuery] = React.useState('');
  const [filter, setFilter] = React.useState<'all' | 'user' | 'files'>('all');

  React.useEffect(() => {
    if (!visible) {
      setQuery('');
      setFilter('all');
    }
  }, [visible]);

  const outline = React.useMemo(() => (visible ? buildSessionOutline(turns) : []), [turns, visible]);
  const matches = React.useMemo(
    () => searchSessionOutline(outline, query, filter),
    [outline, query, filter],
  );
  const filesCount = React.useMemo(() => outline.filter((x) => x.hasFiles).length, [outline]);

  return (
    <BottomSheet visible={visible} onClose={onClose} sheetStyle={styles.sheet}>
      <View style={styles.head}>
        <Text style={styles.title}>会话搜索与目录快跳</Text>
        <Pressable accessibilityRole="button" onPress={onClose} style={styles.closeBtn}>
          <Text style={styles.closeText}>完成</Text>
        </Pressable>
      </View>

      <View style={styles.searchArea}>
        <TextInput
          style={styles.input}
          value={query}
          onChangeText={setQuery}
          placeholder="搜索本会话内的结论、关键词或文件名…"
          placeholderTextColor={palette.textFaint}
          autoCapitalize="none"
          autoCorrect={false}
        />
        <View style={styles.filterRow}>
          {([
            { id: 'all' as const, label: `全部 (${outline.length})` },
            { id: 'user' as const, label: '仅我的提问' },
            { id: 'files' as const, label: `含文件 (${filesCount})` },
          ]).map((tab) => {
            const active = filter === tab.id;
            return (
              <Pressable
                key={tab.id}
                accessibilityRole="button"
                onPress={() => {
                  hapticTap();
                  setFilter(tab.id);
                }}
                style={[styles.filterPill, active && styles.filterPillActive]}
              >
                <Text style={[styles.filterText, active && styles.filterTextActive]}>
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <ScrollView
        style={styles.list}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
      >
        {matches.length === 0 ? (
          <Text style={styles.empty}>没有找到匹配的对话片段。</Text>
        ) : (
          matches.map((item) => (
            <Pressable
              key={`${item.turnId}-${item.turnIndex}`}
              accessibilityRole="button"
              onPress={() => {
                hapticTap();
                onClose();
                onJumpToTurn(item);
              }}
              style={({ pressed }) => [styles.row, pressed && { opacity: 0.72 }]}
            >
              <View style={styles.rowHead}>
                <View
                  style={[
                    styles.roleBadge,
                    item.role === 'user' ? styles.roleBadgeUser : styles.roleBadgeAi,
                  ]}
                >
                  <Text
                    style={[
                      styles.roleText,
                      item.role === 'user' ? { color: palette.blue } : { color: palette.textDim },
                    ]}
                  >
                    {item.role === 'user' ? '你' : '助手'} · #{item.turnIndex + 1}
                  </Text>
                </View>
                {item.hasFiles ? (
                  <View style={styles.fileBadge}>
                    <Text style={styles.fileBadgeText}>含 {item.fileCount} 个文件</Text>
                  </View>
                ) : null}
              </View>
              <Text style={styles.rowExcerpt} numberOfLines={2}>
                {item.title}
              </Text>
            </Pressable>
          ))
        )}
      </ScrollView>
    </BottomSheet>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    sheet: {
      backgroundColor: c.bg,
      borderTopLeftRadius: radius.xl,
      borderTopRightRadius: radius.xl,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      maxHeight: '78%',
      paddingBottom: space.md,
    },
    head: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 18,
      paddingTop: 16,
      paddingBottom: 8,
    },
    title: { ...typography.heading, color: c.text },
    closeBtn: { paddingHorizontal: 8, paddingVertical: 4 },
    closeText: { color: c.blue, fontSize: 14, fontWeight: '600' },
    searchArea: { paddingHorizontal: 16, paddingBottom: 8, gap: 8 },
    input: {
      backgroundColor: c.glassStrong,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      paddingHorizontal: 12,
      paddingVertical: 9,
      color: c.text,
      fontSize: 13.5,
    },
    filterRow: { flexDirection: 'row', gap: 8 },
    filterPill: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    filterPillActive: {
      backgroundColor: c.blueSoft,
      borderColor: c.blue,
    },
    filterText: { fontSize: 12, fontWeight: '600', color: c.textDim },
    filterTextActive: { color: c.blue },
    list: { maxHeight: 380 },
    listContent: { paddingHorizontal: 14, paddingBottom: 8, gap: 6 },
    empty: { color: c.textFaint, fontSize: 13, padding: 18, textAlign: 'center' },
    row: {
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: radius.md,
      backgroundColor: c.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      gap: 4,
    },
    rowHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    roleBadge: {
      paddingHorizontal: 6,
      paddingVertical: 1.5,
      borderRadius: radius.xs,
    },
    roleBadgeUser: { backgroundColor: c.blueSoft },
    roleBadgeAi: { backgroundColor: c.glassStrong },
    roleText: { fontSize: 10.5, fontWeight: '600' },
    fileBadge: {
      paddingHorizontal: 6,
      paddingVertical: 1.5,
      borderRadius: radius.xs,
      backgroundColor: c.goldSoft,
    },
    fileBadgeText: { fontSize: 10.5, fontWeight: '600', color: c.gold },
    rowExcerpt: { color: c.text, fontSize: 13, lineHeight: 18 },
  });
