import React from 'react';
import {
  Animated,
  Clipboard,
  findNodeHandle,
  Image,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

import {
  font,
  motion,
  radius,
  space,
  topInset,
  useTheme,
  useThemedStyles,
  type Palette,
  type Theme,
} from './theme';
import { highlight, highlightLines, type SyntaxKind } from './syntax';
import { TableModal } from './chat/TableModal';
import { BrandIcon } from './components';
import { AnimatedModal } from './components/AnimatedModal';
import { showToast } from '../lib/uiDialog';
import { classifyFileForViewer, openInAppFileViewer } from '../lib/fileViewerCore';
import { openWorkspaceFile } from '../lib/fileActions';
import {
  extractHtmlTitle,
  isHtmlFilePath,
  looksLikeHtmlCodeBlock,
} from '../lib/htmlPreview';
import { looksLikeWorkspaceFileRef, normalizeWorkspaceRelPath } from '../lib/generatedFiles';
import { captureAndShareView, captureAndSaveView } from '../lib/host';
import { store } from './useStore';
import { splitStableMarkdown } from './markdown/split';
import {
  computeColumnWidths,
  computeShareTableWeights,
  computeVisibleColumnRange,
} from './markdown/tableLayout';
import {
  safeRevealIndex,
  sameTailFadeSpans,
  sliceTailFadeSpansFromEnd,
  withColorAlpha,
  type TailFadeSpan,
} from './streaming/reveal';
import { useFlowingText } from './streaming/useSmoothedText';

type SyntaxStyles = Record<SyntaxKind, TextStyle>;

function syntaxStyles(c: Palette): SyntaxStyles {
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

type MarkdownStyles = ReturnType<typeof createStyles>;

const MarkdownStylesContext = React.createContext<{
  styles: MarkdownStyles;
  syntax: SyntaxStyles;
  forShareCard: boolean;
  secondary: boolean;
  textColor: string;
} | null>(null);

function useMarkdownStyles(): {
  styles: MarkdownStyles;
  syntax: SyntaxStyles;
  forShareCard: boolean;
  secondary: boolean;
  textColor: string;
} {
  const value = React.useContext(MarkdownStylesContext);
  if (!value) throw new Error('MarkdownView must be rendered inside its styles provider');
  return value;
}

/* ------------------------------------------------------------------ *
 * 剪贴板复制工具
 * ------------------------------------------------------------------ */

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    Clipboard.setString(text);
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * 流式输出采用“无字符光标”渐进排版：不再向行内插入物理光标字符，
 * 避免中文换行时标点/光标抢行导致“光标跑在前面”的卡顿感；
 * 生成状态由 TurnView 底部呼吸指示条统一提示。
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 * 行内词法解析
 * ------------------------------------------------------------------ */

interface InlineToken {
  type: 'text' | 'bold' | 'italic' | 'strike' | 'code' | 'link' | 'image';
  content: string;
  url?: string;
  alt?: string;
  bold?: boolean;
}

const RENDERABLE_IMAGE_URI_RE = /^(?:https?:\/\/|file:\/\/|content:\/\/|data:image\/)/i;

function unescapeMdText(s: string): string {
  return s.includes('\\') ? s.replace(/\\([\[\]()>\\*_~`])/g, '$1') : s;
}

const INLINE_TOKEN_CACHE_MAX = 256;
const inlineTokenCache = new Map<string, InlineToken[]>();

function parseInlineTokens(text: string): InlineToken[] {
  if (text.length <= 2000) {
    const cached = inlineTokenCache.get(text);
    if (cached) {
      inlineTokenCache.delete(text);
      inlineTokenCache.set(text, cached);
      return cached;
    }
  }
  const tokens: InlineToken[] = [];
  // 匹配：嵌套图片链接、图片、Markdown 链接（允许转义括号与内部加粗）、加粗、删除线、行内代码、*斜体*、_斜体_、裸 http(s) 链接
  const regex =
    /(\[!\[([^\]]*)\]\([^)]+\)\]\(([^)]+)\)|!\[([^\]]*)\]\(([^)]+)\)|\[((?:[^\]\\]|\\.)*)\]\(([^)]+)\)|\*\*([^*]+)\*\*|~~([^~]+)~~|`([^`]+)`|\*([^*]+)\*|(?<![A-Za-z0-9_])_([^_\n]+)_(?![A-Za-z0-9_])|(https?:\/\/[^\s<>"'`\u3000]+))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({
        type: 'text',
        content: unescapeMdText(text.slice(lastIndex, match.index)),
      });
    }

    const fullMatch = match[0];
    let advanceTo = regex.lastIndex;
    if (match[3] !== undefined) {
      // 嵌套图片链接 [![alt](img)](url)：无 alt 的装饰图链接直接静默跳过，避免残缺括号裸露
      const alt = unescapeMdText(match[2] ?? '').trim();
      const href = match[3].trim();
      if (alt && href && !/^javascript:/i.test(href)) {
        tokens.push({ type: 'link', content: alt, url: href });
      }
    } else if (fullMatch.startsWith('![') && match[5]) {
      const alt = unescapeMdText(match[4] ?? '').trim();
      const imgUrl = match[5].trim();
      if (alt || RENDERABLE_IMAGE_URI_RE.test(imgUrl)) {
        tokens.push({
          type: 'image',
          content: alt,
          alt,
          url: imgUrl,
        });
      }
    } else if (fullMatch.startsWith('[') && match[7] !== undefined) {
      const rawLabel = match[6] ?? '';
      const href = match[7].trim();
      const hasBold = rawLabel.includes('**');
      const cleanedLabel = unescapeMdText(rawLabel.replace(/\*\*/g, '')).trim();
      if (cleanedLabel && href && !/^javascript:/i.test(href)) {
        tokens.push({
          type: 'link',
          content: cleanedLabel,
          url: href,
          ...(hasBold ? { bold: true } : {}),
        });
      }
    } else if (match[8] !== undefined) {
      tokens.push({
        type: 'bold',
        content: unescapeMdText(match[8]),
      });
    } else if (match[9] !== undefined) {
      tokens.push({
        type: 'strike',
        content: unescapeMdText(match[9]),
      });
    } else if (match[10] !== undefined) {
      tokens.push({
        type: 'code',
        content: match[10],
      });
    } else if (match[11] !== undefined) {
      tokens.push({
        type: 'italic',
        content: unescapeMdText(match[11]),
      });
    } else if (match[12] !== undefined) {
      tokens.push({
        type: 'italic',
        content: unescapeMdText(match[12]),
      });
    } else if (match[13]) {
      let url = match[13];
      let trailing = '';
      // 去掉句尾常见标点与不成对右括号，避免把中文括号/句号吃进链接
      while (url.length > 8) {
        const lastCh = url[url.length - 1]!;
        if (/[.,;:!?。，；：！？）】》〉」』]/.test(lastCh)) {
          trailing = lastCh + trailing;
          url = url.slice(0, -1);
          continue;
        }
        if (lastCh === ')') {
          const opens = (url.match(/\(/g) ?? []).length;
          const closes = (url.match(/\)/g) ?? []).length;
          if (closes > opens) {
            trailing = lastCh + trailing;
            url = url.slice(0, -1);
            continue;
          }
        }
        break;
      }
      tokens.push({
        type: 'link',
        content: url,
        url,
      });
      if (trailing) {
        advanceTo = regex.lastIndex - trailing.length;
        regex.lastIndex = advanceTo;
      }
    }

    lastIndex = advanceTo;
  }

  if (lastIndex < text.length) {
    tokens.push({
      type: 'text',
      content: unescapeMdText(text.slice(lastIndex)),
    });
  }

  if (text.length <= 2000) {
    if (inlineTokenCache.size >= INLINE_TOKEN_CACHE_MAX) {
      const oldest = inlineTokenCache.keys().next().value;
      if (oldest !== undefined) inlineTokenCache.delete(oldest);
    }
    inlineTokenCache.set(text, tokens);
  }

  return tokens;
}

function openGeneratedPath(relPath: string, fallbackRelPath?: string | null): void {
  const kind = classifyFileForViewer(relPath).kind;
  if (kind === 'html' || isHtmlFilePath(relPath)) {
    void store.openWorkspaceHtml(relPath).then(async (res) => {
      if (res.ok) return;
      if (fallbackRelPath && fallbackRelPath !== relPath && isHtmlFilePath(fallbackRelPath)) {
        const retry = await store.openWorkspaceHtml(fallbackRelPath);
        if (retry.ok) return;
      }
      showToast(res.message ?? '文件可能已被删除或尚未生成完成', {
        title: '无法预览 HTML 文件',
        tone: 'warn',
      });
    });
    return;
  }
  if (kind !== 'external') {
    openInAppFileViewer({
      relPath,
      fallbackRelPath: fallbackRelPath ?? undefined,
    });
    return;
  }
  void openWorkspaceFile(relPath).then(async (res) => {
    if (res.ok) return;
    if (res.reason === 'missing' && fallbackRelPath && fallbackRelPath !== relPath) {
      const retry = await openWorkspaceFile(fallbackRelPath);
      if (retry.ok) return;
    }
    showToast(res.message ?? '文件可能已被删除、移动，或手机上没有可用的查看器', {
      title: '无法打开文件',
      tone: 'warn',
    });
  });
}

function handleOpenUrl(url?: string, fallbackLabel?: string): void {
  if (!url) return;
  const target = url.trim();
  if (!target) return;
  // 网页链接全部在 App 内部 WebView 运行，不跳出 App
  if (/^https?:\/\//i.test(target)) {
    store.openInAppBrowser(target);
    return;
  }
  if (/^(mailto|tel|sms|dshpalm):/i.test(target)) {
    Linking.openURL(target).catch(() => {});
    return;
  }
  const fallbackRel = fallbackLabel ? looksLikeWorkspaceFileRef(fallbackLabel) : null;
  const relPath = normalizeWorkspaceRelPath(target);
  if (relPath) {
    openGeneratedPath(relPath, fallbackRel);
    return;
  }
  if (fallbackRel) {
    openGeneratedPath(fallbackRel);
    return;
  }
  Linking.canOpenURL(target)
    .then((supported) => {
      if (supported) {
        return Linking.openURL(target);
      }
      showToast(`不支持的链接地址：${target}`, { title: '无法打开链接', tone: 'warn' });
      return undefined;
    })
    .catch(() => {
      Linking.openURL(target).catch(() => {
        showToast(`无法打开：${target}`, { title: '无法打开链接', tone: 'warn' });
      });
    });
}

function renderTailFadeSpans(
  content: string,
  spans: readonly TailFadeSpan[] | undefined,
  color: string,
): React.ReactNode {
  if (!spans || spans.length === 0 || content.length === 0) {
    return content;
  }
  let total = 0;
  for (const s of spans) total += s.length;
  if (total <= 0) return content;

  const tailStart = safeRevealIndex(content, Math.max(0, content.length - total));
  const body = content.slice(0, tailStart);
  const nodes: React.ReactNode[] = [];
  if (body) nodes.push(body);

  let cursor = tailStart;
  for (let i = 0; i < spans.length && cursor < content.length; i += 1) {
    const s = spans[i]!;
    const end =
      i === spans.length - 1
        ? content.length
        : Math.max(cursor, safeRevealIndex(content, Math.min(content.length, cursor + s.length)));
    if (end <= cursor) continue;
    const part = content.slice(cursor, end);
    nodes.push(
      s.alpha >= 0.99 ? (
        part
      ) : (
        <Text key={`f-${i}`} style={{ color: withColorAlpha(color, s.alpha) }}>
          {part}
        </Text>
      ),
    );
    cursor = end;
  }
  return <>{nodes}</>;
}

function distributeListItemSpans(
  items: readonly string[],
  tailSpans: readonly TailFadeSpan[] | undefined,
): Array<TailFadeSpan[] | undefined> | null {
  if (!tailSpans || tailSpans.length === 0 || items.length === 0) return null;
  const out = new Array<TailFadeSpan[] | undefined>(items.length);
  let remaining: TailFadeSpan[] = tailSpans.slice();
  for (let i = items.length - 1; i >= 0 && remaining.length > 0; i -= 1) {
    const { slice, remaining: next } = sliceTailFadeSpansFromEnd(remaining, items[i]!.length);
    if (slice.length > 0) out[i] = slice;
    remaining = next;
  }
  return out;
}

const InlineTokenSpans = React.memo(function InlineTokenSpans({
  text,
  baseStyle,
  tailSpans,
}: {
  text: string;
  baseStyle?: StyleProp<TextStyle>;
  tailSpans?: TailFadeSpan[];
}): React.ReactElement {
  const { styles, forShareCard, textColor } = useMarkdownStyles();
  const tokens = parseInlineTokens(text);
  const flatBase = StyleSheet.flatten(baseStyle);
  const resolvedColor =
    typeof flatBase?.color === 'string' && flatBase.color.length > 0
      ? flatBase.color
      : textColor;

  // 从最后一个行内 token 向前回溯分配原地柔光淡入片段
  const tokenFadeSpans = React.useMemo(() => {
    if (!tailSpans || tailSpans.length === 0 || tokens.length === 0) return null;
    const out = new Array<TailFadeSpan[] | undefined>(tokens.length);
    let remaining: TailFadeSpan[] = tailSpans.slice();
    for (let i = tokens.length - 1; i >= 0 && remaining.length > 0; i -= 1) {
      const tok = tokens[i]!;
      if (tok.type === 'code' || tok.type === 'image') break;
      const { slice, remaining: next } = sliceTailFadeSpansFromEnd(remaining, tok.content.length);
      if (slice.length > 0) out[i] = slice;
      remaining = next;
    }
    return out;
  }, [tailSpans, tokens]);

  return (
    <Text style={baseStyle}>
      {tokens.map((token, idx) => {
        const spans = tokenFadeSpans ? tokenFadeSpans[idx] : undefined;
        switch (token.type) {
          case 'bold':
            return (
              <Text key={idx} style={styles.bold}>
                {spans
                  ? renderTailFadeSpans(token.content, spans, resolvedColor)
                  : token.content}
              </Text>
            );
          case 'italic':
            return (
              <Text key={idx} style={styles.italic}>
                {spans
                  ? renderTailFadeSpans(token.content, spans, resolvedColor)
                  : token.content}
              </Text>
            );
          case 'strike':
            return (
              <Text key={idx} style={styles.strike}>
                {spans
                  ? renderTailFadeSpans(token.content, spans, resolvedColor)
                  : token.content}
              </Text>
            );
          case 'code': {
            const fileRelPath = !forShareCard ? looksLikeWorkspaceFileRef(token.content) : null;
            if (fileRelPath) {
              return (
                <Text
                  key={idx}
                  style={[styles.inlineCode, styles.inlineCodeLink]}
                  onPress={() => openGeneratedPath(fileRelPath)}
                >
                  {` ${token.content} `}
                </Text>
              );
            }
            return (
              <Text key={idx} style={styles.inlineCode}>
                {` ${token.content} `}
              </Text>
            );
          }
          case 'link':
            return (
              <Text
                key={idx}
                style={[styles.link, token.bold ? { fontWeight: '700' } : undefined]}
                onPress={() => handleOpenUrl(token.url, token.content)}
              >
                {token.content}
              </Text>
            );
          case 'image':
            return (
              <Text
                key={idx}
                style={styles.link}
                onPress={() => handleOpenUrl(token.url)}
              >
                {`[图片: ${token.alt || '未命名'}]`}
              </Text>
            );
          default:
            return (
              <Text key={idx}>
                {spans
                  ? renderTailFadeSpans(token.content, spans, resolvedColor)
                  : token.content}
              </Text>
            );
        }
      })}
    </Text>
  );
});

const InlineText = React.memo(function InlineText({
  text,
  baseStyle,
  tailSpans,
}: {
  text: string;
  baseStyle?: StyleProp<TextStyle>;
  tailSpans?: TailFadeSpan[];
}): React.ReactElement {
  return (
    <Text style={baseStyle}>
      <InlineTokenSpans text={text} baseStyle={baseStyle} tailSpans={tailSpans} />
    </Text>
  );
});

/* ------------------------------------------------------------------ *
 * 块级解析（流式容错）
 * ------------------------------------------------------------------ */

type BlockItem =
  | { type: 'h1' | 'h2' | 'h3'; text: string }
  | { type: 'codeblock'; lang: string; code: string }
  | { type: 'quote'; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'hr' }
  | { type: 'image'; alt: string; url: string }
  | { type: 'table'; header: string[]; align: Array<'left' | 'center' | 'right'>; rows: string[][] }
  | { type: 'p'; text: string };

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  const cells = s.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim());
  return cells;
}

function parseAlign(cell: string): 'left' | 'center' | 'right' | null {
  const t = cell.trim();
  if (!/^:?-{1,}:?$/.test(t)) return null;
  const left = t.startsWith(':');
  const right = t.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  return 'left';
}

function tryParseTable(
  lines: string[],
  start: number,
): { block: Extract<BlockItem, { type: 'table' }>; next: number } | null {
  const headerLine = lines[start];
  const delimLine = lines[start + 1];
  if (headerLine === undefined || delimLine === undefined) return null;
  if (!headerLine.includes('|')) return null;

  const header = splitTableRow(headerLine);
  const delimCells = splitTableRow(delimLine);
  const aligns = delimCells.map(parseAlign);
  if (aligns.length === 0 || aligns.some((a) => a === null)) return null;
  if (header.length !== delimCells.length) return null;

  const rows: string[][] = [];
  let i = start + 2;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === '' || !line.includes('|')) break;
    if (/^(#{1,6}\s|>\s?|```|!\[)/.test(line.trim())) break;
    const cells = splitTableRow(line);
    while (cells.length < header.length) cells.push('');
    rows.push(cells.slice(0, header.length));
    i++;
  }

  return { block: { type: 'table', header, align: aligns as Array<'left' | 'center' | 'right'>, rows }, next: i };
}

function parseMarkdownBlocks(rawText: string): BlockItem[] {
  const lines = rawText.split('\n');
  const blocks: BlockItem[] = [];

  let inCodeBlock = false;
  let codeLang = '';
  let codeLines: string[] = [];

  let currentQuote: string[] = [];
  let currentUl: string[] = [];
  let currentOl: string[] = [];
  let currentParagraph: string[] = [];

  const flushParagraph = (): void => {
    if (currentParagraph.length > 0) {
      blocks.push({ type: 'p', text: currentParagraph.join('\n') });
      currentParagraph = [];
    }
  };

  const flushQuote = (): void => {
    if (currentQuote.length > 0) {
      blocks.push({ type: 'quote', text: currentQuote.join('\n') });
      currentQuote = [];
    }
  };

  const flushUl = (): void => {
    if (currentUl.length > 0) {
      blocks.push({ type: 'ul', items: [...currentUl] });
      currentUl = [];
    }
  };

  const flushOl = (): void => {
    if (currentOl.length > 0) {
      blocks.push({ type: 'ol', items: [...currentOl] });
      currentOl = [];
    }
  };

  const flushAll = (): void => {
    flushParagraph();
    flushQuote();
    flushUl();
    flushOl();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;

    // 1. 代码块处理（``` 支持未闭合的流式容错）
    if (line.trim().startsWith('```')) {
      if (!inCodeBlock) {
        flushAll();
        inCodeBlock = true;
        codeLang = line.trim().slice(3).trim();
        codeLines = [];
      } else {
        inCodeBlock = false;
        blocks.push({
          type: 'codeblock',
          lang: codeLang,
          code: codeLines.join('\n'),
        });
        codeLines = [];
      }
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(line);
      continue;
    }

    // 2. 空行 -> 结算当前积压块
    if (line.trim().length === 0) {
      flushAll();
      continue;
    }

    // 3. 表格
    const table = tryParseTable(lines, i);
    if (table) {
      flushAll();
      blocks.push(table.block);
      i = table.next - 1;
      continue;
    }

    // 4. 单行图片: ![alt](url)
    const imgMatch = /^!\[([^\]]*)\]\(([^)]+)\)\s*$/.exec(line.trim());
    if (imgMatch && imgMatch[2]) {
      flushAll();
      blocks.push({
        type: 'image',
        alt: imgMatch[1] ?? '',
        url: imgMatch[2].trim(),
      });
      continue;
    }

    // 5. 分割线: --- 或 *** 或 ___
    if (/^(\*\*\*|---|___)\s*$/.test(line.trim())) {
      flushAll();
      blocks.push({ type: 'hr' });
      continue;
    }

    // 6. 标题: #, ##, ###
    const h1Match = /^#\s+(.+)$/.exec(line);
    if (h1Match) {
      flushAll();
      blocks.push({ type: 'h1', text: h1Match[1]! });
      continue;
    }
    const h2Match = /^##\s+(.+)$/.exec(line);
    if (h2Match) {
      flushAll();
      blocks.push({ type: 'h2', text: h2Match[1]! });
      continue;
    }
    const h3Match = /^###+\s+(.+)$/.exec(line);
    if (h3Match) {
      flushAll();
      blocks.push({ type: 'h3', text: h3Match[1]! });
      continue;
    }

    // 7. 引用块: > text
    const quoteMatch = /^>\s?(.*)$/.exec(line);
    if (quoteMatch) {
      flushParagraph();
      flushUl();
      flushOl();
      currentQuote.push(quoteMatch[1]!);
      continue;
    } else {
      flushQuote();
    }

    // 8. 无序列表: - item 或 * item
    const ulMatch = /^[-*+]\s+(.+)$/.exec(line);
    if (ulMatch) {
      flushParagraph();
      flushQuote();
      flushOl();
      currentUl.push(ulMatch[1]!);
      continue;
    } else {
      flushUl();
    }

    // 9. 有序列表: 1. item
    const olMatch = /^\d+\.\s+(.+)$/.exec(line);
    if (olMatch) {
      flushParagraph();
      flushQuote();
      flushUl();
      currentOl.push(olMatch[1]!);
      continue;
    } else {
      flushOl();
    }

    // 10. 普通段落
    currentParagraph.push(line);
  }

  // 流式输出尚未闭合的代码块自动收尾
  if (inCodeBlock) {
    blocks.push({
      type: 'codeblock',
      lang: codeLang,
      code: codeLines.join('\n'),
    });
  }

  flushAll();
  return blocks;
}

/* ------------------------------------------------------------------ *
 * 代码块组件（支持水平滚动与一键复制反馈）
 * ------------------------------------------------------------------ */

function CodeBlockView({ lang, code }: { lang: string; code: string }): React.ReactElement {
  const { palette } = useTheme();
  const { styles, syntax, forShareCard } = useMarkdownStyles();
  const [copied, setCopied] = React.useState(false);
  const [copiedLine, setCopiedLine] = React.useState<number | null>(null);
  const [wrap, setWrap] = React.useState(false);
  const [fullscreen, setFullscreen] = React.useState(false);
  const [modalFontSize, setModalFontSize] = React.useState(12);
  const [scrolledHoriz, setScrolledHoriz] = React.useState(false);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const lineTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const canPreviewHtml = React.useMemo(
    () => !forShareCard && looksLikeHtmlCodeBlock(lang, code),
    [forShareCard, lang, code],
  );

  const handleCopy = React.useCallback(async () => {
    const ok = await copyToClipboard(code);
    if (ok) {
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setCopied(false);
      }, 1800);
    }
  }, [code]);

  const handleCopyLine = React.useCallback(async (lineNo: number, lineText: string) => {
    const ok = await copyToClipboard(lineText);
    if (ok) {
      setCopiedLine(lineNo);
      if (lineTimerRef.current) clearTimeout(lineTimerRef.current);
      lineTimerRef.current = setTimeout(() => {
        setCopiedLine(null);
      }, 1400);
    }
  }, []);

  React.useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (lineTimerRef.current) clearTimeout(lineTimerRef.current);
    };
  }, []);

  const displayLang = lang ? lang.toUpperCase() : 'TEXT';
  const rawLines = React.useMemo(() => code.split('\n'), [code]);
  const lineTokens = React.useMemo(
    () => (forShareCard ? [] : highlightLines(code, lang)),
    [code, forShareCard, lang],
  );
  const tokens = React.useMemo(
    () => (forShareCard ? highlight(code, lang) : []),
    [code, forShareCard, lang],
  );
  const maxLineLen = React.useMemo(
    () => rawLines.reduce((max, l) => Math.max(max, l.length), 0),
    [rawLines],
  );
  const showLineGutter = !forShareCard && rawLines.length <= 400;
  const gutterWidth = Math.max(22, String(rawLines.length).length * 8 + 10);

  const renderNumberedLines = (fontSizeOverride?: number, allowWrap = wrap): React.ReactElement => {
    const lineHeightOverride = fontSizeOverride ? Math.round(fontSizeOverride * 1.48) : undefined;
    return (
      <View style={allowWrap ? styles.codeLinesWrap : styles.codeLinesCol}>
        {lineTokens.map((toks, idx) => {
          const lineNo = idx + 1;
          const isLineCopied = copiedLine === lineNo;
          return (
            <View key={idx} style={styles.codeLineRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`复制第 ${lineNo} 行代码`}
                onPress={() => void handleCopyLine(lineNo, rawLines[idx] ?? '')}
                style={[
                  styles.codeLineNumBtn,
                  { width: gutterWidth },
                  isLineCopied && styles.codeLineNumBtnCopied,
                ]}
              >
                <Text style={[styles.codeLineNumText, isLineCopied && styles.codeLineNumTextCopied]}>
                  {isLineCopied ? '✓' : lineNo}
                </Text>
              </Pressable>
              <Text
                selectable
                style={[
                  styles.codeBlockText,
                  allowWrap && styles.codeLineTextWrap,
                  fontSizeOverride !== undefined && {
                    fontSize: fontSizeOverride,
                    lineHeight: lineHeightOverride,
                  },
                ]}
              >
                {toks.length === 0
                  ? ' '
                  : toks.map((token, ti) =>
                      token.kind === 'plain' ? (
                        token.text
                      ) : (
                        <Text key={ti} style={syntax[token.kind]}>
                          {token.text}
                        </Text>
                      ),
                    )}
              </Text>
            </View>
          );
        })}
      </View>
    );
  };

  const shareCodeText = (
    <Text style={[styles.codeBlockText, styles.codeBlockTextShare]}>
      {tokens.map((token, i) =>
        token.kind === 'plain' ? (
          token.text
        ) : (
          <Text key={i} style={syntax[token.kind]}>
            {token.text}
          </Text>
        ),
      )}
    </Text>
  );

  const inlinePlainCode = !showLineGutter ? (
    <Text style={[styles.codeBlockText, wrap && styles.codeLineTextWrap]} selectable>
      {code}
    </Text>
  ) : null;

  return (
    <View style={styles.codeBlockWrap}>
      <View style={styles.codeBlockHeader}>
        <View style={styles.codeHeaderLeft}>
          <Text style={styles.codeBlockLang}>{displayLang}</Text>
          {!forShareCard ? (
            <Text style={styles.codeMetaText}>
              {rawLines.length} 行{copiedLine !== null ? ` · ✓ L${copiedLine} 已复制` : ''}
            </Text>
          ) : null}
        </View>
        {!forShareCard ? (
          <View style={styles.codeHeaderActions}>
            {canPreviewHtml ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="在应用内预览 HTML 页面"
                onPress={() =>
                  store.openHtmlPreview({
                    title: extractHtmlTitle(code, 'HTML 预览'),
                    html: code,
                  })
                }
                hitSlop={4}
                style={({ pressed }) => [
                  styles.codeMiniBtn,
                  styles.codeMiniBtnActive,
                  pressed && styles.codeCopyBtnPressed,
                ]}
              >
                <Text style={[styles.codeMiniText, styles.codeMiniTextActive]}>预览</Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={wrap ? '切换横向滚动' : '切换自动换行'}
              onPress={() => setWrap((v) => !v)}
              hitSlop={4}
              style={({ pressed }) => [
                styles.codeMiniBtn,
                wrap && styles.codeMiniBtnActive,
                pressed && styles.codeCopyBtnPressed,
              ]}
            >
              <Text style={[styles.codeMiniText, wrap && styles.codeMiniTextActive]}>
                {wrap ? '换行' : '滚动'}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="全屏查看代码"
              onPress={() => setFullscreen(true)}
              hitSlop={4}
              style={({ pressed }) => [styles.codeMiniBtn, pressed && styles.codeCopyBtnPressed]}
            >
              <BrandIcon name="external" size={12} color={palette.textDim} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="复制代码"
              onPress={handleCopy}
              hitSlop={6}
              style={({ pressed }) => [
                styles.codeCopyBtn,
                copied && styles.codeCopyBtnCopied,
                pressed && styles.codeCopyBtnPressed,
              ]}
            >
              <Text style={[styles.codeCopyText, copied && styles.codeCopyTextCopied]}>
                {copied ? '✓ 已复制' : '❐ 复制'}
              </Text>
            </Pressable>
          </View>
        ) : null}
      </View>

      {forShareCard ? (
        <View style={styles.codeScroll}>{shareCodeText}</View>
      ) : wrap ? (
        <View style={styles.codeScroll}>
          {showLineGutter ? renderNumberedLines(undefined, true) : inlinePlainCode}
        </View>
      ) : (
        <View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={maxLineLen > 42}
            onScroll={(e) => {
              if (!scrolledHoriz && e.nativeEvent.contentOffset.x > 12) {
                setScrolledHoriz(true);
              }
            }}
            scrollEventThrottle={32}
            contentContainerStyle={styles.codeScroll}
          >
            {showLineGutter ? renderNumberedLines(undefined, false) : inlinePlainCode}
          </ScrollView>
          {maxLineLen > 42 && !scrolledHoriz ? (
            <View style={styles.codeScrollHintRow} pointerEvents="none">
              <Text style={styles.codeScrollHint}>点行号可复制单行 · 左右滑看长行 ›</Text>
            </View>
          ) : null}
        </View>
      )}

      <AnimatedModal visible={fullscreen} variant="page" onRequestClose={() => setFullscreen(false)}>
        <View style={styles.codeModalRoot}>
            <View style={styles.codeModalHeader}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭全屏代码"
                onPress={() => setFullscreen(false)}
                style={styles.codeModalCloseBtn}
              >
                <BrandIcon name="close" size={18} color={palette.text} />
              </Pressable>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.codeModalTitle}>{displayLang} · {rawLines.length} 行</Text>
                <Text style={styles.codeModalSub}>
                  {copiedLine !== null ? `✓ 已复制第 ${copiedLine} 行` : '轻触左侧行号复制单行'}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                onPress={() => setModalFontSize((s) => Math.max(10, s - 1))}
                style={styles.codeMiniBtn}
              >
                <Text style={styles.codeMiniText}>A-</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => setModalFontSize((s) => Math.min(18, s + 1))}
                style={styles.codeMiniBtn}
              >
                <Text style={styles.codeMiniText}>A+</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => setWrap((v) => !v)}
                style={[styles.codeMiniBtn, wrap && styles.codeMiniBtnActive]}
              >
                <Text style={[styles.codeMiniText, wrap && styles.codeMiniTextActive]}>
                  {wrap ? '换行' : '滚动'}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={handleCopy}
                style={[styles.codeCopyBtn, copied && styles.codeCopyBtnCopied]}
              >
                <Text style={[styles.codeCopyText, copied && styles.codeCopyTextCopied]}>
                  {copied ? '✓ 已复制' : '❐ 复制'}
                </Text>
              </Pressable>
            </View>
            <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.codeModalBody}>
              {wrap ? (
                renderNumberedLines(modalFontSize, true)
              ) : (
                <ScrollView horizontal showsHorizontalScrollIndicator>
                  {renderNumberedLines(modalFontSize, false)}
                </ScrollView>
              )}
            </ScrollView>
          </View>
      </AnimatedModal>
    </View>
  );
}

/* ------------------------------------------------------------------ *
 * 图片视图
 * ------------------------------------------------------------------ */

function ImageView({ alt, url }: { alt: string; url: string }): React.ReactElement | null {
  const { styles, secondary } = useMarkdownStyles();
  const [hasError, setHasError] = React.useState(false);
  const cleanUrl = url.trim();
  const cleanAlt = alt.trim();
  const renderable = RENDERABLE_IMAGE_URI_RE.test(cleanUrl);

  // 相对路径（如网页抓取里的 /NMediaFile/...）无法在 RN Image 加载：
  // 绝不撑出 220px 空盒子，避免正文出现大片莫名空白。
  if (!renderable || (hasError && secondary)) {
    if (!cleanAlt) return null;
    return (
      <Text style={styles.imageCompactFallback} numberOfLines={2}>
        {`🖼 ${cleanAlt}`}
      </Text>
    );
  }

  return (
    <View style={styles.imageCard}>
      {hasError ? (
        <View style={styles.imageFallback}>
          <Text style={styles.imageFallbackIcon}>🖼</Text>
          <Text style={styles.imageFallbackText}>{cleanAlt || '无法载入图片'}</Text>
          <Text style={styles.imageFallbackSub} numberOfLines={1}>
            {cleanUrl}
          </Text>
        </View>
      ) : (
        <Pressable onPress={() => handleOpenUrl(cleanUrl)}>
          <Image
            source={{ uri: cleanUrl }}
            style={[styles.image, secondary && styles.imageSecondary]}
            resizeMode="contain"
            onError={() => setHasError(true)}
          />
        </Pressable>
      )}
      {cleanAlt ? (
        <View style={styles.imageCaptionWrap}>
          <Text style={styles.imageCaption} numberOfLines={2}>
            {cleanAlt}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/* ------------------------------------------------------------------ *
 * 表格
 * ------------------------------------------------------------------ */

function TableView({
  header,
  align,
  rows,
}: {
  header: string[];
  align: Array<'left' | 'center' | 'right'>;
  rows: string[][];
}): React.ReactElement {
  const { palette } = useTheme();
  const { styles, forShareCard } = useMarkdownStyles();
  const [modalOpen, setModalOpen] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [copiedCell, setCopiedCell] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [scrollX, setScrollX] = React.useState(0);
  const [viewportWidth, setViewportWidth] = React.useState(0);
  const tableRef = React.useRef<React.ComponentRef<typeof View>>(null);
  const horizRef = React.useRef<React.ElementRef<typeof ScrollView>>(null);
  const wide = header.length >= 4;
  const shareWeights = React.useMemo(
    () => (forShareCard ? computeShareTableWeights(header, rows) : []),
    [forShareCard, header, rows],
  );
  const colWidths = React.useMemo(
    () => (forShareCard ? [] : computeColumnWidths(header, rows)),
    [forShareCard, header, rows],
  );
  const totalWidth = React.useMemo(
    () => colWidths.reduce((sum, w) => sum + w, 0),
    [colWidths],
  );
  const visibleRange = React.useMemo(
    () => computeVisibleColumnRange(scrollX, viewportWidth || totalWidth, colWidths),
    [colWidths, scrollX, totalWidth, viewportWidth],
  );
  const cellAlign = (col: number): TextStyleAlign => {
    return align[col] ?? 'left';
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

  const handleCopy = () => {
    Clipboard.setString(toMarkdown());
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleCopyCell = (cell: string) => {
    if (!cell || forShareCard) return;
    Clipboard.setString(cell);
    setCopiedCell(true);
    setTimeout(() => setCopiedCell(false), 1400);
  };

  const handleSaveImage = () => {
    if (!tableRef.current) return;
    const node = findNodeHandle(tableRef.current);
    if (!node) return;
    void captureAndSaveView(node, '表格').then((ok) => {
      if (ok) {
        setSaved(true);
        setTimeout(() => setSaved(false), 2000);
      }
    });
  };

  const handleShareImage = () => {
    if (!tableRef.current) return;
    const node = findNodeHandle(tableRef.current);
    if (!node) return;
    void captureAndShareView(node, '表格分享');
  };

  const hasOverflow = !forShareCard && viewportWidth > 0 && totalWidth > viewportWidth + 8;

  const tableGrid = (
    <View
      ref={tableRef}
      collapsable={false}
      style={[
        styles.tableGrid,
        forShareCard ? styles.tableGridShare : { width: Math.max(viewportWidth, totalWidth) || undefined },
      ]}
    >
      <View style={[styles.tableRow, styles.tableHeaderRow, forShareCard && styles.tableRowShare]}>
        {header.map((cell, col) => (
          <View
            key={col}
            style={[
              styles.tableCell,
              col === 0 ? styles.tableCellFirst : null,
              forShareCard
                ? [
                    wide ? styles.tableCellShareNarrow : null,
                    { flex: shareWeights[col] ?? 1, minWidth: 0 },
                  ]
                : colWidths[col] !== undefined
                  ? { width: colWidths[col] }
                  : { flex: 1 },
            ]}
          >
            <InlineText
              text={cell}
              baseStyle={{ ...styles.tableHeaderText, textAlign: cellAlign(col) }}
            />
          </View>
        ))}
      </View>
      {rows.map((row, r) => (
        <View
          key={r}
          style={[
            styles.tableRow,
            r % 2 === 1 ? styles.tableRowStripe : null,
            forShareCard && styles.tableRowShare,
          ]}
        >
          {header.map((_, col) => {
            const cell = row[col] ?? '';
            const cellStyle = [
              styles.tableCell,
              col === 0 ? styles.tableCellFirst : null,
              forShareCard
                ? [
                    wide ? styles.tableCellShareNarrow : null,
                    { flex: shareWeights[col] ?? 1, minWidth: 0 },
                  ]
                : colWidths[col] !== undefined
                  ? { width: colWidths[col] }
                  : { flex: 1 },
            ];
            if (forShareCard) {
              return (
                <View key={col} style={cellStyle}>
                  <InlineText
                    text={cell}
                    baseStyle={{ ...styles.tableCellText, textAlign: cellAlign(col) }}
                  />
                </View>
              );
            }
            return (
              <Pressable
                key={col}
                onPress={() => handleCopyCell(cell)}
                style={({ pressed }) => [cellStyle, pressed && styles.tableCellPressed]}
              >
                <InlineText
                  text={cell}
                  baseStyle={{ ...styles.tableCellText, textAlign: cellAlign(col) }}
                />
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );

  if (forShareCard) {
    return <View style={styles.tableCardContainer}>{tableGrid}</View>;
  }

  return (
    <View style={styles.tableCardContainer}>
      <View style={styles.tableTopBar}>
        <View style={styles.tableTopTitleRow}>
          <Text style={styles.tableTopTitle}>表格</Text>
          <Text style={styles.tableCountText}>
            {header.length}×{rows.length}
            {copiedCell ? ' · ✓ 已复制单元格' : hasOverflow ? ` · 第 ${visibleRange.startCol}-${visibleRange.endCol} 列` : ''}
          </Text>
        </View>
        <View style={styles.tableTopActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="复制表格内容"
            onPress={handleCopy}
            style={({ pressed }) => [styles.tableIconBtn, pressed && styles.tableIconBtnPressed]}
            hitSlop={6}
          >
            <BrandIcon name={copied ? 'check' : 'copy'} size={15} color={copied ? palette.ok : palette.textFaint} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="保存表格图片到相册"
            onPress={handleSaveImage}
            style={({ pressed }) => [styles.tableIconBtn, pressed && styles.tableIconBtnPressed]}
            hitSlop={6}
          >
            <BrandIcon name={saved ? 'check' : 'image'} size={15} color={saved ? palette.ok : palette.textFaint} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="全屏放大表格"
            onPress={() => setModalOpen(true)}
            style={({ pressed }) => [styles.tableIconBtn, pressed && styles.tableIconBtnPressed]}
            hitSlop={6}
          >
            <BrandIcon name="external" size={15} color={palette.textFaint} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="分享表格长图"
            onPress={handleShareImage}
            style={({ pressed }) => [styles.tableIconBtn, pressed && styles.tableIconBtnPressed]}
            hitSlop={6}
          >
            <BrandIcon name="share" size={15} color={palette.textFaint} />
          </Pressable>
        </View>
      </View>

      {/* 横向滚动表格正文：截图 Ref 仅挂载在包含所有列完整宽度的 tableGrid 上，不包含上方操作栏 */}
      <ScrollView
        ref={horizRef}
        horizontal
        showsHorizontalScrollIndicator={hasOverflow}
        onLayout={(e) => setViewportWidth(e.nativeEvent.layout.width)}
        onScroll={(e: NativeSyntheticEvent<NativeScrollEvent>) => {
          setScrollX(e.nativeEvent.contentOffset.x);
        }}
        scrollEventThrottle={16}
        contentContainerStyle={styles.tableScrollContent}
      >
        {tableGrid}
      </ScrollView>

      {hasOverflow ? (
        <View style={styles.tableRulerTrack}>
          <View
            style={[
              styles.tableRulerThumb,
              {
                width: `${Math.max(16, Math.min(100, Math.round((viewportWidth / totalWidth) * 100)))}%`,
                marginLeft: `${Math.round(
                  visibleRange.ratio * Math.max(0, 84 - Math.round((viewportWidth / totalWidth) * 100)),
                )}%`,
              },
            ]}
          />
        </View>
      ) : null}

      {modalOpen ? (
        <TableModal
          visible={modalOpen}
          onClose={() => setModalOpen(false)}
          header={header}
          align={align}
          rows={rows}
        />
      ) : null}
    </View>
  );
}

type TextStyleAlign = 'left' | 'center' | 'right' | 'justify' | 'auto';

/* ------------------------------------------------------------------ *
 * 主导出组件
 * ------------------------------------------------------------------ */

export interface MarkdownViewProps {
  text: string;
  style?: StyleProp<ViewStyle>;
  /** 是否处于流式生成中，为 true 时末尾显示脉冲光标 */
  streaming?: boolean;
  /** 兼容 isStreaming 属性 */
  isStreaming?: boolean;
  /** 所属回合 ID（用于回合级已显影台账，杜绝穿插思考后上方旧文字重播流动动画） */
  turnId?: string;
  /** 正文块唯一键 */
  streamKey?: string;
  /** 流式正文全部淡入定格后的通知，用于延后展示操作按钮栏避免提前抢跑 */
  onSettled?: () => void;
  /** U7 对话字号倍率（1 = 标准） */
  fontScale?: number;
  /** 选中重置标识：改变时强制卸载原生选择器，快速取消选中 */
  selectionResetKey?: number;
  /** 允许覆盖原生可选中态（默认仅在流式结束后开启行内自由选择） */
  selectable?: boolean;
  /** 分享长图卡片模式：隐藏交互工具栏并禁用横向滚动条，确保表格/代码块全宽折行 */
  forShareCard?: boolean;
  /** 排版层级：default 用于主回复正文；secondary 用于思考过程与工具展开框（小一档、次级灰、克制标题） */
  variant?: 'default' | 'secondary';
}

type ProseBlockItem = Extract<BlockItem, { type: 'quote' | 'ul' | 'ol' | 'p' }>;

type RenderSection =
  | { kind: 'prose'; items: Array<{ block: ProseBlockItem; tailSpans?: TailFadeSpan[] }> }
  | { kind: 'block'; block: BlockItem; tailSpans?: TailFadeSpan[] };

function blockTextCharLength(block: BlockItem): number {
  switch (block.type) {
    case 'h1':
    case 'h2':
    case 'h3':
    case 'quote':
    case 'p':
      return block.text.length;
    case 'ul':
    case 'ol': {
      let sum = 0;
      for (const item of block.items) sum += item.length;
      return sum;
    }
    default:
      return 0;
  }
}

function groupBlocksForContinuousSelection(
  blocks: BlockItem[],
  tailSpans: readonly TailFadeSpan[],
): RenderSection[] {
  const blockSpans = new Array<TailFadeSpan[] | undefined>(blocks.length);
  if (tailSpans.length > 0) {
    let remaining: TailFadeSpan[] = tailSpans.slice();
    for (let i = blocks.length - 1; i >= 0 && remaining.length > 0; i -= 1) {
      const len = blockTextCharLength(blocks[i]!);
      if (len <= 0) break;
      const { slice, remaining: next } = sliceTailFadeSpansFromEnd(remaining, len);
      if (slice.length > 0) blockSpans[i] = slice;
      remaining = next;
    }
  }

  const sections: RenderSection[] = [];
  let currentProse: Array<{ block: ProseBlockItem; tailSpans?: TailFadeSpan[] }> = [];

  const flushProse = (): void => {
    if (currentProse.length > 0) {
      sections.push({ kind: 'prose', items: [...currentProse] });
      currentProse = [];
    }
  };

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    const spans = blockSpans[i];

    if (
      block.type === 'p' ||
      block.type === 'quote' ||
      block.type === 'ul' ||
      block.type === 'ol'
    ) {
      currentProse.push({ block, tailSpans: spans });
    } else {
      flushProse();
      sections.push({ kind: 'block', block, tailSpans: spans });
    }
  }
  flushProse();
  return sections;
}

function sameBlockItem(a: BlockItem, b: BlockItem): boolean {
  if (a === b) return true;
  if (a.type !== b.type) return false;
  switch (a.type) {
    case 'h1':
    case 'h2':
    case 'h3':
    case 'quote':
    case 'p':
      return a.text === (b as typeof a).text;
    case 'codeblock':
      return a.lang === (b as typeof a).lang && a.code === (b as typeof a).code;
    case 'image':
      return a.alt === (b as typeof a).alt && a.url === (b as typeof a).url;
    case 'hr':
      return true;
    case 'ul':
    case 'ol': {
      const bi = (b as typeof a).items;
      if (a.items.length !== bi.length) return false;
      for (let i = 0; i < a.items.length; i += 1) {
        if (a.items[i] !== bi[i]) return false;
      }
      return true;
    }
    case 'table': {
      const bt = b as typeof a;
      if (a.header.length !== bt.header.length || a.rows.length !== bt.rows.length) return false;
      for (let i = 0; i < a.header.length; i += 1) {
        if (a.header[i] !== bt.header[i]) return false;
      }
      for (let r = 0; r < a.rows.length; r += 1) {
        const ra = a.rows[r]!;
        const rb = bt.rows[r]!;
        if (ra.length !== rb.length) return false;
        for (let c = 0; c < ra.length; c += 1) {
          if (ra[c] !== rb[c]) return false;
        }
      }
      return true;
    }
  }
}

function areContinuousProsePropsEqual(
  prev: {
    items: Array<{ block: ProseBlockItem; tailSpans?: TailFadeSpan[] }>;
    selectionResetKey?: number;
    selectable?: boolean;
  },
  next: {
    items: Array<{ block: ProseBlockItem; tailSpans?: TailFadeSpan[] }>;
    selectionResetKey?: number;
    selectable?: boolean;
  },
): boolean {
  if (
    prev.selectable !== next.selectable ||
    prev.selectionResetKey !== next.selectionResetKey ||
    prev.items.length !== next.items.length
  ) {
    return false;
  }
  for (let i = 0; i < prev.items.length; i += 1) {
    const a = prev.items[i]!;
    const b = next.items[i]!;
    if (!sameTailFadeSpans(a.tailSpans, b.tailSpans)) return false;
    if (!sameBlockItem(a.block, b.block)) return false;
  }
  return true;
}

const ContinuousProseText = React.memo(function ContinuousProseText({
  items,
  selectable = false,
}: {
  items: Array<{ block: ProseBlockItem; tailSpans?: TailFadeSpan[] }>;
  selectionResetKey?: number;
  selectable?: boolean;
}): React.ReactElement {
  const { styles } = useMarkdownStyles();

  return (
    <View style={styles.proseContainer}>
      <Text selectable={selectable} style={styles.proseRootText}>
        {items.map((item, idx) => {
          const { block, tailSpans } = item;
          const isNotFirst = idx > 0;
          const leadingNewlines = isNotFirst ? '\n\n' : '';

          switch (block.type) {
            case 'quote':
              return (
                <Text key={idx}>
                  {leadingNewlines}
                  <Text style={styles.quoteBar}>▌ </Text>
                  <InlineTokenSpans
                    text={block.text}
                    baseStyle={styles.quoteText}
                    tailSpans={tailSpans}
                  />
                </Text>
              );
            case 'ul': {
              const liSpans = distributeListItemSpans(block.items, tailSpans);
              return (
                <Text key={idx}>
                  {leadingNewlines}
                  {block.items.map((li, lIdx) => (
                    <Text key={lIdx}>
                      {lIdx > 0 ? '\n' : ''}
                      <Text style={styles.bullet}>• </Text>
                      <InlineTokenSpans
                        text={li}
                        baseStyle={styles.paragraph}
                        tailSpans={liSpans ? liSpans[lIdx] : undefined}
                      />
                    </Text>
                  ))}
                </Text>
              );
            }
            case 'ol': {
              const liSpans = distributeListItemSpans(block.items, tailSpans);
              return (
                <Text key={idx}>
                  {leadingNewlines}
                  {block.items.map((li, lIdx) => (
                    <Text key={lIdx}>
                      {lIdx > 0 ? '\n' : ''}
                      <Text style={styles.orderNumber}>{`${lIdx + 1}. `}</Text>
                      <InlineTokenSpans
                        text={li}
                        baseStyle={styles.paragraph}
                        tailSpans={liSpans ? liSpans[lIdx] : undefined}
                      />
                    </Text>
                  ))}
                </Text>
              );
            }
            case 'p':
            default:
              return (
                <Text key={idx}>
                  {leadingNewlines}
                  <InlineTokenSpans
                    text={block.text}
                    baseStyle={styles.paragraph}
                    tailSpans={tailSpans}
                  />
                </Text>
              );
          }
        })}
      </Text>
    </View>
  );
}, areContinuousProsePropsEqual);

function areMarkdownBlockPropsEqual(
  prev: { block: BlockItem; tailSpans?: TailFadeSpan[]; fontScale?: number },
  next: { block: BlockItem; tailSpans?: TailFadeSpan[]; fontScale?: number },
): boolean {
  return (
    prev.fontScale === next.fontScale &&
    sameTailFadeSpans(prev.tailSpans, next.tailSpans) &&
    sameBlockItem(prev.block, next.block)
  );
}

const MarkdownBlock = React.memo(function MarkdownBlock({
  block,
  tailSpans,
  fontScale: _fontScale,
}: {
  block: BlockItem;
  tailSpans?: TailFadeSpan[];
  fontScale?: number;
}): React.ReactElement {
  const { styles } = useMarkdownStyles();
  switch (block.type) {
    case 'h1':
      return (
        <View style={styles.h1Wrap}>
          <InlineText text={block.text} baseStyle={styles.h1Text} tailSpans={tailSpans} />
        </View>
      );
    case 'h2':
      return (
        <View style={styles.h2Wrap}>
          <InlineText text={block.text} baseStyle={styles.h2Text} tailSpans={tailSpans} />
        </View>
      );
    case 'h3':
      return (
        <View style={styles.h3Wrap}>
          <InlineText text={block.text} baseStyle={styles.h3Text} tailSpans={tailSpans} />
        </View>
      );
    case 'codeblock':
      return <CodeBlockView lang={block.lang} code={block.code} />;
    case 'image':
      return <ImageView alt={block.alt} url={block.url} />;
    case 'table':
      return <TableView header={block.header} align={block.align} rows={block.rows} />;
    case 'quote':
      return (
        <View style={styles.quoteWrap}>
          <InlineText text={block.text} baseStyle={styles.quoteText} tailSpans={tailSpans} />
        </View>
      );
    case 'ul': {
      const liSpans = distributeListItemSpans(block.items, tailSpans);
      return (
        <View style={styles.listWrap}>
          {block.items.map((item, idx) => (
            <View key={idx} style={styles.listItem}>
              <Text style={styles.bullet}>•</Text>
              <View style={styles.listContent}>
                <InlineText
                  text={item}
                  baseStyle={styles.paragraph}
                  tailSpans={liSpans ? liSpans[idx] : undefined}
                />
              </View>
            </View>
          ))}
        </View>
      );
    }
    case 'ol': {
      const liSpans = distributeListItemSpans(block.items, tailSpans);
      return (
        <View style={styles.listWrap}>
          {block.items.map((item, idx) => (
            <View key={idx} style={styles.listItem}>
              <Text style={styles.orderNumber}>{idx + 1}.</Text>
              <View style={styles.listContent}>
                <InlineText
                  text={item}
                  baseStyle={styles.paragraph}
                  tailSpans={liSpans ? liSpans[idx] : undefined}
                />
              </View>
            </View>
          ))}
        </View>
      );
    }
    case 'hr':
      return <View style={styles.hr} />;
    case 'p':
    default:
      return (
        <View style={styles.pWrap}>
          <InlineText
            text={block.text}
            baseStyle={styles.paragraph}
            tailSpans={tailSpans}
          />
        </View>
      );
  }
}, areMarkdownBlockPropsEqual);

const EMPTY_TAIL_SPANS: TailFadeSpan[] = [];
const EMPTY_BLOCKS: BlockItem[] = [];

const StreamBlockFloatIn = React.memo(function StreamBlockFloatIn({
  animate,
  children,
}: {
  animate: boolean;
  children: React.ReactElement;
}): React.ReactElement {
  const shouldPlay = React.useRef(Boolean(animate)).current;
  const progress = React.useRef(new Animated.Value(shouldPlay ? 0 : 1)).current;

  React.useEffect(() => {
    if (!shouldPlay) return;
    const anim = Animated.timing(progress, {
      toValue: 1,
      duration: motion.duration.fast,
      easing: motion.easing.fluid,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [progress, shouldPlay]);

  if (!shouldPlay) return children;
  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [6, 0],
  });
  return (
    <Animated.View style={{ opacity: progress, transform: [{ translateY }] }}>
      {children}
    </Animated.View>
  );
});

const MarkdownSectionList = React.memo(function MarkdownSectionList({
  blocks,
  selectable,
  tailSpans = EMPTY_TAIL_SPANS,
  fontScale,
  selectionResetKey,
  animateNewBlocks = false,
}: {
  blocks: BlockItem[];
  selectable: boolean;
  tailSpans?: TailFadeSpan[];
  fontScale: number;
  selectionResetKey?: number;
  animateNewBlocks?: boolean;
}): React.ReactElement | null {
  const sections = React.useMemo(
    () => groupBlocksForContinuousSelection(blocks, tailSpans),
    [blocks, tailSpans],
  );
  // 记录此前已挂载的最大 section 索引：只让真正新追加在末尾的块播放一次浮现动画，
  // 杜绝思考穿插或 splitStableMarkdown 边界迁移导致上方旧正文/代码块重复播放入场动画。
  const seenSectionCountRef = React.useRef(sections.length);
  const prevSeenCount = seenSectionCountRef.current;
  React.useEffect(() => {
    if (sections.length > seenSectionCountRef.current) {
      seenSectionCountRef.current = sections.length;
    } else if (sections.length === 0) {
      seenSectionCountRef.current = 0;
    }
  }, [sections.length]);
  if (sections.length === 0) return null;
  return (
    <>
      {sections.map((section, idx) =>
        section.kind === 'prose' ? (
          <ContinuousProseText
            key={`prose-${idx}-${selectionResetKey ?? 0}`}
            items={section.items}
            selectable={selectable}
          />
        ) : (
          <StreamBlockFloatIn
            key={`block-${idx}-${section.block.type}`}
            animate={animateNewBlocks && idx >= prevSeenCount}
          >
            <MarkdownBlock
              block={section.block}
              tailSpans={section.tailSpans}
              fontScale={fontScale}
            />
          </StreamBlockFloatIn>
        ),
      )}
    </>
  );
});

function MarkdownViewImpl({
  text,
  style,
  streaming,
  isStreaming,
  turnId,
  streamKey,
  onSettled,
  fontScale = 1,
  selectionResetKey,
  selectable,
  forShareCard = false,
  variant = 'default',
}: MarkdownViewProps): React.ReactElement {
  const theme = useTheme();
  const baseStyles = useThemedStyles(createStyles);
  const variantStyles = React.useMemo(
    () => applyVariantStyles(baseStyles, variant, theme.palette),
    [baseStyles, variant, theme.palette],
  );
  const styles = React.useMemo(
    () => scaleStyles(variantStyles, fontScale),
    [variantStyles, fontScale],
  );
  const syntax = React.useMemo(() => syntaxStyles(theme.palette), [theme.palette]);
  const activeStreaming = Boolean(streaming || isStreaming);
  const streamMeta = React.useMemo(
    () => (turnId || streamKey || onSettled ? { turnId, streamKey, onSettled } : undefined),
    [onSettled, streamKey, turnId],
  );
  const { text: visibleText, flowing, tailSpans } = useFlowingText(
    text,
    activeStreaming,
    streamMeta,
  );
  // 始终保持 selectable 一致（对齐 CodeBlockView），避免流式收口瞬间切换
  // selectable: false -> true 触发 Android ReactTextView 原生重排抽搐。
  const allowSelection = selectable ?? true;

  // 单拓扑恒定切分：流式与终态始终沿同一条 splitStableMarkdown 切分规则，
  // 避免流式结束瞬间撤掉 split 引起全文重解析与块引用失效抖动。
  const split = React.useMemo(
    () => (visibleText.length > 200 ? splitStableMarkdown(visibleText) : null),
    [visibleText],
  );
  const stableText = split ? split.stable : '';
  const tailText = split ? split.tail : visibleText;
  const stableBlocks = React.useMemo(
    () => (stableText ? parseMarkdownBlocks(stableText) : EMPTY_BLOCKS),
    [stableText],
  );
  const tailBlocks = React.useMemo(
    () => (tailText ? parseMarkdownBlocks(tailText) : EMPTY_BLOCKS),
    [tailText],
  );
  const blocks = React.useMemo(() => {
    if (stableBlocks.length === 0) return tailBlocks;
    if (tailBlocks.length === 0) return stableBlocks;
    return [...stableBlocks, ...tailBlocks];
  }, [stableBlocks, tailBlocks]);
  const secondary = variant === 'secondary';
  const textColor = secondary ? theme.palette.textDim : theme.palette.text;
  // 关键：Provider value 不能每帧新建，否则内部消费方全部重渲染。
  const markdownContext = React.useMemo(
    () => ({ styles, syntax, forShareCard, secondary, textColor }),
    [styles, syntax, forShareCard, secondary, textColor],
  );

  return (
    <MarkdownStylesContext.Provider value={markdownContext}>
      <View style={[styles.root, style]}>
        <MarkdownSectionList
          blocks={blocks}
          selectable={allowSelection}
          tailSpans={tailSpans}
          fontScale={fontScale}
          selectionResetKey={selectionResetKey}
          animateNewBlocks={flowing}
        />
      </View>
    </MarkdownStylesContext.Provider>
  );
}

export const MarkdownView = React.memo(MarkdownViewImpl);

const createStyles = ({ palette: c, semantic: s }: Theme) =>
  StyleSheet.create({
  root: { gap: space.sm, paddingBottom: 2 },
  proseContainer: {
    marginVertical: 0,
    paddingTop: 1,
    paddingBottom: 4,
  },
  proseRootText: {
    color: c.text,
  },
  quoteBar: {
    color: c.borderStrong,
    fontWeight: '700',
  },
  bold: { fontWeight: '700', color: c.text },
  italic: { fontStyle: 'italic', color: c.text },
  strike: { textDecorationLine: 'line-through', color: c.textFaint },
  inlineCode: {
    fontFamily: font.mono,
    fontSize: 13,
    color: c.text,
    backgroundColor: s.codeInline,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    borderRadius: 4,
    paddingHorizontal: 5,
  },
  inlineCodeLink: {
    color: s.link,
    textDecorationLine: 'underline',
  },
  link: {
    color: s.link,
    textDecorationLine: 'underline',
  },
  cursorText: {
    fontFamily: font.mono,
    color: c.blue,
    fontSize: 14,
    lineHeight: 22,
    fontWeight: '700',
  },
  trailingCursorWrap: {
    paddingVertical: 2,
  },
  h1Wrap: { marginTop: 6, marginBottom: 2 },
  h1Text: { fontSize: 21, lineHeight: 30, fontWeight: '700', color: c.text },
  h2Wrap: { marginTop: 5, marginBottom: 2 },
  h2Text: { fontSize: 19, lineHeight: 28, fontWeight: '700', color: c.text },
  h3Wrap: { marginTop: 4, marginBottom: 1 },
  h3Text: { fontSize: 17, lineHeight: 24, fontWeight: '600', color: c.text },
  pWrap: { marginVertical: 1, paddingBottom: 4 },
  paragraph: {
    fontSize: 14,
    lineHeight: 22,
    color: c.text,
  },
  quoteWrap: {
    borderLeftWidth: 3,
    borderLeftColor: c.borderStrong,
    backgroundColor: c.bgElevated,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginVertical: 4,
  },
  quoteText: {
    fontSize: 14,
    lineHeight: 22,
    color: c.textDim,
    fontStyle: 'italic',
  },
  listWrap: { marginVertical: 2, gap: 4 },
  listItem: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  listContent: { flex: 1 },
  bullet: { color: c.blue, fontSize: 15, lineHeight: 22 },
  orderNumber: { color: c.textFaint, fontSize: 13, lineHeight: 22, minWidth: 18 },
  hr: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: c.borderStrong,
    marginVertical: 6,
  },
  /* 代码块 */
  codeBlockWrap: {
    backgroundColor: s.codeBlock,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    marginVertical: 4,
    overflow: 'hidden',
  },
  codeBlockHeader: {
    backgroundColor: c.glassStrong,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: c.border,
  },
  codeHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  codeHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  codeBlockLang: {
    fontFamily: font.mono,
    fontSize: 11,
    color: c.textFaint,
    fontWeight: '600',
    letterSpacing: 0.5,
  },
  codeMetaText: {
    fontFamily: font.mono,
    fontSize: 10.5,
    color: c.textFaint,
  },
  codeMiniBtn: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: radius.sm,
    backgroundColor: c.glass,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    minHeight: 22,
    justifyContent: 'center',
    alignItems: 'center',
  },
  codeMiniBtnActive: {
    backgroundColor: c.blueSoft,
    borderColor: c.blue,
  },
  codeMiniText: {
    fontSize: 10.5,
    color: c.textDim,
    fontWeight: '500',
  },
  codeMiniTextActive: {
    color: c.blue,
    fontWeight: '600',
  },
  codeCopyBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.sm,
    backgroundColor: c.glass,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
  },
  codeCopyBtnCopied: {
    backgroundColor: c.okSoft,
  },
  codeCopyBtnPressed: {
    opacity: 0.7,
  },
  codeCopyText: {
    fontFamily: font.mono,
    fontSize: 11,
    color: c.textDim,
  },
  codeCopyTextCopied: {
    color: c.ok,
    fontWeight: '600',
  },
  codeScroll: { padding: 10 },
  codeLinesCol: { gap: 1 },
  codeLinesWrap: { gap: 2, width: '100%' },
  codeLineRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  codeLineNumBtn: {
    paddingRight: 8,
    paddingVertical: 0.5,
    alignItems: 'flex-end',
  },
  codeLineNumBtnCopied: {
    backgroundColor: c.okSoft,
    borderRadius: radius.xs,
  },
  codeLineNumText: {
    fontFamily: font.mono,
    fontSize: 10.5,
    lineHeight: 17,
    color: c.textFaint,
    opacity: 0.72,
  },
  codeLineNumTextCopied: {
    color: c.ok,
    opacity: 1,
    fontWeight: '700',
  },
  codeBlockText: {
    fontFamily: font.mono,
    fontSize: 11.5,
    lineHeight: 17,
    color: c.codeText,
  },
  codeLineTextWrap: {
    flex: 1,
    flexShrink: 1,
  },
  codeBlockTextShare: {
    flexShrink: 1,
  },
  codeScrollHintRow: {
    paddingHorizontal: 10,
    paddingBottom: 6,
    alignItems: 'flex-end',
  },
  codeScrollHint: {
    color: c.textFaint,
    fontSize: 10,
  },
  codeModalRoot: {
    flex: 1,
    backgroundColor: c.bg,
    paddingTop: topInset,
  },
  codeModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: c.border,
  },
  codeModalCloseBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: c.glassStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  codeModalTitle: {
    color: c.text,
    fontSize: 14,
    fontWeight: '700',
    fontFamily: font.mono,
  },
  codeModalSub: {
    color: c.textFaint,
    fontSize: 11,
  },
  codeModalBody: {
    padding: space.md,
  },
  /* 图片 */
  imageCard: {
    marginVertical: 6,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    backgroundColor: c.bgElevated,
    overflow: 'hidden',
  },
  image: {
    width: '100%',
    height: 220,
    backgroundColor: 'transparent',
  },
  imageSecondary: {
    height: 150,
  },
  imageCompactFallback: {
    fontSize: 11.5,
    lineHeight: 17,
    color: c.textFaint,
    fontStyle: 'italic',
    marginVertical: 2,
  },
  imageFallback: {
    padding: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: c.bgElevated,
  },
  imageFallbackIcon: {
    fontSize: 28,
    marginBottom: 6,
    opacity: 0.6,
  },
  imageFallbackText: {
    fontSize: 13,
    color: c.textDim,
    fontWeight: '500',
  },
  imageFallbackSub: {
    fontSize: 11,
    color: c.textFaint,
    marginTop: 2,
    fontFamily: font.mono,
  },
  imageCaptionWrap: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: c.bgElevated,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: c.border,
  },
  imageCaption: {
    fontSize: 12,
    color: c.textDim,
    fontStyle: 'italic',
  },
  /* 表格 */
  tableCardContainer: {
    marginVertical: 8,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.borderStrong,
    backgroundColor: c.bgElevated,
    overflow: 'hidden',
  },
  tableTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: c.glassStrong,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: c.border,
  },
  tableTopTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  tableTopTitle: {
    color: c.text,
    fontSize: 13,
    fontWeight: '700',
  },
  tableTopActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  tableIconBtn: {
    padding: 4,
    borderRadius: radius.xs,
  },
  tableIconBtnPressed: {
    opacity: 0.5,
  },
  tableScrollContent: {
    paddingBottom: 2,
  },
  tableGrid: {
    alignSelf: 'flex-start',
    backgroundColor: c.bgElevated,
    borderRadius: radius.sm,
    overflow: 'hidden',
  },
  tableCellPressed: {
    backgroundColor: c.blueSoft,
  },
  tableRulerTrack: {
    height: 2,
    backgroundColor: c.glassStrong,
  },
  tableRulerThumb: {
    height: 2,
    backgroundColor: c.blue,
  },
  tableGridShare: {
    alignSelf: 'stretch',
    width: '100%',
  },
  tableHeaderBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
    paddingVertical: 5,
    backgroundColor: c.glassStrong,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: c.border,
  },
  tableCountText: {
    color: c.textFaint,
    fontSize: 10.5,
    fontWeight: '500',
  },
  tableExpandBtn: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radius.xs,
    backgroundColor: c.blueSoft,
  },
  tableExpandText: {
    color: c.blue,
    fontSize: 10.5,
    fontWeight: '600',
  },
  tableWrap: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.borderStrong,
    borderRadius: radius.sm,
    overflow: 'hidden',
    marginVertical: 4,
  },
  tableWrapWide: { borderRadius: radius.sm },
  tableRow: {
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: c.border,
  },
  tableRowShare: {
    width: '100%',
  },
  tableHeaderRow: {
    backgroundColor: c.glassStrong,
    borderTopWidth: 0,
  },
  tableRowStripe: {
    backgroundColor: c.bgElevated,
  },
  tableCell: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: c.border,
  },
  tableCellWide: {
    minWidth: 100,
  },
  tableCellShareNarrow: {
    paddingHorizontal: 6,
    paddingVertical: 6,
  },
  tableCellFirst: { borderLeftWidth: 0 },
  tableHeaderText: { color: c.text, fontSize: 12, fontWeight: '500', lineHeight: 18 },
  tableCellText: { color: c.textDim, fontSize: 12, lineHeight: 18 },
});

/**
 * 次级排版变体（参考 dsh-Go MarkdownBody secondary 模式）：
 * 用于思考过程展开框与工具详情里的 Markdown 文档，字号小一档、文字降为次级灰、
 * 标题克制且段落更紧凑，完整保留加粗/列表/行内代码/代码块/表格能力而不抢正文视觉重心。
 */
function applyVariantStyles(
  base: MarkdownStyles,
  variant: 'default' | 'secondary',
  c: Palette,
): MarkdownStyles {
  if (variant !== 'secondary') return base;
  return {
    ...base,
    root: { gap: 4, paddingBottom: 2 },
    proseContainer: { marginVertical: 0, paddingTop: 1, paddingBottom: 4 },
    proseRootText: { color: c.textDim },
    bold: { fontWeight: '700', color: c.textDim },
    italic: { fontStyle: 'italic', color: c.textDim },
    inlineCode: {
      ...(StyleSheet.flatten(base.inlineCode) as TextStyle),
      fontSize: 11.5,
      color: c.textDim,
    },
    h1Wrap: { marginTop: 4, marginBottom: 1 },
    h1Text: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: c.textDim },
    h2Wrap: { marginTop: 3, marginBottom: 1 },
    h2Text: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: c.textDim },
    h3Wrap: { marginTop: 2, marginBottom: 1 },
    h3Text: { fontSize: 13, lineHeight: 19, fontWeight: '600', color: c.textDim },
    pWrap: { marginVertical: 0, paddingBottom: 2 },
    paragraph: { fontSize: 12.5, lineHeight: 19, color: c.textDim },
    quoteWrap: {
      ...(StyleSheet.flatten(base.quoteWrap) as ViewStyle),
      paddingHorizontal: 10,
      paddingVertical: 4,
      marginVertical: 2,
    },
    quoteText: { fontSize: 12, lineHeight: 18, color: c.textFaint, fontStyle: 'italic' },
    listWrap: { marginVertical: 1, gap: 2 },
    bullet: { color: c.textFaint, fontSize: 13, lineHeight: 19 },
    orderNumber: { color: c.textFaint, fontSize: 11.5, lineHeight: 19, minWidth: 16 },
    hr: {
      ...(StyleSheet.flatten(base.hr) as ViewStyle),
      marginVertical: 4,
    },
    codeBlockWrap: {
      ...(StyleSheet.flatten(base.codeBlockWrap) as ViewStyle),
      marginVertical: 2,
    },
    codeBlockHeader: {
      ...(StyleSheet.flatten(base.codeBlockHeader) as ViewStyle),
      paddingHorizontal: 10,
      paddingVertical: 4,
    },
  } as unknown as MarkdownStyles;
}

/**
 * U7 字号档：按当前主题重建一次基础样式，再按倍率复制 fontSize/lineHeight。
 * 结果通过 MarkdownStylesContext 下发，memo 子组件靠 context 更新重渲染；
 * 不再使用模块级可变 styles，避免主题和字号互相覆盖。
 */
function scaleStyles(base: MarkdownStyles, scale: number): MarkdownStyles {
  if (scale <= 1) return base;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(base) as Array<keyof MarkdownStyles>) {
    const flat = StyleSheet.flatten(base[key]) as TextStyle | undefined;
    out[key] =
      flat && (flat.fontSize !== undefined || flat.lineHeight !== undefined)
        ? {
            ...flat,
            ...(flat.fontSize !== undefined ? { fontSize: flat.fontSize * scale } : {}),
            ...(flat.lineHeight !== undefined ? { lineHeight: flat.lineHeight * scale } : {}),
          }
        : base[key];
  }
  return out as MarkdownStyles;
}
