import React from 'react';
import {
  Clipboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type TextStyle,
} from 'react-native';

import { MarkdownView } from '../MarkdownView';
import { BrandIcon } from '../components';
import { highlightLines, type SyntaxKind } from '../syntax';
import { store } from '../useStore';
import {
  font,
  radius,
  useTheme,
  useThemedStyles,
  type Palette,
  type Theme,
} from '../theme';
import {
  parseAnsiSpans,
  stripAnsi,
  type AnsiColorName,
  type DiffLine,
  type ToolBadge,
  type ToolBadgeTone,
  type ToolDetailModel,
  type ToolDetailSection,
} from './toolDetailFormat';

type SyntaxStyles = Record<SyntaxKind, TextStyle>;

function makeSyntaxStyles(c: Palette): SyntaxStyles {
  return {
    plain: {},
    comment: { color: c.syntax.comment, fontStyle: 'italic' },
    string: { color: c.syntax.string },
    keyword: { color: c.syntax.keyword },
    literal: { color: c.syntax.literal },
    number: { color: c.syntax.number },
    function: { color: c.syntax.function },
    operator: { color: c.syntax.operator },
    property: { color: c.syntax.property },
    tag: { color: c.syntax.tag },
  };
}

function ansiColorValue(name: AnsiColorName, c: Palette): string {
  switch (name) {
    case 'red':
    case 'brightRed':
      return c.danger;
    case 'green':
    case 'brightGreen':
      return c.ok;
    case 'yellow':
    case 'brightYellow':
      return c.warn;
    case 'blue':
    case 'brightBlue':
      return c.blue;
    case 'magenta':
    case 'brightMagenta':
      return c.syntax.keyword;
    case 'cyan':
    case 'brightCyan':
      return c.syntax.function;
    case 'black':
    case 'brightBlack':
      return c.textFaint;
    case 'white':
    case 'brightWhite':
      return c.text;
  }
}

function badgeColors(tone: ToolBadgeTone, c: Palette): { bg: string; fg: string } {
  switch (tone) {
    case 'ok':
      return { bg: c.okSoft, fg: c.ok };
    case 'warn':
      return { bg: c.warnSoft, fg: c.warn };
    case 'danger':
      return { bg: c.dangerSoft, fg: c.danger };
    case 'info':
      return { bg: c.blueSoft, fg: c.blue };
    case 'neutral':
    default:
      return { bg: c.glass, fg: c.textFaint };
  }
}

function CopyMiniButton({ text, label = '复制' }: { text: string; label?: string }): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [copied, setCopied] = React.useState(false);

  const onPress = React.useCallback((): void => {
    Clipboard.setString(stripAnsi(text));
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  }, [text]);

  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.miniBtn, pressed && { opacity: 0.65 }]}
    >
      <BrandIcon
        name={copied ? 'check' : 'copy'}
        size={11}
        color={copied ? palette.ok : palette.textFaint}
      />
    </Pressable>
  );
}

function SectionHeader({
  label,
  badges,
  copyText,
  extraActions,
}: {
  label: string;
  badges?: ToolBadge[];
  copyText?: string;
  extraActions?: React.ReactNode;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);

  return (
    <View style={styles.sectionHeader}>
      <View style={styles.sectionHeaderLeft}>
        <Text style={styles.sectionTitle}>{label}</Text>
        {badges?.map((badge, idx) => {
          const colors = badgeColors(badge.tone, palette);
          return (
            <View key={`${badge.label}-${idx}`} style={[styles.badge, { backgroundColor: colors.bg }]}>
              <Text style={[styles.badgeText, { color: colors.fg }]}>{badge.label}</Text>
            </View>
          );
        })}
      </View>
      <View style={styles.sectionHeaderRight}>
        {extraActions}
        {copyText ? <CopyMiniButton text={copyText} label={`复制${label}`} /> : null}
      </View>
    </View>
  );
}

function AnsiMonoText({
  text,
  ansi,
  selectable,
  baseStyle,
}: {
  text: string;
  ansi?: boolean;
  selectable: boolean;
  baseStyle: TextStyle;
}): React.ReactElement {
  const { palette } = useTheme();
  const spans = React.useMemo(
    () => (ansi ? parseAnsiSpans(text) : null),
    [ansi, text],
  );

  if (!spans) {
    return (
      <Text selectable={selectable} style={baseStyle}>
        {text}
      </Text>
    );
  }

  return (
    <Text selectable={selectable} style={baseStyle}>
      {spans.map((span, idx) => (
        <Text
          key={idx}
          style={[
            span.fg ? { color: ansiColorValue(span.fg, palette) } : undefined,
            span.bold ? { fontWeight: '700' } : undefined,
            span.dim ? { opacity: 0.62 } : undefined,
            span.italic ? { fontStyle: 'italic' } : undefined,
            span.underline ? { textDecorationLine: 'underline' } : undefined,
          ]}
        >
          {span.text}
        </Text>
      ))}
    </Text>
  );
}

function HighlightedCodeBody({
  code,
  language,
  firstLine,
  promptFirstLine,
  selectable,
}: {
  code: string;
  language?: string;
  firstLine?: number;
  promptFirstLine?: string;
  selectable: boolean;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const syntax = React.useMemo(() => makeSyntaxStyles(palette), [palette]);
  const lines = React.useMemo(() => highlightLines(code, language ?? ''), [code, language]);
  const showLineNumbers = firstLine !== undefined;
  const maxLineNoWidth = showLineNumbers
    ? Math.max(2, String(firstLine + lines.length - 1).length) * 7 + 8
    : 0;

  return (
    <ScrollView
      nestedScrollEnabled
      style={styles.verticalScroll}
      showsVerticalScrollIndicator
    >
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View style={styles.codeLinesWrap}>
          {lines.map((tokens, idx) => (
            <View key={idx} style={styles.codeLineRow}>
              {showLineNumbers ? (
                <Text style={[styles.lineNo, { width: maxLineNoWidth }]}>
                  {firstLine + idx}
                </Text>
              ) : null}
              <Text selectable={selectable} style={styles.monoText}>
                {idx === 0 && promptFirstLine ? (
                  <Text style={styles.promptPrefix}>{promptFirstLine}</Text>
                ) : null}
                {tokens.length === 0
                  ? ' '
                  : tokens.map((tok, tIdx) => (
                      <Text key={tIdx} style={syntax[tok.kind]}>
                        {tok.text}
                      </Text>
                    ))}
              </Text>
            </View>
          ))}
        </View>
      </ScrollView>
    </ScrollView>
  );
}

function DiffBody({
  lines,
  selectable,
}: {
  lines: DiffLine[];
  selectable: boolean;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);

  return (
    <ScrollView
      nestedScrollEnabled
      style={styles.verticalScroll}
      showsVerticalScrollIndicator
    >
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View style={styles.diffWrap}>
          {lines.map((line, idx) => {
            const rowBg =
              line.kind === 'add'
                ? palette.okSoft
                : line.kind === 'del'
                  ? palette.dangerSoft
                  : line.kind === 'hunk'
                    ? palette.blueSoft
                    : undefined;
            const textColor =
              line.kind === 'add'
                ? palette.ok
                : line.kind === 'del'
                  ? palette.danger
                  : line.kind === 'hunk'
                    ? palette.blue
                    : line.kind === 'meta'
                      ? palette.textFaint
                      : palette.textDim;
            return (
              <View
                key={idx}
                style={[styles.diffRow, rowBg ? { backgroundColor: rowBg } : undefined]}
              >
                <Text selectable={selectable} style={[styles.monoText, { color: textColor }]}>
                  {line.text || ' '}
                </Text>
              </View>
            );
          })}
        </View>
      </ScrollView>
    </ScrollView>
  );
}

function MarkdownToolSection({
  section,
  fontScale,
  selectable,
}: {
  section: Extract<ToolDetailSection, { kind: 'markdown' }>;
  fontScale: number;
  selectable: boolean;
}): React.ReactElement {
  const styles = useThemedStyles(createStyles);
  const [rawMode, setRawMode] = React.useState(false);
  const [expandedAll, setExpandedAll] = React.useState(false);
  const displaySource = rawMode ? (section.rawMarkdown ?? section.markdown) : section.markdown;
  const isLong = displaySource.length > 360 || displaySource.split('\n').length > 9;

  const content = (
    <View style={styles.markdownBodyPad}>
      {rawMode ? (
        <Text selectable={selectable} style={styles.monoText}>
          {displaySource}
        </Text>
      ) : (
        <MarkdownView
          text={section.markdown}
          variant="secondary"
          fontScale={fontScale}
          streaming={false}
          selectable={selectable}
        />
      )}
    </View>
  );

  return (
    <View>
      <SectionHeader
        label={section.label}
        badges={section.badges}
        copyText={displaySource}
        extraActions={
          <>
            {isLong ? (
              <Pressable
                onPress={() => setExpandedAll((v) => !v)}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={expandedAll ? '收起全部高度' : '展开全部内容'}
                style={({ pressed }) => [
                  styles.modeToggleBtn,
                  expandedAll && styles.modeToggleBtnActive,
                  pressed && { opacity: 0.7 },
                ]}
              >
                <Text style={styles.modeToggleText}>{expandedAll ? '收起' : '全部'}</Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => setRawMode((v) => !v)}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={rawMode ? '切换为 Markdown 渲染' : '切换为原文'}
              style={({ pressed }) => [
                styles.modeToggleBtn,
                rawMode && styles.modeToggleBtnActive,
                pressed && { opacity: 0.7 },
              ]}
            >
              <Text style={styles.modeToggleText}>{rawMode ? '渲染' : '原文'}</Text>
            </Pressable>
          </>
        }
      />
      {section.sourceUrl ? (
        <Pressable
          onPress={() => store.openInAppBrowser(section.sourceUrl!)}
          accessibilityRole="link"
          accessibilityLabel={`打开来源网页 ${section.sourceUrl}`}
          style={({ pressed }) => [styles.sourceUrlBar, pressed && { opacity: 0.7 }]}
        >
          <Text style={styles.sourceUrlText} numberOfLines={1}>
            {section.sourceUrl}
          </Text>
        </Pressable>
      ) : null}
      {expandedAll ? (
        content
      ) : (
        <ScrollView
          nestedScrollEnabled
          style={styles.markdownScroll}
          showsVerticalScrollIndicator
        >
          {content}
        </ScrollView>
      )}
    </View>
  );
}

function ToolSectionView({
  section,
  fontScale,
  selectable,
}: {
  section: ToolDetailSection;
  fontScale: number;
  selectable: boolean;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);

  switch (section.kind) {
    case 'command':
      return (
        <View>
          <SectionHeader
            label={section.label}
            badges={section.badges}
            copyText={section.command}
          />
          <HighlightedCodeBody
            code={section.command}
            language="sh"
            promptFirstLine="$ "
            selectable={selectable}
          />
        </View>
      );

    case 'file':
      return (
        <View>
          <SectionHeader label={section.label} copyText={section.path} />
          <View style={styles.filePathRow}>
            <Text selectable={selectable} style={styles.filePathText}>
              {section.path}
              {section.lineRange ? (
                <Text style={styles.fileLineRange}> · {section.lineRange}</Text>
              ) : null}
            </Text>
          </View>
        </View>
      );

    case 'terminal': {
      const baseStyle: TextStyle = {
        ...StyleSheet.flatten(styles.monoText),
        color: section.isError ? palette.danger : palette.textDim,
      };
      return (
        <View>
          <SectionHeader
            label={section.label}
            badges={section.badges}
            copyText={section.empty ? undefined : section.text}
          />
          {section.empty ? (
            <View style={styles.emptyWrap}>
              <Text style={styles.emptyText}>无输出</Text>
            </View>
          ) : (
            <ScrollView
              nestedScrollEnabled
              style={styles.verticalScroll}
              showsVerticalScrollIndicator
            >
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <View style={styles.terminalPad}>
                  <AnsiMonoText
                    text={section.text}
                    ansi={section.ansi}
                    selectable={selectable}
                    baseStyle={baseStyle}
                  />
                </View>
              </ScrollView>
            </ScrollView>
          )}
        </View>
      );
    }

    case 'diff': {
      const badges: ToolBadge[] = [];
      if (section.stats.added > 0) {
        badges.push({ label: `+${section.stats.added}`, tone: 'ok' });
      }
      if (section.stats.removed > 0) {
        badges.push({ label: `−${section.stats.removed}`, tone: 'danger' });
      }
      return (
        <View>
          <SectionHeader
            label={section.label}
            badges={badges.length > 0 ? badges : undefined}
            copyText={section.rawText}
          />
          <DiffBody lines={section.lines} selectable={selectable} />
        </View>
      );
    }

    case 'markdown':
      return (
        <MarkdownToolSection
          section={section}
          fontScale={fontScale}
          selectable={selectable}
        />
      );

    case 'code':
      return (
        <View>
          <SectionHeader
            label={section.label}
            badges={section.badges}
            copyText={section.code}
          />
          <HighlightedCodeBody
            code={section.code}
            language={section.language}
            firstLine={section.firstLine}
            selectable={selectable}
          />
        </View>
      );

    case 'text': {
      const baseStyle: TextStyle = {
        ...StyleSheet.flatten(styles.monoText),
        color: section.isError ? palette.danger : palette.textDim,
      };
      return (
        <View>
          <SectionHeader
            label={section.label}
            badges={section.badges}
            copyText={section.text}
          />
          <ScrollView
            nestedScrollEnabled
            style={styles.verticalScroll}
            showsVerticalScrollIndicator
          >
            <View style={styles.textPad}>
              <AnsiMonoText
                text={section.text}
                ansi={section.ansi}
                selectable={selectable}
                baseStyle={baseStyle}
              />
            </View>
          </ScrollView>
        </View>
      );
    }
  }
}

export const ToolDetailView = React.memo(function ToolDetailView({
  model,
  fontScale = 1,
  selectable = true,
}: {
  model: ToolDetailModel;
  fontScale?: number;
  selectable?: boolean;
}): React.ReactElement | null {
  const styles = useThemedStyles(createStyles);
  if (!model.hasExpandableContent) return null;

  return (
    <View style={styles.well}>
      {model.sections.map((section, idx) => (
        <View key={`${section.kind}-${section.label}-${idx}`} style={idx > 0 ? styles.sectionDivider : undefined}>
          <ToolSectionView
            section={section}
            fontScale={fontScale}
            selectable={selectable}
          />
        </View>
      ))}
    </View>
  );
});

const createStyles = ({ palette: c, semantic: s }: Theme) =>
  StyleSheet.create({
    well: {
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      backgroundColor: s.codeBlock,
      overflow: 'hidden',
    },
    sectionDivider: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    sectionHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 10,
      paddingVertical: 5,
      backgroundColor: c.glassStrong,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
      gap: 6,
    },
    sectionHeaderLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 6,
      flex: 1,
      minWidth: 0,
    },
    sectionHeaderRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
    },
    sectionTitle: {
      fontSize: 10.5,
      fontWeight: '600',
      color: c.textFaint,
      letterSpacing: 0.3,
    },
    badge: {
      paddingHorizontal: 5,
      paddingVertical: 1.5,
      borderRadius: radius.xs,
    },
    badgeText: {
      fontFamily: font.mono,
      fontSize: 10,
      fontWeight: '600',
    },
    miniBtn: {
      paddingHorizontal: 6,
      paddingVertical: 3,
      borderRadius: radius.xs,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      minHeight: 20,
      justifyContent: 'center',
      alignItems: 'center',
    },
    modeToggleBtn: {
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: radius.xs,
      backgroundColor: c.glass,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      minHeight: 20,
      justifyContent: 'center',
      alignItems: 'center',
    },
    modeToggleBtnActive: {
      borderColor: c.blue,
      backgroundColor: c.blueSoft,
    },
    modeToggleText: {
      fontSize: 10,
      fontWeight: '600',
      color: c.textDim,
    },
    verticalScroll: {
      maxHeight: 260,
    },
    markdownScroll: {
      maxHeight: 340,
    },
    sourceUrlBar: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
      backgroundColor: c.glass,
    },
    sourceUrlText: {
      fontFamily: font.mono,
      fontSize: 11,
      lineHeight: 16,
      color: s.link,
      textDecorationLine: 'underline',
    },
    markdownBodyPad: {
      paddingHorizontal: 10,
      paddingVertical: 8,
    },
    codeLinesWrap: {
      paddingHorizontal: 10,
      paddingVertical: 7,
      gap: 1,
    },
    codeLineRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
    },
    lineNo: {
      fontFamily: font.mono,
      fontSize: 10.5,
      lineHeight: 17,
      color: c.textFaint,
      textAlign: 'right',
      paddingRight: 8,
      opacity: 0.72,
    },
    promptPrefix: {
      fontFamily: font.mono,
      fontSize: 11.5,
      lineHeight: 17,
      color: c.textFaint,
      fontWeight: '700',
    },
    monoText: {
      fontFamily: font.mono,
      fontSize: 11.5,
      lineHeight: 17,
      color: c.textDim,
    },
    terminalPad: {
      paddingHorizontal: 10,
      paddingVertical: 8,
    },
    textPad: {
      paddingHorizontal: 10,
      paddingVertical: 8,
    },
    emptyWrap: {
      paddingHorizontal: 10,
      paddingVertical: 8,
    },
    emptyText: {
      fontSize: 11.5,
      color: c.textFaint,
      fontStyle: 'italic',
    },
    filePathRow: {
      paddingHorizontal: 10,
      paddingVertical: 7,
    },
    filePathText: {
      fontFamily: font.mono,
      fontSize: 11.5,
      lineHeight: 17,
      color: c.textDim,
    },
    fileLineRange: {
      color: c.textFaint,
    },
    diffWrap: {
      paddingVertical: 4,
      minWidth: '100%',
    },
    diffRow: {
      paddingHorizontal: 10,
      paddingVertical: 0.5,
    },
  });
