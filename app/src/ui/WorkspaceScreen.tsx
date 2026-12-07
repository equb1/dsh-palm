import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { showAppDialog } from '../lib/uiDialog';

import { store, useStore } from './useStore';
import { Btn, IconButton } from './parts';
import {
  computeWorkspaceStats,
  orderWorkspaces,
  workspaceGroupNames,
  type WorkspaceSortMode,
} from '../lib/workspaceList';
import { radius, space, topInset, useTheme, useThemedStyles, type Theme } from './theme';

const SORT_OPTIONS: Array<{ id: WorkspaceSortMode; label: string }> = [
  { id: 'manual', label: '手动' },
  { id: 'recent', label: '最近' },
  { id: 'name', label: '名称' },
  { id: 'sessions', label: '会话数' },
];

/**
 * 工作区管理页：多工作区创建、切换、置顶、分组、排序、重命名与删除。
 */
export function WorkspaceScreen(): React.ReactElement {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [newPath, setNewPath] = React.useState('');
  const [creating, setCreating] = React.useState(false);
  const [groupFilter, setGroupFilter] = React.useState<string | null>(null);
  const [editingGroupId, setEditingGroupId] = React.useState<string | null>(null);
  const [groupText, setGroupText] = React.useState('');
  const [renamingId, setRenamingId] = React.useState<string | null>(null);
  const [renameText, setRenameText] = React.useState('');

  const canMutate = state.engineKind !== 'light';
  const sessionStats = React.useMemo(
    () => computeWorkspaceStats(state.workspaces, state.sessions),
    [state.workspaces, state.sessions],
  );
  const ordered = React.useMemo(
    () => orderWorkspaces(state.workspaces, state.workspaceMeta, sessionStats),
    [state.workspaces, state.workspaceMeta, sessionStats],
  );
  const groups = React.useMemo(
    () =>
      workspaceGroupNames(
        state.workspaceMeta.groups,
        new Set(state.workspaces.map((ws) => ws.id)),
      ),
    [state.workspaceMeta.groups, state.workspaces],
  );
  const visible = React.useMemo(
    () =>
      groupFilter
        ? ordered.filter((ws) => state.workspaceMeta.groups[ws.id] === groupFilter)
        : ordered,
    [ordered, groupFilter, state.workspaceMeta.groups],
  );

  React.useEffect(() => {
    void store.refreshWorkspaces();
  }, []);

  React.useEffect(() => {
    if (groupFilter && !groups.includes(groupFilter)) {
      setGroupFilter(null);
    }
  }, [groupFilter, groups]);

  const handleCreate = async (): Promise<void> => {
    if (creating) return;
    setCreating(true);
    try {
      const ok = await store.createWorkspace(newPath);
      if (ok) setNewPath('');
    } finally {
      setCreating(false);
    }
  };

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton glyph="‹" label="返回" onPress={() => store.closeWorkspace()} />
        <Text style={styles.title}>工作区</Text>
        <IconButton glyph="↻" label="刷新" onPress={() => void store.refreshWorkspaces()} />
      </View>

      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        {canMutate ? (
          <View style={styles.createCard}>
            <Text style={styles.createLabel}>新建工作区</Text>
            <TextInput
              style={styles.input}
              value={newPath}
              onChangeText={setNewPath}
              placeholder="目录名（如 notes）或绝对路径"
              placeholderTextColor={palette.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="工作区路径"
              onSubmitEditing={() => void handleCreate()}
            />
            <Btn
              label={creating ? '创建中…' : '创建工作区'}
              onPress={() => void handleCreate()}
              disabled={creating || newPath.trim().length === 0}
            />
          </View>
        ) : null}

        {state.workspaces.length > 0 ? (
          <View style={styles.toolbar}>
            <View style={styles.pillRow}>
              <Text style={styles.toolbarLabel}>排序</Text>
              {SORT_OPTIONS.map((opt) => {
                const active = state.workspaceMeta.sortMode === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => store.setWorkspaceSortMode(opt.id)}
                    style={[styles.pill, active && styles.pillActive]}
                  >
                    <Text style={[styles.pillText, active && styles.pillTextActive]}>{opt.label}</Text>
                  </Pressable>
                );
              })}
            </View>
            {groups.length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.pillRow}
              >
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setGroupFilter(null)}
                  style={[styles.pill, groupFilter === null && styles.pillActive]}
                >
                  <Text style={[styles.pillText, groupFilter === null && styles.pillTextActive]}>
                    全部分组
                  </Text>
                </Pressable>
                {groups.map((name) => {
                  const active = groupFilter === name;
                  return (
                    <Pressable
                      key={name}
                      accessibilityRole="button"
                      onPress={() => setGroupFilter(active ? null : name)}
                      style={[styles.pill, active && styles.pillActive]}
                    >
                      <Text style={[styles.pillText, active && styles.pillTextActive]}>{name}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}
          </View>
        ) : null}

        {visible.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyText}>
              {groupFilter ? `分组「${groupFilter}」下暂无工作区` : '宿主还没有报告工作区'}
            </Text>
          </View>
        ) : (
          visible.map((ws, index) => {
            const active =
              state.draftWorkspaceId === ws.id ||
              (state.draftWorkspaceId === null && index === 0);
            const pinned = state.workspaceMeta.pins[ws.id] === true;
            const group = state.workspaceMeta.groups[ws.id];
            const stat = sessionStats[ws.id] ?? { sessionCount: 0, lastUpdatedAt: 0 };
            return (
              <Pressable
                key={ws.id}
                accessibilityRole="button"
                accessibilityLabel={`选择工作区 ${ws.name}`}
                onPress={() => store.setDraftWorkspace(ws.id)}
                style={[styles.card, active && styles.cardActive]}
              >
                <View style={styles.topRow}>
                  <Text style={styles.name} numberOfLines={1}>
                    {pinned ? '★ ' : ''}
                    {ws.name}
                  </Text>
                  <View style={styles.badges}>
                    {pinned ? <Text style={styles.pinBadge}>置顶</Text> : null}
                    {group ? <Text style={styles.groupBadge}>{group}</Text> : null}
                    <Text style={styles.countBadge}>{stat.sessionCount} 会话</Text>
                    {active ? <Text style={styles.badge}>新会话默认</Text> : null}
                  </View>
                </View>

                <Text style={styles.rootPath} numberOfLines={2}>
                  {ws.root}
                </Text>

                {editingGroupId === ws.id ? (
                  <View style={styles.inlineEditor}>
                    <TextInput
                      style={styles.inlineInput}
                      value={groupText}
                      onChangeText={setGroupText}
                      placeholder="输入分组名（留空清除）"
                      placeholderTextColor={palette.textFaint}
                      autoFocus
                      accessibilityLabel="工作区分组名"
                      onSubmitEditing={() => {
                        store.setWorkspaceGroup(ws.id, groupText);
                        setEditingGroupId(null);
                      }}
                    />
                    <Btn
                      label="确定"
                      onPress={() => {
                        store.setWorkspaceGroup(ws.id, groupText);
                        setEditingGroupId(null);
                      }}
                    />
                  </View>
                ) : null}

                {renamingId === ws.id ? (
                  <View style={styles.inlineEditor}>
                    <TextInput
                      style={styles.inlineInput}
                      value={renameText}
                      onChangeText={setRenameText}
                      placeholder="输入新的工作区名称"
                      placeholderTextColor={palette.textFaint}
                      autoFocus
                      accessibilityLabel="工作区新名称"
                      onSubmitEditing={() => {
                        void store.renameWorkspaceEntry(ws.id, renameText).then((ok) => {
                          if (ok) setRenamingId(null);
                        });
                      }}
                    />
                    <Btn
                      label="保存"
                      onPress={() => {
                        void store.renameWorkspaceEntry(ws.id, renameText).then((ok) => {
                          if (ok) setRenamingId(null);
                        });
                      }}
                    />
                  </View>
                ) : null}

                <View style={styles.metaActions}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => store.toggleWorkspacePin(ws.id)}
                    style={({ pressed }) => [styles.miniBtn, pressed && styles.miniBtnPressed]}
                  >
                    <Text style={styles.miniBtnText}>{pinned ? '取消置顶' : '置顶'}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      if (editingGroupId === ws.id) {
                        setEditingGroupId(null);
                      } else {
                        setRenamingId(null);
                        setEditingGroupId(ws.id);
                        setGroupText(group ?? '');
                      }
                    }}
                    style={({ pressed }) => [styles.miniBtn, pressed && styles.miniBtnPressed]}
                  >
                    <Text style={styles.miniBtnText}>{group ? '改分组' : '设分组'}</Text>
                  </Pressable>
                  {ordered.length > 1 ? (
                    <>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="上移工作区"
                        disabled={index === 0}
                        onPress={() => void store.reorderWorkspace(ws.id, 'up')}
                        style={({ pressed }) => [
                          styles.miniBtn,
                          index === 0 && styles.miniBtnDisabled,
                          pressed && styles.miniBtnPressed,
                        ]}
                      >
                        <Text style={styles.miniBtnText}>↑ 上移</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="下移工作区"
                        disabled={index === visible.length - 1}
                        onPress={() => void store.reorderWorkspace(ws.id, 'down')}
                        style={({ pressed }) => [
                          styles.miniBtn,
                          index === visible.length - 1 && styles.miniBtnDisabled,
                          pressed && styles.miniBtnPressed,
                        ]}
                      >
                        <Text style={styles.miniBtnText}>↓ 下移</Text>
                      </Pressable>
                    </>
                  ) : null}
                  {canMutate ? (
                    <>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          if (renamingId === ws.id) {
                            setRenamingId(null);
                          } else {
                            setEditingGroupId(null);
                            setRenamingId(ws.id);
                            setRenameText(ws.name);
                          }
                        }}
                        style={({ pressed }) => [styles.miniBtn, pressed && styles.miniBtnPressed]}
                      >
                        <Text style={styles.miniBtnText}>重命名</Text>
                      </Pressable>
                      {state.workspaces.length > 1 ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            showAppDialog({
                              title: '移除工作区记录？',
                              message: `将从列表移除「${ws.name}」，不会删除磁盘目录与历史会话。`,
                              actions: [
                                {
                                  text: '移除',
                                  style: 'destructive',
                                  onPress: () => void store.deleteWorkspaceEntry(ws.id),
                                },
                                { text: '取消', style: 'cancel' },
                              ],
                            });
                          }}
                          style={({ pressed }) => [styles.miniBtn, pressed && styles.miniBtnPressed]}
                        >
                          <Text style={[styles.miniBtnText, { color: palette.danger }]}>移除</Text>
                        </Pressable>
                      ) : null}
                    </>
                  ) : null}
                </View>

                <View style={styles.actions}>
                  <Btn
                    label="浏览文件"
                    kind="ghost"
                    onPress={() => store.openFiles()}
                    style={{ flex: 1 }}
                  />
                </View>
              </Pressable>
            );
          })
        )}

        <Text style={styles.footnote}>
          默认使用 `/workspace`；启用本地运行环境或连接电脑宿主后，支持多工作区创建、重命名、移除及置顶/分组/排序。
        </Text>
      </ScrollView>
    </View>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: c.bg },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingTop: topInset + space.sm,
      paddingBottom: space.sm,
      paddingHorizontal: space.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    title: { color: c.text, fontSize: 16, fontWeight: '600' },
    scroll: { padding: space.lg, gap: space.md, paddingBottom: space.xl },
    createCard: {
      padding: space.md,
      borderRadius: radius.md,
      backgroundColor: c.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      gap: space.sm,
    },
    createLabel: { color: c.textDim, fontSize: 12, fontWeight: '600' },
    input: {
      backgroundColor: c.glass,
      color: c.text,
      borderRadius: radius.sm,
      paddingHorizontal: space.md,
      paddingVertical: 10,
      fontSize: 14,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    toolbar: { gap: space.sm },
    toolbarLabel: { color: c.textFaint, fontSize: 12, marginRight: 2 },
    pillRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 6,
    },
    pill: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    pillActive: { backgroundColor: c.blueSoft, borderColor: c.blue },
    pillText: { color: c.textDim, fontSize: 12 },
    pillTextActive: { color: c.blue, fontWeight: '600' },
    empty: { paddingVertical: 48, alignItems: 'center' },
    emptyText: { color: c.textFaint, fontSize: 13 },
    card: {
      padding: space.md,
      borderRadius: radius.md,
      backgroundColor: c.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      gap: space.xs,
    },
    cardActive: { borderColor: c.blue },
    topRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: space.sm,
    },
    name: { color: c.text, fontSize: 15, fontWeight: '600', flex: 1 },
    badges: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
    badge: {
      color: c.blue,
      backgroundColor: c.blueSoft,
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: radius.pill,
      fontSize: 11,
      overflow: 'hidden',
    },
    pinBadge: {
      color: c.warn,
      backgroundColor: c.warnSoft,
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: radius.pill,
      fontSize: 11,
      overflow: 'hidden',
    },
    groupBadge: {
      color: c.textDim,
      backgroundColor: c.glassStrong,
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: radius.pill,
      fontSize: 11,
      overflow: 'hidden',
    },
    countBadge: {
      color: c.textFaint,
      fontSize: 11,
    },
    rootPath: { color: c.textDim, fontSize: 12, lineHeight: 17 },
    inlineEditor: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.xs,
      marginTop: space.xs,
    },
    inlineInput: {
      flex: 1,
      backgroundColor: c.glass,
      color: c.text,
      borderRadius: radius.sm,
      paddingHorizontal: space.sm,
      paddingVertical: 8,
      fontSize: 13,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    metaActions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      marginTop: space.xs,
    },
    miniBtn: {
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: radius.xs,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    miniBtnPressed: { backgroundColor: c.glassStrong },
    miniBtnDisabled: { opacity: 0.4 },
    miniBtnText: { color: c.textDim, fontSize: 11.5 },
    actions: { flexDirection: 'row', gap: space.sm, marginTop: space.xs },
    footnote: { color: c.textFaint, fontSize: 12, lineHeight: 18, paddingTop: space.sm },
  });
