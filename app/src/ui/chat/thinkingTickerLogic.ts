/**
 * 借鉴 dsh-Go (`stream_pacer.dart` & `thinking_pill.dart`) 的流式思考节拍与粘性窗口纯逻辑。
 * 零 react-native 依赖，供 ThinkingFluidWindow 与 Node 单元测试共用。
 */

/** 实时窗口行数（3 行恒高，流式期间列表高度不跳动） */
export const THINKING_TICKER_ROWS = 3;

/** 尾部最多参与排版的字符数（默认截断阈值） */
export const THINKING_TICKER_MAX_CHARS = 2000;

/** 实时 top-anchored 窗口的 O(1) 滑动软上限：即便 20000 字长思考也只排版最近一段，保证 Android 60fps 零掉帧 */
export const THINKING_LIVE_SOFT_MAX_CHARS = 720;

/** 超过上限后的粘性截断步长：每累计 240 字并在换行处对齐截断，避免长思考每字重折行 */
export const THINKING_FLUID_CUT_STEP = 240;

const BLANK_LINE_RUN = /\n[ \t]*(\n[ \t]*)+/g;

/**
 * 流式字符节拍器（移植自 dsh-Go `StreamPacer`）：
 * 把分块突发的 SSE 文本平滑化为连续匀速字符流，跟随真实到达速率，
 * 并在积压偏大时自动提速将视觉滞后控制在 `maxLag` 以内。
 */
export class StreamPacer {
  /** 允许落后真实到达文本的最大视觉滞后（秒） */
  static readonly MAX_LAG = 0.35;
  /** 有待显示文本时的最低推进速率（字符/秒），防止慢模型末尾拖沓 */
  static readonly MIN_RATE = 24.0;
  /** 到达速率估算的指数平滑时间常数（秒） */
  private static readonly RATE_SECONDS = 0.8;

  private _shown: number;
  private _rate: number = StreamPacer.MIN_RATE * 2;
  private _arrived: number;
  private _sinceArrival = 0;

  constructor(initialShown = 0) {
    const safe = Math.max(0, initialShown);
    this._shown = safe;
    this._arrived = safe;
  }

  /** 当前应展示的字符数 */
  get shown(): number {
    return Math.floor(this._shown);
  }

  /** 是否已追平目标文本长度 */
  caughtUp(target: number): boolean {
    return this._shown >= target;
  }

  /** 文本被替换而非追加时重置游标 */
  reset(shown: number): void {
    const safe = Math.max(0, shown);
    this._shown = safe;
    this._arrived = safe;
    this._sinceArrival = 0;
  }

  /** 按帧推进 `seconds` 秒 */
  advance(seconds: number, target: number): void {
    if (seconds <= 0) return;
    this._sinceArrival += seconds;

    if (target > this._arrived) {
      const observed = (target - this._arrived) / Math.max(0.001, this._sinceArrival);
      const blend = 1 - Math.exp(-this._sinceArrival / StreamPacer.RATE_SECONDS);
      this._rate += (observed - this._rate) * blend;
      this._arrived = target;
      this._sinceArrival = 0;
    } else if (target < this._arrived) {
      this._arrived = target;
    }

    const backlog = target - this._shown;
    if (backlog <= 0) {
      this._shown = Math.min(this._shown, target);
      return;
    }
    const speed = Math.max(Math.max(this._rate, StreamPacer.MIN_RATE), backlog / StreamPacer.MAX_LAG);
    this._shown = Math.min(this._shown + speed * seconds, target);
  }
}

/**
 * 粘性尾部窗口文本（移植自 dsh-Go `fluidTickerText`）：
 * 超过上限时以 600 字为步长并在附近换行处截断，使末尾三行折行保持稳定不反复重排；
 * 同时剥离末尾孤立 `*`，避免 `**` 逐字到达时在行尾出现 1 帧折行/退行抖动。
 */
export function fluidTickerText(text: string, maxChars = THINKING_TICKER_MAX_CHARS): string {
  let tail = text.trimEnd();
  if (tail.length > maxChars) {
    let cut =
      (Math.floor((tail.length - maxChars) / THINKING_FLUID_CUT_STEP) + 1) *
      THINKING_FLUID_CUT_STEP;
    cut = Math.min(cut, tail.length);
    const breakAt = tail.indexOf('\n', cut);
    if (breakAt >= 0 && breakAt - cut < THINKING_FLUID_CUT_STEP) {
      cut = breakAt + 1;
    }
    tail = tail.slice(cut);
  }
  return tail
    .replace(/\*\*/g, '')
    .replace(/\*$/, '')
    .replace(BLANK_LINE_RUN, '\n')
    .trimStart();
}

/** 收起态单行摘要：取全文第一条非空行并去掉 `**`（对齐官方 Web 与 dsh-Go） */
export function extractThinkingFirstLine(text: string, maxChars = 120): string {
  const slice = text.slice(0, 360).trimStart();
  const lines = slice.split('\n');
  for (const raw of lines) {
    const cleaned = raw.replace(/\*\*/g, '').trim();
    if (cleaned) return cleaned.slice(0, maxChars);
  }
  return '';
}

/** 实时单行思考：同行续写原地延伸节流（毫秒），兼顾短思考即时响应与 60fps 零卡顿 */
export const THINKING_LIVE_EXTEND_INTERVAL_MS = 90;

/** 实时单行思考：切到全新思路/新句时的最小间隔（毫秒），让眼睛从容扫读不眼花 */
export const THINKING_LIVE_SWAP_INTERVAL_MS = 360;

/**
 * 从实时推理流中提取「单行原地实时摘要」：
 * - 剥离 Markdown 修饰符与末尾孤立星号；
 * - 优先取当前尾部最新有效行；刚换行且不足 4 字时暂留上一行，避免 1 字闪烁；
 * - 单行超长时自动切到当前正在写的最新语义句，保证长思考持续跟进最新思路。
 */
export function extractLiveThinkingLine(text: string, maxChars = 72): string {
  const tail = String(text ?? '')
    .slice(-800)
    .replace(/\r\n?/g, '\n')
    .trim();
  if (!tail) return '';

  const lines = tail
    .split('\n')
    .map((line) =>
      line
        .replace(/\*\*([^*\n]+)\*\*/g, '$1')
        .replace(/\*$/g, '')
        .replace(/^\s*(?:[-*+•]|#{1,6}|>|\d+[.)、])\s*/g, '')
        .replace(/[`*_]+/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean);

  if (lines.length === 0) return '';

  let chosen = lines[lines.length - 1]!;
  if (chosen.length < 4 && lines.length >= 2) {
    chosen = lines[lines.length - 2]!;
  }

  // 若单行累计过多句子（无换行连续推理），自动跟进当前最新一句，避免被开头锁死
  if (chosen.length > maxChars) {
    const clauses = chosen
      .split(/(?<=[。！？；.!?;])\s*/)
      .map((c) => c.trim())
      .filter(Boolean);
    if (clauses.length >= 2) {
      const lastClause = clauses[clauses.length - 1]!;
      chosen = lastClause.length >= 6 ? lastClause : clauses[clauses.length - 2]!;
    }
  }

  return chosen.length > maxChars ? `${chosen.slice(0, maxChars - 1).trimEnd()}…` : chosen;
}

/** 静谧语义思考卡片的最小换句间隔（毫秒，保留导出兼容历史单测） */
export const THINKING_CALM_INTERVAL_MS = 900;

export interface CalmThinkingSnippet {
  /** 可选：最近一条推理小标题（如 `**梳理需求与边界**`） */
  heading: string | null;
  /** 当前最适合阅读的完整语义短句（1–2 行，约 <=68 字） */
  body: string;
}

/**
 * 从实时推理流中提炼「静谧语义思考短句」：
 * 1. 优先识别最近一个完整的 Markdown 粗体小标题（`**...**`）；
 * 2. 正文优先取最近一句已收尾的完整短句（避免末尾逐字跳动）；尚无句尾标点时取当前最近非空行；
 * 3. 剥离 Markdown 标记与多余空白，稳定控制在 `maxChars` 内。
 */
export function extractCalmThinkingSnippet(
  text: string,
  maxChars = 68,
): CalmThinkingSnippet {
  const tail = String(text ?? '').slice(-1400).trim();
  if (!tail) return { heading: null, body: '' };

  let heading: string | null = null;
  const headingMatches = [...tail.matchAll(/\*\*([^*\n]{2,36})\*\*/g)];
  if (headingMatches.length > 0) {
    const rawH = (headingMatches[headingMatches.length - 1]?.[1] ?? '').trim();
    if (rawH) heading = rawH;
  }

  const cleaned = tail
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/[`*_#>-]+/g, ' ')
    .replace(/\r\n?/g, '\n');

  // 优先按句末标点与换行拆出完整短句，取最近一条有实质内容的完整句
  const rawClauses = cleaned
    .split(/(?<=[。！？；.!?;])|\n+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 6);

  let chosen = '';
  if (rawClauses.length >= 2) {
    const last = rawClauses[rawClauses.length - 1]!;
    const endsSentence = /[。！？；.!?;]$/.test(last);
    chosen = endsSentence || last.length >= 36 ? last : rawClauses[rawClauses.length - 2]!;
  } else if (rawClauses.length === 1) {
    chosen = rawClauses[0]!;
  } else {
    chosen = cleaned.replace(/\s+/g, ' ').trim();
  }

  // 若选中的句子恰好等于小标题本身，再退一句避免标题正文重复
  if (heading && chosen === heading && rawClauses.length >= 2) {
    const alt = rawClauses[rawClauses.length - 2]!;
    if (alt && alt !== heading) chosen = alt;
  }

  const trimmedBody =
    chosen.length > maxChars ? `${chosen.slice(0, maxChars - 1).trimEnd()}…` : chosen;
  return { heading, body: trimmedBody };
}

const MIN_SETTLE_SEC = 0.09;
const MAX_SETTLE_SEC = 0.45;

/** 根据最近两次新增行的时间间隔，自适应调整垂直上推的指数衰减时间常数 */
export function updateAdaptiveSettle(currentSettleSec: number, sinceLineSec: number): number {
  const raw = 0.5 * currentSettleSec + 0.5 * sinceLineSec * 0.5;
  return Math.max(MIN_SETTLE_SEC, Math.min(MAX_SETTLE_SEC, raw));
}

/** 计算当前帧剩余待上推偏移（纯 GPU translateY 指数平滑衰减） */
export function computeBehindDecay(behindPx: number, dtSec: number, settleSec: number): number {
  if (behindPx <= 0.25) return 0;
  const next = behindPx * Math.exp(-Math.max(0, dtSec) / Math.max(MIN_SETTLE_SEC, settleSec));
  return next > 0.25 ? next : 0;
}

/**
 * top-anchored 严格单调向上滚动步进（消除 RN 异步 onLayout 下 bottom:0 造成的「先跳再拽回」抽搐）：
 * - `targetY <= 0` 为目标负位移（`-Math.max(0, contentHeight - viewportHeight)`）；
 * - `currentY` 仅向 `targetY` 单向平滑逼近（`currentY >= targetY` 时绝不回退），
 *   突发多行时最多把滞后钳制在 `maxLagPx` 内后继续单向上滑。
 */
export function stepMonotonicScrollY(
  currentY: number,
  targetY: number,
  dtSec: number,
  settleSec: number,
  maxLagPx: number,
): number {
  if (currentY <= targetY) return targetY;
  const clampedLag = Math.min(currentY - targetY, Math.max(1, maxLagPx));
  const nextLag = computeBehindDecay(clampedLag, dtSec, settleSec);
  return targetY + nextLag;
}
