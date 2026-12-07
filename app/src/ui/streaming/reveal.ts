/**
 * 流式正文的显示节流与前沿墨尖渐变（纯逻辑，便于单测）。
 *
 * 设计原则（参考 Antigravity / Claude 沉稳顺滑的流式正文）：
 * - 速度阻尼 + 亚字符浮点累加：避免 `Math.ceil` 在 60fps 下强行每帧 >=1 字（60 字/秒过急），
 *   也避免按大块整行弹出，实现连贯、从容、无突发卡顿的 60fps 流动；
 * - 3 段轻柔墨尖渐隐：仅在正在生长的末尾 8~10 字做透明度渐变，不使用生硬 `▍` 光标，
 *   零额外宽度、零中文换行抖动；
 * - 回合级已显影台账：即使中途穿插思考/工具块、引擎切换 blockId 或回合完成重排，
 *   已经显影过的正文绝不重播流动动画。
 */
/** 词组级柔光涌现的墨尖淡入周期（毫秒）：420ms cubic-out 消除生硬打字机感 */
export const FLUID_INK_FADE_DURATION_MS = 420;

export interface RevealOptions {
  /** 目标视觉滞后（毫秒），越小追得越快 */
  targetLagMs?: number;
  /** 积压超过此值直接跳到尾部附近 */
  jumpBacklog?: number;
  /** 跳跃后保留的尾部字符数，保持一点流动感 */
  jumpTail?: number;
}

export function nextRevealLength(
  revealed: number,
  targetLength: number,
  elapsedMs: number,
  options: RevealOptions = {},
): number {
  const current = Math.max(0, Math.min(revealed, targetLength));
  if (targetLength <= current) return targetLength; // replace/缩短：立即对齐
  const backlog = targetLength - current;
  const jumpBacklog = options.jumpBacklog ?? 3600;
  const jumpTail = options.jumpTail ?? 220;
  if (backlog > jumpBacklog) {
    return Math.max(current, targetLength - jumpTail);
  }
  const lag = Math.max(80, options.targetLagMs ?? 320);
  const dt = Math.max(1, Math.min(50, elapsedMs));
  const step = Math.max(1, Math.ceil((backlog * dt) / lag));
  // 小积压时不让单帧一次吞掉全部残余（>=2 字符至少分帧流出），保证连续流动性
  const maxStep = backlog >= 2 ? Math.max(1, Math.ceil(backlog * 0.45)) : 1;
  const capped = Math.max(1, Math.min(step, maxStep));
  return Math.min(targetLength, current + capped);
}

export interface VelocityRevealState {
  /** 亚字符浮点游标（展示时向下取整并做代理对/Markdown 边界保护） */
  cursor: number;
  /** 当前平滑后的显影速率（字符/秒） */
  velocity: number;
}

export interface VelocityRevealOptions {
  /** 视觉缓冲滞后（秒），越大越从容 */
  lagSec?: number;
  /** 最低巡航速率（字符/秒），保证小积压时平稳推进不卡顿 */
  minRate?: number;
  /** 常规上限速率（字符/秒） */
  maxRate?: number;
  /** 速度惯性时间常数（秒），吸收网络突发与停顿 */
  smoothingSec?: number;
  /** 超大积压安全阀：超过后直接跳至尾部附近 */
  jumpBacklog?: number;
  /** 跳跃后保留的尾部字符数 */
  jumpTail?: number;
  /** 可选：原文用于句末标点轻呼吸微缓节拍（仅小积压生效，大积压自动取消避免拖沓） */
  sourceText?: string;
}

const CADENCE_PAUSE_RE = /[。！？.!?\n]/;

export function stepVelocityReveal(
  state: VelocityRevealState,
  targetLength: number,
  elapsedMs: number,
  options: VelocityRevealOptions = {},
): VelocityRevealState {
  const current = Math.max(0, Math.min(state.cursor, targetLength));
  if (targetLength <= current) {
    return { cursor: targetLength, velocity: 0 };
  }

  const backlog = targetLength - current;
  const jumpBacklog = options.jumpBacklog ?? 4000;
  const jumpTail = options.jumpTail ?? 220;
  const minRate = Math.max(12, options.minRate ?? 48);
  const maxRate = Math.max(minRate, options.maxRate ?? 460);
  const lagSec = Math.max(0.12, options.lagSec ?? 0.30);
  const smoothingSec = Math.max(0.05, options.smoothingSec ?? 0.14);

  if (backlog > jumpBacklog) {
    const jumped = Math.max(current, targetLength - jumpTail);
    return { cursor: jumped, velocity: Math.min(maxRate, Math.max(minRate, jumpTail / lagSec)) };
  }

  const dtSec = Math.max(0.004, Math.min(0.05, elapsedMs / 1000));
  let desiredRate = Math.max(minRate, Math.min(maxRate, backlog / lagSec));
  if (options.sourceText && backlog < 160) {
    const charIdx = Math.max(0, Math.floor(current) - 1);
    const prevCh = options.sourceText[charIdx];
    if (prevCh && CADENCE_PAUSE_RE.test(prevCh)) {
      desiredRate = Math.max(minRate * 0.78, desiredRate * 0.8);
    }
  }
  const blend = Math.min(1, dtSec / smoothingSec);
  // 首帧从柔和巡航速度起步，避免首包突发 80~300 字时瞬间猛冲
  const nextVelocity =
    state.velocity > 0
      ? state.velocity + (desiredRate - state.velocity) * blend
      : Math.min(desiredRate, minRate * 1.2);

  const rawCursor = current + nextVelocity * dtSec;
  const nextCursor = targetLength - rawCursor <= 0.05 ? targetLength : Math.min(targetLength, rawCursor);
  return {
    cursor: nextCursor,
    velocity: nextCursor >= targetLength ? 0 : nextVelocity,
  };
}

/** UTF-16 切片不能切开 emoji/代理对；返回安全的 slice 下标 */
export function safeRevealIndex(text: string, index: number): number {
  let end = Math.max(0, Math.min(index, text.length));
  if (end > 0 && end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return end;
}

const TRAILING_MD_PUNCT = /[*_`~[]/;

/**
 * 在流式切片头部避开孤立的半截 Markdown 行内标记（如 `*` / `**` / `` ` ``），
 * 减少「先闪出纯文本星号、下一帧再变粗体/行内代码」的视觉抖动。
 * 若回退会令可见长度停滞，则直接向前越过标记保证持续推进。
 */
export function safeMarkdownRevealIndex(
  text: string,
  candidateIndex: number,
  prevIndex = 0,
): number {
  let end = safeRevealIndex(text, candidateIndex);
  if (end >= text.length || end <= prevIndex) return end;

  let trimmed = end;
  let guard = 0;
  while (trimmed > prevIndex && guard < 3 && TRAILING_MD_PUNCT.test(text[trimmed - 1] ?? '')) {
    trimmed -= 1;
    guard += 1;
  }
  if (trimmed > prevIndex) {
    return safeRevealIndex(text, trimmed);
  }
  return end;
}

const ASCII_WORD_CHAR = /[A-Za-z0-9_'-]/;

/**
 * 词组级流体推进切片（消除逐字机械打字机感）：
 * - 当积压充足时每次至少放出 3~5 字的语义小块；
 * - 遇到英文/数字单词中间时，优先补齐到当前完整词尾（最多向前看 12 字符），避免半个英文单词跳帧；
 * - 保留半截 Markdown 行内标记与 UTF-16 代理对安全保护。
 */
export function snapPhraseRevealIndex(
  text: string,
  candidateIndex: number,
  prevIndex = 0,
): number {
  const total = text.length;
  if (candidateIndex >= total) return total;
  const backlog = total - prevIndex;
  // 积压充足时保证最小词组步长（>= 3 字符），避免 1 字 1 帧的打字机节奏
  const minPhraseStep = backlog >= 10 ? 4 : backlog >= 5 ? 3 : 2;
  let target = Math.max(candidateIndex, Math.min(total, prevIndex + minPhraseStep));

  // 若落在英文/数字单词中间，向前补齐完整词尾（最多 12 字）
  if (
    target < total &&
    target > prevIndex &&
    ASCII_WORD_CHAR.test(text[target - 1] ?? '') &&
    ASCII_WORD_CHAR.test(text[target] ?? '')
  ) {
    let probe = target;
    let steps = 0;
    while (probe < total && steps < 12 && ASCII_WORD_CHAR.test(text[probe] ?? '')) {
      probe += 1;
      steps += 1;
    }
    if (probe < total && (text[probe] === ' ' || text[probe] === ',' || text[probe] === '.')) {
      probe += 1;
    }
    target = probe;
  }

  return safeMarkdownRevealIndex(text, target, prevIndex);
}

export interface FlowingTailSegments {
  /** 100% 实色正文 */
  body: string;
  /** 近前沿柔过渡（约 76% 不透明度） */
  mid: string;
  /** 中前沿渐隐（约 48% 不透明度） */
  soft: string;
  /** 墨尖最前沿（约 22% 不透明度） */
  tip: string;
}

/**
 * 将正在流式生长的末段拆分为「实色主体 + 3 段轻柔墨尖渐隐」，
 * 保证切点绝不拆开 UTF-16 代理对（emoji）。
 */
export function splitFlowingTail(text: string, fadeCount: number): FlowingTailSegments {
  const count = Math.min(text.length, Math.max(0, Math.floor(fadeCount)));
  if (count <= 0 || text.length === 0) {
    return { body: text, mid: '', soft: '', tip: '' };
  }

  const tailStart = safeRevealIndex(text, text.length - count);
  const tailLen = text.length - tailStart;
  if (tailLen <= 0) {
    return { body: text, mid: '', soft: '', tip: '' };
  }

  const tipChars = Math.max(1, Math.round(tailLen * 0.24));
  const softChars = tailLen >= 3 ? Math.max(1, Math.round(tailLen * 0.34)) : 0;

  const tipStart = Math.max(tailStart, safeRevealIndex(text, text.length - tipChars));
  const softStart =
    softChars > 0
      ? Math.max(tailStart, Math.min(tipStart, safeRevealIndex(text, tipStart - softChars)))
      : tipStart;

  return {
    body: text.slice(0, tailStart),
    mid: text.slice(tailStart, softStart),
    soft: text.slice(softStart, tipStart),
    tip: text.slice(tipStart),
  };
}

/** 为十六进制或 rgb/rgba 颜色叠加透明度，用于 Android 原生 ForegroundColorSpan 渐隐 */
export function withColorAlpha(color: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  const a = Number(clamped.toFixed(3));
  const raw = color.trim();

  if (raw.startsWith('#')) {
    const hex = raw.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0]! + hex[0]!, 16);
      const g = parseInt(hex[1]! + hex[1]!, 16);
      const b = parseInt(hex[2]! + hex[2]!, 16);
      return `rgba(${r}, ${g}, ${b}, ${a})`;
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const baseAlpha = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return `rgba(${r}, ${g}, ${b}, ${Number((baseAlpha * a).toFixed(3))})`;
    }
  }

  const rgbMatch = raw.match(
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/i,
  );
  if (rgbMatch) {
    const r = Math.round(Number(rgbMatch[1]));
    const g = Math.round(Number(rgbMatch[2]));
    const b = Math.round(Number(rgbMatch[3]));
    const baseAlpha = rgbMatch[4] !== undefined ? Number(rgbMatch[4]) : 1;
    return `rgba(${r}, ${g}, ${b}, ${Number((baseAlpha * a).toFixed(3))})`;
  }

  return raw;
}

/* ------------------------------------------------------------------ *
 * 回合级已显影台账：杜绝「穿插思考/工具、blockId 切换或回合收口」
 * 导致上方已经显示过的正文重复播放流动动画。
 * ------------------------------------------------------------------ */

interface TurnRevealEntry {
  byBlock: Map<string, number>;
  settled: string[];
}

const MAX_TRACKED_TURNS = 24;
const MAX_SETTLED_PER_TURN = 16;
const turnRevealLedger = new Map<string, TurnRevealEntry>();

function touchTurnEntry(turnId: string): TurnRevealEntry {
  let entry = turnRevealLedger.get(turnId);
  if (entry) {
    turnRevealLedger.delete(turnId);
    turnRevealLedger.set(turnId, entry);
    return entry;
  }
  entry = { byBlock: new Map(), settled: [] };
  turnRevealLedger.set(turnId, entry);
  if (turnRevealLedger.size > MAX_TRACKED_TURNS) {
    const oldest = turnRevealLedger.keys().next().value;
    if (oldest !== undefined) turnRevealLedger.delete(oldest);
  }
  return entry;
}

/**
 * 查询当前正文块在本回合内已显影过的字符长度；
 * 未命中返回 `null`。即使 `blockId` 在流式与终态之间改名（如 `live:` → `msg:`），
 * 也能通过同回合前缀匹配接续已显示长度，绝不从头重播。
 */
export function lookupRevealedLength(
  turnId: string | undefined,
  streamKey: string | undefined,
  target: string,
): number | null {
  if (!turnId || target.length === 0) return null;
  const entry = turnRevealLedger.get(turnId);
  if (!entry) return null;

  if (streamKey) {
    const exact = entry.byBlock.get(streamKey);
    if (exact !== undefined) {
      return Math.min(target.length, exact);
    }
  }

  let best = -1;
  for (const prev of entry.settled) {
    if (prev.length < 4) continue;
    if (target === prev || target.startsWith(prev)) {
      if (prev.length > best) best = prev.length;
    }
  }
  return best >= 0 ? Math.min(target.length, best) : null;
}

export function recordRevealedText(
  turnId: string | undefined,
  streamKey: string | undefined,
  visibleText: string,
): void {
  if (!turnId || visibleText.length === 0) return;
  const entry = touchTurnEntry(turnId);
  if (streamKey) {
    const prev = entry.byBlock.get(streamKey) ?? 0;
    if (visibleText.length > prev) {
      entry.byBlock.set(streamKey, visibleText.length);
    }
  }

  // 合并同前缀文本，保持每个正文块仅占 1 个槽位
  for (let i = 0; i < entry.settled.length; i += 1) {
    const existing = entry.settled[i]!;
    if (existing === visibleText) return;
    if (visibleText.startsWith(existing)) {
      entry.settled[i] = visibleText;
      return;
    }
    if (existing.startsWith(visibleText)) {
      return;
    }
  }
  entry.settled.push(visibleText);
  if (entry.settled.length > MAX_SETTLED_PER_TURN) {
    entry.settled.shift();
  }
}

export function clearRevealedLedgerForTest(): void {
  turnRevealLedger.clear();
}

/* ------------------------------------------------------------------ *
 * Antigravity 式原地柔光淡入（Chunk Opacity Bloom）：
 * - 不使用人为滞后的逐字打字机队列，正文按模型真实节奏原地就位；
 * - 刚到达的词句在原地以 360ms 缓出透明度（0.06 → 1.0）轻柔浮现；
 * - 偶发大块网络突发自动拆成柔和微错峰（<=180ms）光波扫过，不整段硬闪。
 * ------------------------------------------------------------------ */

export const CHUNK_FADE_DURATION_MS = 320;
const BURST_SLICE_CHARS = 12;
const BURST_STAGGER_STEP_MS = 36;
const BURST_MAX_STAGGER_MS = 180;

export interface ChunkFadeEntry {
  /** 该 chunk 在 target 中的结束下标（不含） */
  end: number;
  /** 该 chunk 开始淡入的时间戳（ms） */
  bornAt: number;
}

export interface TailFadeSpan {
  /** 该片段覆盖的字符数（UTF-16 长度） */
  length: number;
  /** 当前不透明度（0.06 .. 1） */
  alpha: number;
}

export function appendFadeChunks(
  existing: readonly ChunkFadeEntry[],
  prevEnd: number,
  nextEnd: number,
  now: number,
): ChunkFadeEntry[] {
  if (nextEnd <= prevEnd) return existing.slice();
  const delta = nextEnd - prevEnd;
  const out = existing.slice();

  if (delta <= BURST_SLICE_CHARS + 2) {
    const last = out[out.length - 1];
    if (last && Math.abs(now - last.bornAt) < 22 && nextEnd - prevEnd <= 6) {
      out[out.length - 1] = { end: nextEnd, bornAt: last.bornAt };
    } else {
      out.push({ end: nextEnd, bornAt: now });
    }
    return out;
  }

  // 单次大块突发拆分为柔和微错峰光波，既不滞后也不整段硬弹
  const sliceCount = Math.min(6, Math.max(2, Math.ceil(delta / BURST_SLICE_CHARS)));
  const stepChars = Math.ceil(delta / sliceCount);
  const stepMs =
    sliceCount > 1
      ? Math.min(BURST_STAGGER_STEP_MS, Math.floor(BURST_MAX_STAGGER_MS / (sliceCount - 1)))
      : 0;

  let cursor = prevEnd;
  for (let i = 0; i < sliceCount && cursor < nextEnd; i += 1) {
    const end = i === sliceCount - 1 ? nextEnd : Math.min(nextEnd, cursor + stepChars);
    out.push({ end, bornAt: now + i * stepMs });
    cursor = end;
  }
  return out;
}

export function computeTailFadeSpans(
  chunks: readonly ChunkFadeEntry[],
  solidEnd: number,
  targetLength: number,
  now: number,
  durationMs = CHUNK_FADE_DURATION_MS,
): {
  solidEnd: number;
  chunks: ChunkFadeEntry[];
  tailSpans: TailFadeSpan[];
} {
  let nextSolid = Math.max(0, Math.min(solidEnd, targetLength));
  const activeChunks: ChunkFadeEntry[] = [];
  const tailSpans: TailFadeSpan[] = [];

  for (const chunk of chunks) {
    const clampedEnd = Math.min(targetLength, chunk.end);
    if (clampedEnd <= nextSolid) continue;

    const age = now - chunk.bornAt;
    if (age >= durationMs) {
      if (activeChunks.length === 0) {
        nextSolid = clampedEnd;
        continue;
      }
      // 前方还有未完成 chunk 时保持顺序完整
      activeChunks.push({ end: clampedEnd, bornAt: chunk.bornAt });
      const prevEnd = activeChunks.length === 1 ? nextSolid : activeChunks[activeChunks.length - 2]!.end;
      const len = clampedEnd - prevEnd;
      if (len > 0) tailSpans.push({ length: len, alpha: 1 });
      continue;
    }

    const prevEnd = activeChunks.length === 0 ? nextSolid : activeChunks[activeChunks.length - 1]!.end;
    const len = clampedEnd - prevEnd;
    if (len <= 0) continue;

    activeChunks.push({ end: clampedEnd, bornAt: chunk.bornAt });
    const p = Math.max(0, Math.min(1, age / durationMs));
    // cubic-out 柔光淡入：从 0.06 轻柔浮现至 1.0
    const eased = 1 - Math.pow(1 - p, 3);
    const alpha = Number((0.06 + eased * 0.94).toFixed(2));
    const prevSpan = tailSpans[tailSpans.length - 1];
    if (prevSpan && Math.abs(prevSpan.alpha - alpha) < 0.02) {
      prevSpan.length += len;
    } else {
      tailSpans.push({ length: len, alpha });
    }
  }

  return { solidEnd: nextSolid, chunks: activeChunks, tailSpans };
}

/**
 * 从末尾消耗 `charCount` 个字符对应的淡入 span（用于跨 Markdown 块与行内 token 无缝衔接）。
 */
export function sliceTailFadeSpansFromEnd(
  spans: readonly TailFadeSpan[],
  charCount: number,
): {
  slice: TailFadeSpan[];
  remaining: TailFadeSpan[];
} {
  if (spans.length === 0 || charCount <= 0) {
    return { slice: [], remaining: spans.slice() };
  }
  const takenRev: TailFadeSpan[] = [];
  const rem = spans.map((s) => ({ ...s }));
  let need = charCount;

  while (rem.length > 0 && need > 0) {
    const last = rem[rem.length - 1]!;
    if (last.length <= need) {
      takenRev.push(rem.pop()!);
      need -= last.length;
    } else {
      takenRev.push({ length: need, alpha: last.alpha });
      last.length -= need;
      need = 0;
    }
  }

  takenRev.reverse();
  return { slice: takenRev, remaining: rem };
}

export function sameTailFadeSpans(
  a: readonly TailFadeSpan[] | undefined,
  b: readonly TailFadeSpan[] | undefined,
): boolean {
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB) return false;
  for (let i = 0; i < lenA; i += 1) {
    if (a![i]!.length !== b![i]!.length || a![i]!.alpha !== b![i]!.alpha) return false;
  }
  return true;
}

