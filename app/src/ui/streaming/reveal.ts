/**
 * 流式正文的显示节流：接收速率与显示速率解耦。
 *
 * 目标不是“慢慢打字”，而是让文本以稳定的帧节奏出现：
 * - 正常 token：每帧平滑推进至少 1 个字符，拆分底层 64ms 批处理块；
 * - 网络突发积压：按积压量自适应追赶，视觉滞后约 320ms 内收敛；
 * - 超大积压：直接跳到尾部附近，避免动画尾巴拖太久；
 * - 文本变短/替换：立即 snap 到目标；
 * - 流结束：若尾字少量积压则快速收口，大积压立即全量对齐。
 */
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
  const lag = Math.max(80, options.targetLagMs ?? 340);
  const dt = Math.max(1, Math.min(50, elapsedMs));
  const step = Math.max(1, Math.ceil((backlog * dt) / lag));
  // 小积压时不让单帧一次吞掉全部残余（>=2 字符分帧流出），呈现如墨水般连续流动感
  const maxStep = backlog >= 2 ? Math.max(1, Math.ceil(backlog * 0.36)) : 1;
  const capped = Math.max(1, Math.min(step, maxStep));
  return Math.min(targetLength, current + capped);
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

/**
 * 将流式前沿拆成「实色正文 + 柔和过渡段 + 墨尖淡入段」三段，
 * 配合 60/120fps 逐帧推进形成连续流动显影效果（不插入占位字符，零换行抖动）。
 */
export function splitFlowingTail(
  text: string,
  fadeCount: number,
): { body: string; mid: string; tip: string } {
  const count = Math.max(0, Math.min(text.length, Math.floor(fadeCount)));
  if (count === 0 || text.length === 0) {
    return { body: text, mid: '', tip: '' };
  }
  const tipLen = Math.max(1, Math.round(count * 0.45));
  const bodyEnd = safeRevealIndex(text, text.length - count);
  const midEnd = Math.max(bodyEnd, safeRevealIndex(text, text.length - tipLen));
  return {
    body: text.slice(0, bodyEnd),
    mid: text.slice(bodyEnd, midEnd),
    tip: text.slice(midEnd),
  };
}

/** 三次缓出曲线（0 -> 1）：起始快速舒展，末段柔和定格 */
export function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  const inv = 1 - clamped;
  return 1 - inv * inv * inv;
}

const WORD_CHAR_RE = /[A-Za-z0-9_]/;
const NATURAL_BREAK_RE = /[\s，。、；：！？,.!?;:)\]】》」”\n]/;

/**
 * 按部就班计算下一小波流式边界：
 * - 正常流式每拍固定释放 2~4 字符（大积压时平滑升至最多 7 字符），绝不一拍砸出整行；
 * - 英文短词自动补齐边界（最多前探 8 字符），避免半截单词和代理对被切裂。
 */
export function nextWaveBoundary(
  text: string,
  from: number,
  options: { draining?: boolean } = {},
): number {
  const start = Math.max(0, Math.min(from, text.length));
  const backlog = text.length - start;
  if (backlog <= 0) return text.length;
  if (backlog <= 3) return text.length;

  let baseStep: number;
  if (options.draining) {
    baseStep = backlog > 240 ? Math.min(10, Math.ceil(backlog / 24)) : Math.min(6, Math.max(3, Math.ceil(backlog / 18)));
  } else {
    baseStep = backlog > 300 ? Math.min(8, Math.ceil(backlog / 45)) : backlog > 80 ? 4 : 3;
  }
  let end = Math.min(text.length, start + baseStep);

  if (end < text.length) {
    if (WORD_CHAR_RE.test(text[end - 1] ?? '') && WORD_CHAR_RE.test(text[end] ?? '')) {
      const wordLimit = Math.min(text.length, end + 8);
      let cursor = end;
      while (cursor < wordLimit && WORD_CHAR_RE.test(text[cursor] ?? '')) {
        cursor += 1;
      }
      if (cursor < text.length && text[cursor] === ' ') cursor += 1;
      end = cursor;
    } else {
      const lookaheadLimit = Math.min(text.length, end + 2);
      for (let i = end; i < lookaheadLimit; i += 1) {
        if (NATURAL_BREAK_RE.test(text[i] ?? '')) {
          end = i + 1;
          break;
        }
      }
    }
  }

  return safeMarkdownRevealIndex(text, safeRevealIndex(text, end), start);
}

export interface TrailingWave {
  /** 该波段占用的字符数 */
  len: number;
  /** 当前缓动透明度（0..1） */
  alpha: number;
}

/**
 * 按尾部波段长度表把一段文本拆分为「实色主体 + 若干渐隐波段」，
 * 供嵌套 <Text style={{ color: rgba }}> 实现无换行抖动的柔润流淌显影。
 */
export function sliceTextWithWaves(
  text: string,
  waves: readonly TrailingWave[],
): { solid: string; slices: Array<{ text: string; alpha: number }> } {
  if (!text || waves.length === 0) {
    return { solid: text, slices: [] };
  }
  const totalWaveChars = waves.reduce((sum, w) => sum + Math.max(0, Math.floor(w.len)), 0);
  if (totalWaveChars <= 0) {
    return { solid: text, slices: [] };
  }
  const solidEnd = safeRevealIndex(text, Math.max(0, text.length - totalWaveChars));
  const solid = text.slice(0, solidEnd);
  const slices: Array<{ text: string; alpha: number }> = [];
  let cursor = solidEnd;
  for (let i = 0; i < waves.length && cursor < text.length; i += 1) {
    const w = waves[i]!;
    const isLast = i === waves.length - 1;
    const rawNext = isLast ? text.length : Math.min(text.length, cursor + Math.max(0, Math.floor(w.len)));
    const next = isLast ? text.length : Math.max(cursor, safeRevealIndex(text, rawNext));
    if (next > cursor) {
      slices.push({ text: text.slice(cursor, next), alpha: w.alpha });
      cursor = next;
    }
  }
  return { solid, slices };
}

/** 将 hex / rgb / rgba 颜色转为指定透明度 rgba（Android 嵌套 <Text> 需用 color alpha 生效） */
export function withColorAlpha(color: string | undefined, alpha: number): string {
  const a = Math.max(0, Math.min(1, alpha));
  const c = (color ?? '').trim();
  const hex3 = /^#([0-9a-f]{3})$/i.exec(c);
  if (hex3) {
    const h = hex3[1]!;
    const r = parseInt(h[0]! + h[0]!, 16);
    const g = parseInt(h[1]! + h[1]!, 16);
    const b = parseInt(h[2]! + h[2]!, 16);
    return `rgba(${r}, ${g}, ${b}, ${a.toFixed(2)})`;
  }
  const hex6 = /^#([0-9a-f]{6})$/i.exec(c);
  if (hex6) {
    const h = hex6[1]!;
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${a.toFixed(2)})`;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(c);
  if (rgb) {
    return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${a.toFixed(2)})`;
  }
  return `rgba(128, 128, 128, ${a.toFixed(2)})`;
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
