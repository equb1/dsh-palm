import React from 'react';
import {
  ActivityIndicator,
  Clipboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { AnimatedModal } from './AnimatedModal';

import {
  classifyFileForViewer,
  closeInAppFileViewer,
  getInAppFileViewerRequest,
  parseCsvOrTsv,
  subscribeInAppFileViewer,
  type InAppFileViewerRequest,
} from '../../lib/fileViewerCore';
import {
  openWorkspaceFile,
  readWorkspaceTextFile,
  resolveWorkspaceFileUri,
  shareWorkspaceFile,
} from '../../lib/fileActions';
import { showToast } from '../../lib/uiDialog';
import { hapticTap } from '../../lib/haptics';
import { store } from '../useStore';
import { highlightLines, type SyntaxKind } from '../syntax';
import { MarkdownView } from '../MarkdownView';
import { TableModal } from '../chat/TableModal';
import { ImageLightboxModal } from './ImageLightboxModal';
import { BrandIcon } from './BrandIcon';
import { font, radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';

const MAX_RENDER_CODE_LINES = 600;

function tokenColor(kind: SyntaxKind, palette: Theme['palette']): string {
  switch (kind) {
    case 'comment':
      return palette.textFaint;
    case 'string':
      return palette.ok;
    case 'keyword':
      return palette.blue;
    case 'literal':
    case 'number':
      return palette.gold;
    case 'function':
      return palette.blue;
    case 'property':
    case 'tag':
      return palette.gold;
    default:
      return palette.text;
  }
}

export function InAppFileViewerHost(): React.ReactElement | null {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [req, setReq] = React.useState<InAppFileViewerRequest | null>(() =>
    getInAppFileViewerRequest(),
  );
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [resolvedPath, setResolvedPath] = React.useState<string>('');
  const [textContent, setTextContent] = React.useState<string>('');
  const [imageUri, setImageUri] = React.useState<string | null>(null);
  const [mdMode, setMdMode] = React.useState<'rendered' | 'source'>('rendered');
  const [wrapLines, setWrapLines] = React.useState(true);
  const [wideTableOpen, setWideTableOpen] = React.useState(false);

  React.useEffect(() => subscribeInAppFileViewer(setReq), []);

  const classification = React.useMemo(
    () => (req ? classifyFileForViewer(req.relPath, req.mime) : null),
    [req],
  );

  React.useEffect(() => {
    if (!req || !classification) {
      setLoading(false);
      setError(null);
      setTextContent('');
      setImageUri(null);
      setWideTableOpen(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setTextContent('');
    setImageUri(null);
    setMdMode('rendered');
    setResolvedPath(req.relPath);

    void (async () => {
      const tryPaths = [
        req.relPath,
        ...(req.fallbackRelPath && req.fallbackRelPath !== req.relPath ? [req.fallbackRelPath] : []),
      ];

      if (classification.kind === 'html') {
        for (const p of tryPaths) {
          const res = await store.openWorkspaceHtml(p);
          if (res.ok) {
            if (!cancelled) closeInAppFileViewer();
            return;
          }
        }
        if (!cancelled) {
          closeInAppFileViewer();
          showToast('文件可能已被删除或尚未生成完成', { title: '无法预览 HTML 文件', tone: 'warn' });
        }
        return;
      }

      if (classification.kind === 'external') {
        let lastErr = '手机上没有能打开该文件的应用。';
        for (const p of tryPaths) {
          const res = await openWorkspaceFile(p, req.mime);
          if (res.ok) {
            if (!cancelled) closeInAppFileViewer();
            return;
          }
          if (res.message) lastErr = res.message;
        }
        if (!cancelled) {
          closeInAppFileViewer();
          showToast(lastErr, { title: '无法打开文件', tone: 'warn', durationMs: 3600 });
        }
        return;
      }

      if (classification.kind === 'image') {
        for (const p of tryPaths) {
          const res = await resolveWorkspaceFileUri(p);
          if (res.ok && res.uri) {
            if (!cancelled) {
              setResolvedPath(p);
              setImageUri(res.uri);
              setLoading(false);
            }
            return;
          }
        }
        if (!cancelled) {
          closeInAppFileViewer();
          showToast('图片可能已被删除或尚未生成完成', { title: '无法预览图片', tone: 'warn' });
        }
        return;
      }

      // Markdown / Code / CSV / Text
      let lastErr = '文件不存在或无法读取。';
      for (const p of tryPaths) {
        const res = await readWorkspaceTextFile(p);
        if (res.ok && typeof res.text === 'string') {
          if (!cancelled) {
            setResolvedPath(res.relPath || p);
            setTextContent(res.text);
            setLoading(false);
          }
          return;
        }
        if (!res.ok && res.message) lastErr = res.message;
      }
      if (!cancelled) {
        setError(lastErr);
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [req, classification]);

  const parsedCsv = React.useMemo(() => {
    if (classification?.kind !== 'csv' || !textContent) return null;
    const ext = resolvedPath.toLowerCase().endsWith('.tsv') ? '\t' : undefined;
    return parseCsvOrTsv(textContent, ext ? { delimiter: ext } : {});
  }, [classification?.kind, resolvedPath, textContent]);

  const highlightedCode = React.useMemo(() => {
    if (!textContent) return [];
    const shouldCode =
      classification?.kind === 'code' ||
      classification?.kind === 'text' ||
      (classification?.kind === 'markdown' && mdMode === 'source');
    if (!shouldCode) return [];
    const lines = textContent.split(/\r?\n/);
    const sliced = lines.slice(0, MAX_RENDER_CODE_LINES).join('\n');
    return highlightLines(sliced, classification?.syntaxLang ?? 'plain');
  }, [classification?.kind, classification?.syntaxLang, mdMode, textContent]);

  const isImageKind = Boolean(req && classification?.kind === 'image');
  const isDocPageVisible = Boolean(
    req &&
      classification &&
      classification.kind !== 'image' &&
      classification.kind !== 'html' &&
      classification.kind !== 'external',
  );

  const fileName = req ? req.title || resolvedPath.split('/').pop() || resolvedPath : '';

  const handleCopy = (): void => {
    if (!textContent) return;
    hapticTap();
    Clipboard.setString(textContent);
    showToast('已复制全文到剪贴板', { tone: 'success' });
  };

  const handleShare = (): void => {
    if (!req) return;
    hapticTap();
    void shareWorkspaceFile(resolvedPath, req.mime).then((res) => {
      if (!res.ok) {
        showToast(res.message ?? '分享失败', { tone: 'warn' });
      }
    });
  };

  const handleOpenExternal = (): void => {
    if (!req) return;
    hapticTap();
    void openWorkspaceFile(resolvedPath, req.mime).then((res) => {
      if (!res.ok) {
        showToast(res.message ?? '手机上没有可打开此文件的外部应用', { tone: 'warn' });
      }
    });
  };

  const totalLineCount = textContent ? textContent.split(/\r?\n/).length : 0;

  return (
    <>
      <ImageLightboxModal
        visible={isImageKind && Boolean(imageUri)}
        uri={imageUri ?? undefined}
        title={fileName}
        subtitle={resolvedPath}
        onClose={closeInAppFileViewer}
      />
      <AnimatedModal
        visible={isDocPageVisible}
        variant="page"
        onRequestClose={closeInAppFileViewer}
      >
        {isDocPageVisible && req && classification ? (
        <View style={styles.root}>
          <View style={styles.header}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭文件预览"
              onPress={closeInAppFileViewer}
              style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
            >
              <BrandIcon name="back" size={20} color={palette.text} />
            </Pressable>
            <View style={styles.titleWrap}>
              <Text style={styles.title} numberOfLines={1}>
                {fileName}
              </Text>
              <View style={styles.subRow}>
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{classification.badgeLabel}</Text>
                </View>
                <Text style={styles.pathText} numberOfLines={1}>
                  {resolvedPath}
                </Text>
              </View>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="分享文件"
              onPress={handleShare}
              style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
            >
              <BrandIcon name="share" size={18} color={palette.text} />
            </Pressable>
          </View>

          <View style={styles.toolbar}>
            {classification.kind === 'markdown' ? (
              <View style={styles.segmentWrap}>
                {([
                  { id: 'rendered' as const, label: '排版阅读' },
                  { id: 'source' as const, label: '源码' },
                ]).map((item) => (
                  <Pressable
                    key={item.id}
                    accessibilityRole="button"
                    onPress={() => {
                      hapticTap();
                      setMdMode(item.id);
                    }}
                    style={[styles.segBtn, mdMode === item.id && styles.segBtnActive]}
                  >
                    <Text style={[styles.segText, mdMode === item.id && styles.segTextActive]}>
                      {item.label}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : classification.kind === 'csv' && parsedCsv && parsedCsv.header.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  hapticTap();
                  setWideTableOpen(true);
                }}
                style={styles.toolChipPrimary}
              >
                <Text style={styles.toolChipPrimaryText}>全屏宽表查看</Text>
              </Pressable>
            ) : (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  hapticTap();
                  setWrapLines((v) => !v);
                }}
                style={styles.toolChip}
              >
                <Text style={styles.toolChipText}>{wrapLines ? '自动换行：开' : '自动换行：关'}</Text>
              </Pressable>
            )}

            <View style={{ flex: 1 }} />

            <Pressable accessibilityRole="button" onPress={handleCopy} style={styles.toolChip}>
              <Text style={styles.toolChipText}>复制</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={handleOpenExternal}
              style={styles.toolChip}
            >
              <Text style={styles.toolChipText}>外部打开</Text>
            </Pressable>
          </View>

          {loading ? (
            <View style={styles.center}>
              <ActivityIndicator size="small" color={palette.blue} />
              <Text style={styles.hint}>正在读取文件…</Text>
            </View>
          ) : error ? (
            <View style={styles.center}>
              <Text style={styles.errorText}>{error}</Text>
              <Pressable
                accessibilityRole="button"
                onPress={handleOpenExternal}
                style={styles.toolChipPrimary}
              >
                <Text style={styles.toolChipPrimaryText}>尝试用系统应用打开</Text>
              </Pressable>
            </View>
          ) : classification.kind === 'markdown' && mdMode === 'rendered' ? (
            <ScrollView
              style={styles.body}
              contentContainerStyle={styles.mdContent}
              keyboardShouldPersistTaps="handled"
            >
              <MarkdownView text={textContent} />
            </ScrollView>
          ) : classification.kind === 'csv' && parsedCsv && parsedCsv.header.length > 0 ? (
            <ScrollView style={styles.body} contentContainerStyle={styles.csvWrap}>
              <Text style={styles.csvMeta}>
                共 {parsedCsv.totalRows} 行 · {parsedCsv.header.length} 列
                {parsedCsv.truncated ? '（已展示前 500 行）' : ''}
              </Text>
              <ScrollView horizontal showsHorizontalScrollIndicator>
                <View style={styles.tableBox}>
                  <View style={[styles.tableRow, styles.tableHeaderRow]}>
                    {parsedCsv.header.map((col, idx) => (
                      <View key={`h-${idx}`} style={styles.tableCell}>
                        <Text style={styles.tableHeaderText} numberOfLines={2}>
                          {col || `列 ${idx + 1}`}
                        </Text>
                      </View>
                    ))}
                  </View>
                  {parsedCsv.rows.slice(0, 120).map((r, rIdx) => (
                    <View
                      key={`r-${rIdx}`}
                      style={[styles.tableRow, rIdx % 2 === 1 && styles.tableRowAlt]}
                    >
                      {r.map((cell, cIdx) => (
                        <View key={`c-${rIdx}-${cIdx}`} style={styles.tableCell}>
                          <Text style={styles.tableCellText} selectable>
                            {cell}
                          </Text>
                        </View>
                      ))}
                    </View>
                  ))}
                </View>
              </ScrollView>
              {parsedCsv.rows.length > 120 ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setWideTableOpen(true)}
                  style={styles.toolChipPrimary}
                >
                  <Text style={styles.toolChipPrimaryText}>
                    查看全部 {parsedCsv.rows.length} 行（全屏宽表）
                  </Text>
                </Pressable>
              ) : null}
            </ScrollView>
          ) : (
            <ScrollView style={styles.body} contentContainerStyle={styles.codeScrollContent}>
              <ScrollView
                horizontal={!wrapLines}
                showsHorizontalScrollIndicator={!wrapLines}
                contentContainerStyle={wrapLines ? { flexGrow: 1 } : undefined}
              >
                <View style={styles.codeBox}>
                  {highlightedCode.map((lineTokens, lineIdx) => (
                    <View key={`ln-${lineIdx}`} style={styles.codeLine}>
                      <Text style={styles.lineNo}>{lineIdx + 1}</Text>
                      <Text style={styles.codeText} selectable>
                        {lineTokens.length === 0
                          ? ' '
                          : lineTokens.map((tok, tIdx) => (
                              <Text
                                key={`t-${lineIdx}-${tIdx}`}
                                style={{ color: tokenColor(tok.kind, palette) }}
                              >
                                {tok.text}
                              </Text>
                            ))}
                      </Text>
                    </View>
                  ))}
                  {totalLineCount > MAX_RENDER_CODE_LINES ? (
                    <Text style={styles.truncNote}>
                      文件共 {totalLineCount} 行，为保持流畅仅预览前 {MAX_RENDER_CODE_LINES} 行；可点右上角「复制」或「分享」获取完整内容。
                    </Text>
                  ) : null}
                </View>
              </ScrollView>
            </ScrollView>
          )}
        </View>
        ) : null}
      </AnimatedModal>

      {parsedCsv && parsedCsv.header.length > 0 ? (
        <TableModal
          visible={wideTableOpen}
          onClose={() => setWideTableOpen(false)}
          header={parsedCsv.header}
          align={parsedCsv.header.map(() => 'left')}
          rows={parsedCsv.rows}
        />
      ) : null}
    </>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: c.bg },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingTop: topInset + space.xs,
      paddingBottom: space.sm,
      paddingHorizontal: space.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
      backgroundColor: c.bg,
    },
    iconBtn: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.glass,
    },
    pressed: { opacity: 0.7 },
    titleWrap: { flex: 1, minWidth: 0, gap: 2 },
    title: { color: c.text, fontSize: 15.5, fontWeight: '700' },
    subRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    badge: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: radius.xs,
      backgroundColor: c.blueSoft,
    },
    badgeText: { color: c.blue, fontSize: 10.5, fontWeight: '700' },
    pathText: { flex: 1, color: c.textFaint, fontSize: 11.5 },
    toolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: space.md,
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
      backgroundColor: c.bgElevated,
    },
    segmentWrap: {
      flexDirection: 'row',
      backgroundColor: c.glass,
      borderRadius: radius.pill,
      padding: 2,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    segBtn: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill },
    segBtnActive: { backgroundColor: c.blueSoft },
    segText: { fontSize: 12, fontWeight: '600', color: c.textDim },
    segTextActive: { color: c.blue },
    toolChip: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    toolChipText: { fontSize: 12, fontWeight: '600', color: c.textDim },
    toolChipPrimary: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: radius.pill,
      backgroundColor: c.blueSoft,
      alignSelf: 'flex-start',
    },
    toolChipPrimaryText: { fontSize: 12, fontWeight: '700', color: c.blue },
    center: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: space.xl,
      gap: space.md,
    },
    hint: { color: c.textDim, fontSize: 13 },
    errorText: { color: c.danger, fontSize: 13.5, textAlign: 'center', lineHeight: 20 },
    body: { flex: 1 },
    mdContent: { padding: space.md, paddingBottom: space.xxl },
    codeScrollContent: { padding: space.sm, paddingBottom: space.xxl },
    codeBox: {
      backgroundColor: c.bgElevated,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      paddingVertical: space.sm,
      paddingHorizontal: space.xs,
    },
    codeLine: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 1.5 },
    lineNo: {
      width: 38,
      textAlign: 'right',
      paddingRight: 10,
      color: c.textFaint,
      fontSize: 11.5,
      fontFamily: font.mono,
      lineHeight: 18,
    },
    codeText: {
      flex: 1,
      color: c.text,
      fontSize: 12.5,
      fontFamily: font.mono,
      lineHeight: 18,
    },
    truncNote: {
      color: c.textDim,
      fontSize: 12,
      padding: space.md,
      textAlign: 'center',
    },
    csvWrap: { padding: space.md, gap: space.sm, paddingBottom: space.xxl },
    csvMeta: { color: c.textDim, fontSize: 12 },
    tableBox: {
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      overflow: 'hidden',
      backgroundColor: c.bgElevated,
    },
    tableRow: {
      flexDirection: 'row',
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    tableHeaderRow: { backgroundColor: c.glassStrong },
    tableRowAlt: { backgroundColor: c.glass },
    tableCell: {
      minWidth: 110,
      maxWidth: 220,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRightWidth: StyleSheet.hairlineWidth,
      borderRightColor: c.border,
    },
    tableHeaderText: { color: c.text, fontSize: 12.5, fontWeight: '700' },
    tableCellText: { color: c.text, fontSize: 12.5, lineHeight: 17 },
  });
