import React from 'react';
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import type { WorkspaceEntry } from '../protocol';
import { showAppDialog } from '../lib/uiDialog';
import { openWorkspaceFile, shareWorkspaceFile } from '../lib/fileActions';
import { classifyFileForViewer, openInAppFileViewer } from '../lib/fileViewerCore';
import { isHtmlFilePath } from '../lib/htmlPreview';
import {
  classifyWorkspaceEntry,
  filterAndSortWorkspaceEntries,
  friendlyDirTitle,
  normalizeWorkspaceDirPath,
  parentWorkspacePath,
  type WorkspaceEntryTone,
  type WorkspaceFileSortMode,
} from '../lib/workspaceFilesLogic';
import { store, useStore } from './useStore';
import { Btn, IconButton } from './parts';
import { BrandIcon } from './components/BrandIcon';
import { useStackPressRetentionOffset } from './components/ScreenStack';
import { motion, radius, space, topInset, useTheme, useThemedStyles, type Palette, type Theme } from './theme';

function formatSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatRelMtime(ts: number): string {
  if (!ts || ts <= 0) return '';
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60_000));
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.round(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.round(diffHour / 24);
  if (diffDay === 1) return '昨天';
  if (diffDay < 7) return `${diffDay} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${d.getDate()}`;
}

function joinPath(base: string, name: string): string {
  const norm = normalizeWorkspaceDirPath(base);
  return norm === '/' ? `/${name}` : `${norm}/${name}`;
}

function toneColors(c: Palette, tone: WorkspaceEntryTone): { bg: string; fg: string } {
  switch (tone) {
    case 'blue':
      return { bg: c.blueSoft, fg: c.blue };
    case 'green':
      return { bg: c.okSoft, fg: c.ok };
    case 'violet':
      return { bg: c.violetSoft, fg: c.violet };
    case 'amber':
      return { bg: c.warnSoft, fg: c.warn };
    default:
      return { bg: c.glassStrong, fg: c.textDim };
  }
}

export function FilesScreen(): React.ReactElement {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const pressRetentionOffset = useStackPressRetentionOffset();

  const [path, setPath] = React.useState('/');
  const [entries, setEntries] = React.useState<WorkspaceEntry[]>([]);
  const [initialLoading, setInitialLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [busyLoading, setBusyLoading] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [menuFor, setMenuFor] = React.useState<string | null>(null);
  const [renaming, setRenaming] = React.useState<{ entry: WorkspaceEntry; name: string } | null>(null);
  const [filter, setFilter] = React.useState('');
  const [showSystem, setShowSystem] = React.useState(false);
  const [sortMode, setSortMode] = React.useState<WorkspaceFileSortMode>('recent');

  const pathRef = React.useRef(path);
  pathRef.current = path;
  const cacheRef = React.useRef<Map<string, WorkspaceEntry[]>>(new Map());
  const loadSeqRef = React.useRef(0);
  const scrollRef = React.useRef<React.ElementRef<typeof ScrollView>>(null);

  // 子目录切入/回退方向动画（固定原生节点引用，杜绝闪屏）
  const slideX = React.useRef(new Animated.Value(0)).current;
  const slideOpacity = React.useRef(new Animated.Value(1)).current;
  const slideAnimRef = React.useRef<Animated.CompositeAnimation | null>(null);
  const listAnimStyle = React.useMemo(
    () => ({
      opacity: slideOpacity,
      transform: [{ translateX: slideX }],
    }),
    [slideOpacity, slideX],
  );

  const playDirTransition = React.useCallback(
    (direction: 'forward' | 'back') => {
      slideAnimRef.current?.stop();
      slideX.setValue(direction === 'forward' ? 28 : -28);
      slideOpacity.setValue(0.35);
      const anim = Animated.parallel([
        Animated.timing(slideX, {
          toValue: 0,
          duration: motion.duration.fast,
          easing: motion.easing.fluid,
          useNativeDriver: true,
        }),
        Animated.timing(slideOpacity, {
          toValue: 1,
          duration: motion.duration.micro,
          easing: motion.easing.fluid,
          useNativeDriver: true,
        }),
      ]);
      slideAnimRef.current = anim;
      anim.start(({ finished }) => {
        if (finished && slideAnimRef.current === anim) slideAnimRef.current = null;
      });
    },
    [slideOpacity, slideX],
  );

  React.useEffect(() => () => slideAnimRef.current?.stop(), []);

  const load = React.useCallback(
    async (
      target: string,
      options: { direction?: 'forward' | 'back' | 'none'; isPullRefresh?: boolean } = {},
    ): Promise<void> => {
      const normalized = normalizeWorkspaceDirPath(target);
      const seq = ++loadSeqRef.current;
      const direction = options.direction ?? 'none';

      setMenuFor(null);
      setNotice(null);

      const cached = cacheRef.current.get(normalized);
      if (direction !== 'none') {
        setPath(normalized);
        setFilter('');
        if (cached) {
          setEntries(cached);
          setInitialLoading(false);
        }
        scrollRef.current?.scrollTo({ y: 0, animated: false });
        playDirTransition(direction);
      }

      if (options.isPullRefresh) {
        setRefreshing(true);
      } else {
        setBusyLoading(true);
      }

      try {
        const result = await store.listWorkspace(normalized);
        if (seq !== loadSeqRef.current) return;
        const resolvedPath = normalizeWorkspaceDirPath(result.path);
        cacheRef.current.set(resolvedPath, result.entries);
        setPath(resolvedPath);
        setEntries(result.entries);
      } catch (error) {
        if (seq !== loadSeqRef.current) return;
        if (!cached) setEntries([]);
        setNotice(
          `列文件失败：${error instanceof Error ? error.message : String(error)}。`,
        );
      } finally {
        if (seq === loadSeqRef.current) {
          setInitialLoading(false);
          setRefreshing(false);
          setBusyLoading(false);
        }
      }
    },
    [playDirTransition],
  );

  React.useEffect(() => {
    void load('/', { direction: 'none' });
  }, [load]);

  // 逐级回退：在任意子目录按返回键或顶栏返回箭头，先退回上一层；已在根目录才离开文件页
  const handleBackStep = React.useCallback((): boolean => {
    if (renaming) {
      setRenaming(null);
      return true;
    }
    if (menuFor) {
      setMenuFor(null);
      return true;
    }
    const parent = parentWorkspacePath(pathRef.current);
    if (parent !== null) {
      void load(parent, { direction: 'back' });
      return true;
    }
    store.closeFiles();
    return true;
  }, [load, menuFor, renaming]);

  React.useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', handleBackStep);
    return () => sub.remove();
  }, [handleBackStep]);

  const openFile = (entry: WorkspaceEntry, forceExternal = false): void => {
    const rel = joinPath(path, entry.name).replace(/^\/+/, '');
    const kind = classifyFileForViewer(entry.name).kind;
    if (!forceExternal && (kind === 'html' || isHtmlFilePath(entry.name))) {
      void store.openWorkspaceHtml(rel).then((res) => {
        if (!res.ok) setNotice(res.message ?? '无法在应用内预览该 HTML 文件。');
      });
      return;
    }
    if (!forceExternal && kind !== 'external') {
      openInAppFileViewer({ relPath: rel, title: entry.name });
      return;
    }
    void openWorkspaceFile(rel).then((result) => {
      if (!result.ok) setNotice(result.message ?? '打不开这个文件。');
    });
  };

  const entryPath = (name: string): string => joinPath(path, name);

  const saveRename = async (): Promise<void> => {
    if (!renaming) return;
    const next = renaming.name.trim();
    if (!next || next.includes('/') || next === renaming.entry.name) {
      setRenaming(null);
      return;
    }
    try {
      await store.renameWorkspace(entryPath(renaming.entry.name), joinPath(path, next));
      setRenaming(null);
      await load(path, { direction: 'none' });
    } catch (error) {
      setNotice(`重命名失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const confirmDelete = (entry: WorkspaceEntry): void => {
    setMenuFor(null);
    showAppDialog({
      title: '删除文件',
      message: `删除「${entry.name}」？${entry.kind === 'dir' ? '目录会连同里面的内容一起删除。' : ''}不会进回收站。`,
      actions: [
        {
          text: '删除',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              try {
                await store.deleteWorkspace(entryPath(entry.name));
                const parent = parentWorkspacePath(path);
                if (parent !== null && entries.length <= 1) {
                  await load(parent, { direction: 'back' });
                } else {
                  await load(path, { direction: 'none' });
                }
              } catch (error) {
                setNotice(`删除失败：${error instanceof Error ? error.message : String(error)}`);
              }
            })();
          },
        },
        { text: '取消', style: 'cancel' },
      ],
    });
  };

  const shareFile = (entry: WorkspaceEntry): void => {
    setMenuFor(null);
    void shareWorkspaceFile(entryPath(entry.name).replace(/^\/+/, '')).then((result) => {
      if (!result.ok) setNotice(result.message ?? '分享失败。');
    });
  };

  const segments = path.split('/').filter(Boolean);
  const crumbs: Array<{ label: string; path: string }> = [{ label: '工作区', path: '/' }];
  let accumulated = '';
  for (const segment of segments) {
    accumulated += `/${segment}`;
    crumbs.push({ label: segment, path: accumulated });
  }

  const { visible: visibleEntries, hiddenSystemCount } = React.useMemo(
    () =>
      filterAndSortWorkspaceEntries(entries, {
        query: filter,
        showSystem,
        sortMode,
        currentPath: path,
      }),
    [entries, filter, showSystem, sortMode, path],
  );
  const keyword = filter.trim();
  const inSubDir = path !== '/';

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton
          icon="back"
          label={inSubDir ? '返回上一级目录' : '返回'}
          onPress={handleBackStep}
        />
        <Text style={styles.title} numberOfLines={1}>
          {friendlyDirTitle(path)}
        </Text>
        {busyLoading && !refreshing ? (
          <ActivityIndicator size="small" color={palette.blue} style={styles.headerSpinner} />
        ) : null}
        {inSubDir ? (
          <IconButton icon="close" label="关闭文件管理" onPress={() => store.closeFiles()} size={32} />
        ) : (
          <View style={{ width: 32 }} />
        )}
      </View>

      {/* 常驻内联搜索框：直接可见，替代原先别扭的顶栏搜索/刷新图标 */}
      <View style={styles.topControls}>
        <View style={styles.searchBox}>
          <BrandIcon name="search" size={15} color={palette.textFaint} />
          <TextInput
            style={styles.searchInput}
            value={filter}
            onChangeText={setFilter}
            placeholder={inSubDir ? '在当前目录搜索文件或文件夹…' : '搜索工作区文件或目录…'}
            placeholderTextColor={palette.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="搜索工作区文件"
          />
          {filter.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="清空搜索"
              pressRetentionOffset={pressRetentionOffset}
              onPress={() => setFilter('')}
              hitSlop={8}
            >
              <Text style={styles.searchClear}>×</Text>
            </Pressable>
          ) : null}
        </View>

        <View style={styles.toolBarRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`切换排序：当前${sortMode === 'recent' ? '最近修改' : '按名称'}`}
            pressRetentionOffset={pressRetentionOffset}
            onPress={() => setSortMode((m) => (m === 'recent' ? 'name' : 'recent'))}
            style={({ pressed }) => [styles.toolChip, pressed && styles.rowPressed]}
          >
            <Text style={styles.toolChipText}>
              排序：{sortMode === 'recent' ? '最近优先' : '按名称'}
            </Text>
          </Pressable>

          {hiddenSystemCount > 0 || showSystem ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={showSystem ? '隐藏系统与缓存项' : '显示系统与缓存项'}
              pressRetentionOffset={pressRetentionOffset}
              onPress={() => setShowSystem((v) => !v)}
              style={({ pressed }) => [
                styles.toolChip,
                showSystem && styles.toolChipActive,
                pressed && styles.rowPressed,
              ]}
            >
              <Text style={[styles.toolChipText, showSystem && styles.toolChipTextActive]}>
                {showSystem
                  ? '显示系统项：开'
                  : `已隐藏 ${hiddenSystemCount} 项系统目录`}
              </Text>
            </Pressable>
          ) : null}
        </View>

        {inSubDir ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.crumbs}
          >
            {crumbs.map((crumb, index) => {
              const last = index === crumbs.length - 1;
              return (
                <React.Fragment key={crumb.path}>
                  {index > 0 ? <Text style={styles.crumbSep}>/</Text> : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`跳到目录 ${crumb.label}`}
                    pressRetentionOffset={pressRetentionOffset}
                    disabled={last}
                    onPress={() => void load(crumb.path, { direction: 'back' })}
                  >
                    <Text style={[styles.crumb, last && styles.crumbActive]}>{crumb.label}</Text>
                  </Pressable>
                </React.Fragment>
              );
            })}
          </ScrollView>
        ) : null}
      </View>

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void load(path, { direction: 'none', isPullRefresh: true })}
            tintColor={palette.blue}
            colors={[palette.blue]}
          />
        }
      >
        {notice ? <Text style={styles.notice}>{notice}</Text> : null}

        {renaming ? (
          <View style={styles.renameCard}>
            <Text style={styles.renameLabel}>重命名「{renaming.entry.name}」</Text>
            <TextInput
              style={styles.renameInput}
              value={renaming.name}
              onChangeText={(name) => setRenaming({ ...renaming, name })}
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="新文件名"
            />
            <View style={styles.renameActions}>
              <Btn label="取消" kind="ghost" onPress={() => setRenaming(null)} style={{ flex: 1 }} />
              <Btn label="保存" onPress={() => void saveRename()} style={{ flex: 1 }} />
            </View>
          </View>
        ) : null}

        <Animated.View style={[styles.listWrap, listAnimStyle]}>
          {initialLoading && entries.length === 0 ? (
            <Text style={styles.hint}>正在读取工作区…</Text>
          ) : visibleEntries.length === 0 && !notice ? (
            <Text style={styles.hint}>
              {keyword
                ? '当前目录没有匹配的文件或文件夹。'
                : hiddenSystemCount > 0
                  ? `当前目录暂无用户文件（已自动隐藏 ${hiddenSystemCount} 个系统/缓存项）。`
                  : '这个目录是空的。'}
            </Text>
          ) : (
            <View style={styles.list}>
              {visibleEntries.map((entry, idx) => {
                const isDir = entry.kind === 'dir';
                const menuOpen = menuFor === entry.name;
                const display = classifyWorkspaceEntry(entry, path);
                const colors = toneColors(palette, display.tone);
                const sizeText = isDir ? '' : formatSize(entry.size);
                const timeText = formatRelMtime(entry.mtime);
                const metaParts = [display.subtitle, sizeText, timeText].filter(Boolean);

                return (
                  <React.Fragment key={entry.name}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${isDir ? '目录' : '文件'} ${entry.name}`}
                      pressRetentionOffset={pressRetentionOffset}
                      onPress={() =>
                        isDir
                          ? void load(joinPath(path, entry.name), { direction: 'forward' })
                          : openFile(entry)
                      }
                      onLongPress={() => setMenuFor(menuOpen ? null : entry.name)}
                      style={({ pressed }) => [
                        styles.row,
                        idx > 0 && styles.rowDivider,
                        pressed && styles.rowPressed,
                      ]}
                    >
                      <View style={[styles.icon, { backgroundColor: colors.bg }]}>
                        <BrandIcon name={display.icon} size={17} color={colors.fg} />
                      </View>
                      <View style={styles.rowTexts}>
                        <View style={styles.nameRow}>
                          <Text style={styles.name} numberOfLines={1}>
                            {entry.name}
                          </Text>
                          {display.badge ? (
                            <View style={styles.badge}>
                              <Text style={styles.badgeText}>{display.badge}</Text>
                            </View>
                          ) : null}
                        </View>
                        <Text style={styles.meta} numberOfLines={1}>
                          {metaParts.join(' · ')}
                        </Text>
                      </View>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${entry.name} 操作`}
                        pressRetentionOffset={pressRetentionOffset}
                        hitSlop={10}
                        onPress={() => setMenuFor(menuOpen ? null : entry.name)}
                        style={styles.moreButton}
                      >
                        <BrandIcon name="more" size={16} color={palette.textFaint} />
                      </Pressable>
                      <Text style={styles.chevron}>{isDir ? '›' : display.inAppHtml ? '›' : '↗'}</Text>
                    </Pressable>
                    {menuOpen ? (
                      <View style={styles.actionsMenu}>
                        {display.inAppHtml ? (
                          <Pressable
                            accessibilityRole="button"
                            pressRetentionOffset={pressRetentionOffset}
                            onPress={() => {
                              setMenuFor(null);
                              openFile(entry, true);
                            }}
                          >
                            <Text style={styles.menuItem}>用外部应用打开</Text>
                          </Pressable>
                        ) : null}
                        <Pressable
                          accessibilityRole="button"
                          pressRetentionOffset={pressRetentionOffset}
                          onPress={() => {
                            setRenaming({ entry, name: entry.name });
                            setMenuFor(null);
                          }}
                        >
                          <Text style={styles.menuItem}>重命名</Text>
                        </Pressable>
                        {isDir ? null : (
                          <Pressable
                            accessibilityRole="button"
                            pressRetentionOffset={pressRetentionOffset}
                            onPress={() => shareFile(entry)}
                          >
                            <Text style={styles.menuItem}>分享</Text>
                          </Pressable>
                        )}
                        <Pressable
                          accessibilityRole="button"
                          pressRetentionOffset={pressRetentionOffset}
                          onPress={() => confirmDelete(entry)}
                        >
                          <Text style={[styles.menuItem, { color: palette.danger }]}>删除</Text>
                        </Pressable>
                      </View>
                    ) : null}
                  </React.Fragment>
                );
              })}
            </View>
          )}
        </Animated.View>

        <Text style={styles.footnote}>
          当前工作区：{state.engine.mode === 'full' ? '/root/work' : '/workspace'} · 下拉可刷新；HTML 网页支持应用内直接预览。
        </Text>
      </ScrollView>
    </View>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: c.bg, paddingTop: topInset },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.sm,
      paddingHorizontal: space.lg,
      paddingVertical: space.sm,
    },
    title: { flex: 1, color: c.text, fontSize: 17, fontWeight: '700' },
    headerSpinner: { marginRight: 4 },
    topControls: {
      paddingHorizontal: space.lg,
      paddingBottom: space.sm,
      gap: 8,
    },
    searchBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      height: 40,
      paddingHorizontal: 14,
      borderRadius: radius.pill,
      backgroundColor: c.glassStrong,
    },
    searchInput: { flex: 1, color: c.text, fontSize: 13, paddingVertical: 0 },
    searchClear: { color: c.textFaint, fontSize: 16, paddingHorizontal: 2 },
    toolBarRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 8,
    },
    toolChip: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    toolChipActive: {
      backgroundColor: c.blueSoft,
      borderColor: c.blue,
    },
    toolChipText: {
      color: c.textDim,
      fontSize: 11.5,
      fontWeight: '500',
    },
    toolChipTextActive: {
      color: c.blue,
      fontWeight: '600',
    },
    crumbs: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingTop: 2 },
    crumb: { color: c.blue, fontSize: 12.5, paddingHorizontal: 2 },
    crumbActive: { color: c.textFaint },
    crumbSep: { color: c.textFaint, fontSize: 12.5 },
    scroll: { paddingHorizontal: space.lg, paddingTop: 4, gap: space.md, paddingBottom: space.xxl },
    listWrap: { gap: space.sm },
    notice: { color: c.warn, fontSize: 12, lineHeight: 17 },
    hint: { color: c.textFaint, fontSize: 12.5, lineHeight: 18, paddingVertical: space.md },
    renameCard: {
      backgroundColor: c.glass,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      padding: space.md,
      gap: space.sm,
    },
    renameLabel: { color: c.text, fontSize: 13, fontWeight: '600' },
    renameInput: {
      backgroundColor: c.glassStrong,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      paddingHorizontal: 12,
      paddingVertical: 9,
      color: c.text,
      fontSize: 13,
    },
    renameActions: { flexDirection: 'row', gap: space.sm },
    list: {
      backgroundColor: c.glass,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      paddingHorizontal: 12,
      paddingVertical: 4,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      minHeight: 56,
      paddingVertical: 8,
      borderRadius: radius.md,
    },
    rowDivider: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    rowPressed: { backgroundColor: c.glassStrong },
    icon: {
      width: 34,
      height: 34,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
    },
    rowTexts: { flex: 1, minWidth: 0, gap: 2 },
    nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    name: { color: c.text, fontSize: 14, fontWeight: '500', flexShrink: 1 },
    badge: {
      paddingHorizontal: 5,
      paddingVertical: 1,
      borderRadius: 4,
      backgroundColor: c.blueSoft,
    },
    badgeText: {
      color: c.blue,
      fontSize: 10,
      fontWeight: '700',
    },
    meta: { color: c.textFaint, fontSize: 11.5 },
    moreButton: { paddingHorizontal: 4, paddingVertical: 4 },
    chevron: { color: c.textFaint, fontSize: 15 },
    actionsMenu: {
      marginLeft: 44,
      marginBottom: 6,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: radius.sm,
      backgroundColor: c.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      gap: 2,
    },
    menuItem: { color: c.text, fontSize: 12.5, paddingVertical: 6 },
    footnote: { color: c.textFaint, fontSize: 11, lineHeight: 16, paddingHorizontal: 2 },
  });
