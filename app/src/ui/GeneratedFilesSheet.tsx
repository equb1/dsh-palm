/**
 * 生成文件面板（P0 1.5）。
 *
 * 列出本会话工具生成的文件，可“打开”（系统查看器）或“分享”（原生 ACTION_SEND）。
 * 视觉沿用 `ModelSheet` 的底部弹层。
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { BottomSheet } from './components/BottomSheet';

import { openWorkspaceFile, shareWorkspaceFile } from '../lib/fileActions';
import { classifyFileForViewer, openInAppFileViewer } from '../lib/fileViewerCore';
import { isHtmlFilePath } from '../lib/htmlPreview';
import { store } from './useStore';
import {
  generatedFileLabel,
  type GeneratedFile,
} from '../lib/generatedFiles';
import { Btn } from './parts';
import { radius, space, typography, useThemedStyles, type Theme } from './theme';

export interface GeneratedFilesSheetProps {
  visible: boolean;
  /** 当上方打开应用内 HTML/图片/代码查看器时临时让位，返回后自动恢复本面板 */
  suspended?: boolean;
  files: GeneratedFile[];
  onClose: () => void;
  /** 当前引擎物理工作区根：完整 /root/work，轻 /workspace */
  workspaceRoot?: string;
  /** true 表示 files 是工作区最近文件兜底，不是本会话工具解析结果 */
  fallback?: boolean;
}

export function GeneratedFilesSheet({
  visible,
  suspended = false,
  files,
  onClose,
  workspaceRoot = '/workspace',
  fallback = false,
}: GeneratedFilesSheetProps): React.ReactElement {
  const styles = useThemedStyles(createStyles);
  const [opening, setOpening] = React.useState<string | null>(null);
  const [sharing, setSharing] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (visible) return;
    setOpening(null);
    setSharing(null);
    setNotice(null);
  }, [visible]);

  const busy = opening !== null || sharing !== null;
  const deletedCount = files.filter((file) => file.deleted).length;
  const activeCount = files.length - deletedCount;

  const open = async (file: GeneratedFile): Promise<void> => {
    if (busy) return;
    setOpening(file.relPath);
    setNotice(null);
    const kind = classifyFileForViewer(file.relPath, file.mime).kind;
    if (file.kind === 'html' || kind === 'html' || isHtmlFilePath(file.relPath)) {
      const htmlRes = await store.openWorkspaceHtml(file.relPath);
      setOpening(null);
      if (!htmlRes.ok) {
        setNotice(htmlRes.message ?? '无法应用内预览该 HTML 文件。');
        return;
      }
      return;
    }
    if (kind !== 'external') {
      setOpening(null);
      openInAppFileViewer({
        relPath: file.relPath,
        mime: file.mime,
        title: file.name,
      });
      return;
    }
    const result = await openWorkspaceFile(file.relPath, file.mime);
    setOpening(null);
    if (!result.ok) {
      setNotice(result.message ?? '打不开这个文件，稍后再试。');
      return;
    }
    setNotice(`已交给系统打开：${file.name}`);
  };

  const share = async (file: GeneratedFile): Promise<void> => {
    if (busy) return;
    setSharing(file.relPath);
    setNotice(null);
    const result = await shareWorkspaceFile(file.relPath, file.mime);
    setSharing(null);
    if (!result.ok) {
      setNotice(result.message ?? '分享失败，稍后再试。');
      return;
    }
    setNotice(`已打开系统分享面板：${file.name}`);
  };

  return (
    <BottomSheet
      visible={visible && !suspended}
      dismissDurationMs={suspended ? 10 : 240}
      onClose={onClose}
      sheetStyle={styles.sheet}
    >
          <View style={styles.head}>
            <Text style={styles.title}>生成文件</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="关闭生成文件面板" onPress={onClose} style={styles.close}>
              <Text style={styles.closeText}>完成</Text>
            </Pressable>
          </View>

          <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
            {files.length === 0 ? (
              <Text style={styles.empty}>
                这个会话还没有解析到生成文件。文件在工作区里的话，可以直接在「文件/工作区」里浏览；
                常规对话生成文件会保存在 /workspace，本地运行环境文件保存在 /root/work。
              </Text>
            ) : (
              <>
                <Text style={styles.count}>
                  {fallback
                    ? `本会话工具记录未解析到文件，以下是工作区最近文件（${activeCount} 个）`
                    : deletedCount > 0
                      ? `可用 ${activeCount} 个 · 缺失 ${deletedCount} 个（可能已清理或来自不含文件的旧版备份）`
                      : `共 ${files.length} 个文件 · 可打开或分享`}
                </Text>
                {files.map((file) => {
                  const isDeleted = Boolean(file.deleted);
                  const openingThis = opening === file.relPath;
                  const sharingThis = sharing === file.relPath;
                  return (
                    <View key={file.relPath} style={[styles.row, isDeleted && styles.rowDeleted]}>
                      <View style={[styles.badge, isDeleted && styles.badgeDeleted]}>
                        <Text style={[styles.badgeText, isDeleted && styles.badgeTextDeleted]}>
                          {generatedFileLabel(file.kind)}
                        </Text>
                      </View>
                      <View style={styles.meta}>
                        <View style={styles.nameRow}>
                          <Text
                            style={[styles.name, isDeleted && styles.nameDeleted]}
                            numberOfLines={1}
                          >
                            {file.name}
                          </Text>
                          {isDeleted ? (
                            <View style={styles.deletedTag}>
                              <Text style={styles.deletedTagText}>文件缺失</Text>
                            </View>
                          ) : null}
                        </View>
                        <Text style={[styles.path, isDeleted && styles.pathDeleted]} numberOfLines={1}>
                          {`${workspaceRoot}/${file.relPath}`}
                        </Text>
                      </View>
                      <View style={styles.actions}>
                        <Btn
                          label={
                            openingThis
                              ? '打开中…'
                              : file.kind === 'html' || isHtmlFilePath(file.relPath)
                                ? '预览'
                                : '打开'
                          }
                          kind="ghost"
                          disabled={busy || isDeleted}
                          onPress={() => void open(file)}
                          style={styles.openBtn}
                        />
                        <Btn
                          label={sharingThis ? '分享中…' : '分享'}
                          kind="ghost"
                          disabled={busy || isDeleted}
                          onPress={() => void share(file)}
                          style={styles.openBtn}
                        />
                      </View>
                    </View>
                  );
                })}
              </>
            )}
          </ScrollView>

          {notice ? <Text style={styles.notice}>{notice}</Text> : null}
          <Text style={styles.footer}>
            “打开”交给系统查看器；“分享”走系统分享面板（带临时读权限）。文件仍保存在工作区
            {` ${workspaceRoot} `}下。
          </Text>
    </BottomSheet>
  );
}

const createStyles = ({ palette: c, semantic: s }: Theme) =>
  StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: c.backdrop, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: c.bg,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    maxHeight: '76%',
    paddingBottom: 14,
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
  close: { paddingHorizontal: 8, paddingVertical: 4 },
  closeText: { color: c.blue, fontSize: 14 },
  list: { maxHeight: 520 },
  listContent: { paddingHorizontal: 12, paddingBottom: 8, gap: 4 },
  empty: { color: c.textFaint, fontSize: 13, lineHeight: 20, padding: 12 },
  count: { ...typography.meta, color: c.textFaint, paddingHorizontal: 8, paddingBottom: 6 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 58,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.sm,
  },
  rowDeleted: {
    opacity: 0.72,
  },
  badge: {
    minWidth: 46,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.xs,
    backgroundColor: s.accentSoft,
    alignItems: 'center',
  },
  badgeDeleted: {
    backgroundColor: c.glassStrong,
  },
  badgeText: { color: c.blue, fontSize: 11, fontWeight: '600' },
  badgeTextDeleted: { color: c.textFaint },
  meta: { flex: 1, gap: 2 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { color: c.text, fontSize: 14, fontWeight: '500', flexShrink: 1 },
  nameDeleted: {
    color: c.textFaint,
    textDecorationLine: 'line-through',
  },
  deletedTag: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: radius.xs,
    backgroundColor: c.glassStrong,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
  },
  deletedTagText: { color: c.textFaint, fontSize: 10, fontWeight: '500' },
  path: { color: c.textFaint, fontSize: 11 },
  pathDeleted: { textDecorationLine: 'line-through' },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  openBtn: { height: 34, paddingHorizontal: 8 },
  notice: { color: c.textDim, fontSize: 12, lineHeight: 18, paddingHorizontal: 18, paddingTop: 6 },
  footer: { color: c.textFaint, fontSize: 11, lineHeight: 16, paddingHorizontal: 18, paddingTop: 8 },
});
