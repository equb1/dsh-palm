import React from 'react';
import {
  Clipboard,
  findNodeHandle,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

import { BrandIcon } from '../components';
import { AnimatedModal } from '../components/AnimatedModal';
import { captureAndShareView } from '../../lib/host';
import {
  computeColumnOffsets,
  computeColumnWidths,
  computeVisibleColumnRange,
} from '../markdown/tableLayout';
import { radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';

export interface TableModalProps {
  visible: boolean;
  onClose: () => void;
  header: string[];
  align: Array<'left' | 'center' | 'right'>;
  rows: string[][];
}

export function TableModal({
  visible,
  onClose,
  header,
  align,
  rows,
}: TableModalProps): React.ReactElement | null {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [copiedType, setCopiedType] = React.useState<string | null>(null);
  const [fontSize, setFontSize] = React.useState(13);
  const [scrollX, setScrollX] = React.useState(0);
  const [viewportWidth, setViewportWidth] = React.useState(0);
  const horizontalRef = React.useRef<React.ElementRef<typeof ScrollView>>(null);
  const tableContentRef = React.useRef<React.ComponentRef<typeof View>>(null);
  const copyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const colWidths = React.useMemo(
    () => computeColumnWidths(header, rows, fontSize),
    [fontSize, header, rows],
  );
  const colOffsets = React.useMemo(() => computeColumnOffsets(colWidths), [colWidths]);
  const totalWidth = React.useMemo(
    () => colWidths.reduce((sum, w) => sum + w, 0),
    [colWidths],
  );
  const visibleRange = React.useMemo(
    () => computeVisibleColumnRange(scrollX, viewportWidth || totalWidth, colWidths),
    [colWidths, scrollX, totalWidth, viewportWidth],
  );

  React.useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const showCopyToast = (label: string): void => {
    setCopiedType(label);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedType(null), 1800);
  };

  const toCSV = (): string => {
    const escape = (cell: string) => `"${cell.replace(/"/g, '""')}"`;
    const lines = [
      header.map(escape).join(','),
      ...rows.map((row) => row.map(escape).join(',')),
    ];
    return lines.join('\n');
  };

  const toMarkdown = (): string => {
    const delim = align.map((a) => (a === 'center' ? ':---:' : a === 'right' ? '---:' : ':---'));
    const lines = [
      `| ${header.join(' | ')} |`,
      `| ${delim.join(' | ')} |`,
      ...rows.map((row) => `| ${row.join(' | ')} |`),
    ];
    return lines.join('\n');
  };

  const handleCopyCSV = () => {
    Clipboard.setString(toCSV());
    showCopyToast('CSV');
  };

  const handleCopyMD = () => {
    Clipboard.setString(toMarkdown());
    showCopyToast('Markdown');
  };

  const handleCopyCell = (text: string) => {
    if (!text) return;
    Clipboard.setString(text);
    const short = text.length > 16 ? `${text.slice(0, 16)}…` : text;
    showCopyToast(`「${short}」`);
  };

  const handleShareImage = () => {
    if (!tableContentRef.current) return;
    const node = findNodeHandle(tableContentRef.current);
    if (!node) return;
    void captureAndShareView(node, '表格全景分享');
  };

  const handleHorizontalScroll = (e: NativeSyntheticEvent<NativeScrollEvent>): void => {
    setScrollX(e.nativeEvent.contentOffset.x);
  };

  const jumpToColumn = (idx: number): void => {
    const x = Math.max(0, (colOffsets[idx] ?? 0) - 12);
    horizontalRef.current?.scrollTo({ x, animated: true });
  };

  const hasOverflow = viewportWidth > 0 && totalWidth > viewportWidth + 8;

  return (
    <AnimatedModal visible={visible} variant="page" onRequestClose={onClose}>
      <View style={styles.root}>
        <View style={styles.header}>
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.closeBtn}>
            <BrandIcon name="close" size={18} color={palette.text} />
          </Pressable>
          <View style={styles.titleWrap}>
            <Text style={styles.title}>表格详情</Text>
            <Text style={styles.subTitle}>
              {header.length} 列 · {rows.length} 行
              {hasOverflow ? ` · 当前第 ${visibleRange.startCol}-${visibleRange.endCol} 列` : ''}
            </Text>
          </View>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="减小字号"
              onPress={() => setFontSize((s) => Math.max(10, s - 1))}
              style={styles.pillBtn}
            >
              <Text style={styles.pillText}>A-</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="增大字号"
              onPress={() => setFontSize((s) => Math.min(18, s + 1))}
              style={styles.pillBtn}
            >
              <Text style={styles.pillText}>A+</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="分享表格全景图"
              onPress={handleShareImage}
              style={styles.iconBtn}
            >
              <BrandIcon name="share" size={16} color={palette.blue} />
            </Pressable>
          </View>
        </View>

        <View style={styles.toolBar}>
          <Pressable onPress={handleCopyCSV} style={styles.copyBtn}>
            <Text style={styles.copyBtnText}>
              {copiedType === 'CSV' ? '✓ 已复制 CSV' : '❐ 复制 CSV'}
            </Text>
          </Pressable>
          <Pressable onPress={handleCopyMD} style={styles.copyBtn}>
            <Text style={styles.copyBtnText}>
              {copiedType === 'Markdown' ? '✓ 已复制 Markdown' : '❐ 复制 Markdown'}
            </Text>
          </Pressable>
          {copiedType && copiedType !== 'CSV' && copiedType !== 'Markdown' ? (
            <Text style={styles.cellToast} numberOfLines={1}>
              ✓ 已复制 {copiedType}
            </Text>
          ) : null}
        </View>

        {header.length >= 3 ? (
          <View style={styles.rulerBar}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.colJumpRow}
            >
              {header.map((col, idx) => {
                const inView =
                  idx + 1 >= visibleRange.startCol && idx + 1 <= visibleRange.endCol;
                return (
                  <Pressable
                    key={idx}
                    accessibilityRole="button"
                    accessibilityLabel={`跳转到第 ${idx + 1} 列 ${col}`}
                    onPress={() => jumpToColumn(idx)}
                    style={[styles.colChip, inView && styles.colChipActive]}
                  >
                    <Text style={[styles.colChipText, inView && styles.colChipTextActive]} numberOfLines={1}>
                      {col || `列 ${idx + 1}`}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
            {hasOverflow ? (
              <View style={styles.progressTrack}>
                <View
                  style={[
                    styles.progressThumb,
                    {
                      width: `${Math.max(15, Math.min(100, Math.round((viewportWidth / totalWidth) * 100)))}%`,
                      marginLeft: `${Math.round(
                        visibleRange.ratio * Math.max(0, 85 - Math.round((viewportWidth / totalWidth) * 100)),
                      )}%`,
                    },
                  ]}
                />
              </View>
            ) : null}
          </View>
        ) : null}

        <ScrollView
          ref={horizontalRef}
          horizontal
          style={styles.horizontalWrap}
          showsHorizontalScrollIndicator
          onLayout={(e) => setViewportWidth(e.nativeEvent.layout.width - space.lg * 2)}
          onScroll={handleHorizontalScroll}
          scrollEventThrottle={16}
          contentContainerStyle={styles.content}
        >
          <View ref={tableContentRef} collapsable={false} style={[styles.table, { width: totalWidth }]}>
            <ScrollView
              style={styles.verticalScroll}
              stickyHeaderIndices={[0]}
              showsVerticalScrollIndicator
            >
              <View style={[styles.row, styles.headerRow]}>
                {header.map((col, idx) => (
                  <Pressable
                    key={idx}
                    onPress={() => handleCopyCell(col)}
                    style={[
                      styles.cell,
                      styles.headerCell,
                      { width: colWidths[idx] ?? 110 },
                      idx === 0 && styles.cellFirst,
                    ]}
                  >
                    <Text
                      style={[
                        styles.headerCellText,
                        {
                          fontSize: fontSize + 0.5,
                          textAlign: align[idx] ?? 'left',
                        },
                      ]}
                    >
                      {col}
                    </Text>
                  </Pressable>
                ))}
              </View>
              {rows.map((row, rIdx) => (
                <View
                  key={rIdx}
                  style={[styles.row, rIdx % 2 === 1 && styles.rowStripe]}
                >
                  {header.map((_, cIdx) => {
                    const cell = row[cIdx] ?? '';
                    return (
                      <Pressable
                        key={cIdx}
                        onPress={() => handleCopyCell(cell)}
                        style={({ pressed }) => [
                          styles.cell,
                          { width: colWidths[cIdx] ?? 110 },
                          cIdx === 0 && styles.cellFirst,
                          pressed && styles.cellPressed,
                        ]}
                      >
                        <Text
                          selectable
                          style={[
                            styles.cellText,
                            {
                              fontSize,
                              textAlign: align[cIdx] ?? 'left',
                            },
                          ]}
                        >
                          {cell}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ))}
            </ScrollView>
          </View>
        </ScrollView>

        <View style={styles.footer}>
          <Text style={styles.footerBrand}>点击任意单元格即可复制内容 · Crabstack 表格阅读</Text>
        </View>
      </View>
    </AnimatedModal>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: c.bg,
      paddingTop: topInset,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: space.lg,
      paddingVertical: space.sm,
      gap: space.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    closeBtn: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.glassStrong,
    },
    titleWrap: {
      flex: 1,
      minWidth: 0,
    },
    title: {
      color: c.text,
      fontSize: 16,
      fontWeight: '700',
    },
    subTitle: {
      color: c.textFaint,
      fontSize: 11,
      marginTop: 1,
    },
    actions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    pillBtn: {
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: radius.pill,
      backgroundColor: c.glassStrong,
    },
    pillText: {
      color: c.text,
      fontSize: 12,
      fontWeight: '600',
    },
    iconBtn: {
      width: 32,
      height: 32,
      borderRadius: 16,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.blueSoft,
    },
    toolBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: space.lg,
      paddingVertical: 8,
      backgroundColor: c.bgElevated,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    copyBtn: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    copyBtnText: {
      color: c.textDim,
      fontSize: 11.5,
      fontWeight: '500',
    },
    cellToast: {
      flex: 1,
      color: c.ok,
      fontSize: 11.5,
      fontWeight: '600',
      textAlign: 'right',
    },
    rulerBar: {
      backgroundColor: c.bgElevated,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
      paddingTop: 6,
      paddingBottom: 6,
      gap: 5,
    },
    colJumpRow: {
      paddingHorizontal: space.lg,
      gap: 6,
    },
    colChip: {
      paddingHorizontal: 9,
      paddingVertical: 3,
      borderRadius: radius.pill,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      maxWidth: 120,
    },
    colChipActive: {
      backgroundColor: c.blueSoft,
      borderColor: c.blue,
    },
    colChipText: {
      color: c.textDim,
      fontSize: 11,
    },
    colChipTextActive: {
      color: c.blue,
      fontWeight: '600',
    },
    progressTrack: {
      height: 2,
      marginHorizontal: space.lg,
      backgroundColor: c.glassStrong,
      borderRadius: 1,
      overflow: 'hidden',
    },
    progressThumb: {
      height: 2,
      backgroundColor: c.blue,
      borderRadius: 1,
    },
    horizontalWrap: {
      flex: 1,
    },
    verticalScroll: {
      flex: 1,
    },
    content: {
      padding: space.lg,
      flexGrow: 1,
    },
    table: {
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: c.borderStrong,
      backgroundColor: c.glass,
      overflow: 'hidden',
      flex: 1,
    },
    row: {
      flexDirection: 'row',
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    headerRow: {
      backgroundColor: c.glassStrong,
      borderBottomWidth: 1,
      borderBottomColor: c.borderStrong,
    },
    rowStripe: {
      backgroundColor: c.bgElevated,
    },
    cell: {
      paddingHorizontal: 10,
      paddingVertical: 9,
      borderLeftWidth: StyleSheet.hairlineWidth,
      borderLeftColor: c.border,
      justifyContent: 'center',
    },
    cellPressed: {
      backgroundColor: c.blueSoft,
    },
    headerCell: {
      paddingVertical: 11,
    },
    cellFirst: {
      borderLeftWidth: 0,
    },
    headerCellText: {
      color: c.text,
      fontWeight: '700',
      lineHeight: 18,
    },
    cellText: {
      color: c.text,
      lineHeight: 20,
    },
    footer: {
      paddingHorizontal: space.lg,
      paddingVertical: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
      alignItems: 'center',
      backgroundColor: c.bgElevated,
    },
    footerBrand: {
      color: c.textFaint,
      fontSize: 11,
      letterSpacing: 0.3,
    },
  });
