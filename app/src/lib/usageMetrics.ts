/**
 * Token / 速率（tok/s）/ 缓存命中率 / 耗时统计与归一化工具（A3）。
 *
 * 口径约定：
 * - DSH 原生（dshProject / projections.values.tokenUsage）：
 *   `inputTokens`（或 `uncachedInputTokens`）本身是「未命中缓存的输入 tokens」，
 *   总输入 = `inputTokens + cacheReadTokens + cacheWriteTokens`。
 * - OpenAI / DeepSeek Chat Completions SSE：
 *   `prompt_tokens` 已包含缓存命中（`prompt_cache_hit_tokens` 或
 *   `prompt_tokens_details.cached_tokens`），归一化时会减去命中数，保证两边统一口径。
 */

import type { Block, SessionDetail, SessionMetrics, TokenUsage, Turn } from '../protocol';

function finiteNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** 轻量中英文混合 Token 估算（汉字/全角约 1.5 字/tok，ASCII 约 4 字符/tok） */
export function estimateTokens(text: string): number {
  const s = text.trim();
  if (!s) return 0;
  let cjk = 0;
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1;
    }
  }
  const other = s.length - cjk;
  return Math.max(1, Math.round(cjk / 1.5 + other / 4));
}

/** 估算工具调用块消耗的 token（名称 + 摘要 + 返回详情，优先摘要避免 detail 截断影响太大） */
export function estimateToolBlockTokens(
  block: Pick<Extract<Block, { kind: 'tool' }>, 'name' | 'summary' | 'detail'>,
): number {
  const combined = [block.name, block.summary, block.detail].filter(Boolean).join(' ');
  return estimateTokens(combined);
}

/** DSH 风格 usage 归一化（仅保留源数据实际出现的字段） */
export function normalizeDshTokenUsage(value: unknown): TokenUsage | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const u = value as Record<string, unknown>;
  const inputTokens =
    finiteNum(u.uncachedInputTokens) ??
    finiteNum(u.inputTokens) ??
    finiteNum(u.promptTokens) ??
    finiteNum(u.prompt_tokens);
  const outputTokens =
    finiteNum(u.outputTokens) ?? finiteNum(u.completionTokens) ?? finiteNum(u.completion_tokens);
  const cacheReadTokens =
    finiteNum(u.cacheReadTokens) ??
    finiteNum(u.cache_read_input_tokens) ??
    finiteNum(u.prompt_cache_hit_tokens);
  const cacheWriteTokens =
    finiteNum(u.cacheWriteTokens) ??
    finiteNum(u.cache_creation_input_tokens) ??
    finiteNum(u.cache_write_tokens);
  const reasoningTokens =
    finiteNum(u.reasoningTokens) ??
    finiteNum((u.completion_tokens_details as Record<string, unknown> | undefined)?.reasoning_tokens);
  const totalTokens = finiteNum(u.totalTokens) ?? finiteNum(u.total_tokens);
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheWriteTokens === undefined &&
    reasoningTokens === undefined &&
    totalTokens === undefined
  ) {
    return undefined;
  }
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
  };
}

/** OpenAI / DeepSeek Chat Completions SSE usage 归一化 */
export function normalizeOpenAiUsage(value: unknown): TokenUsage | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const u = value as Record<string, unknown>;
  const promptTokens = finiteNum(u.prompt_tokens);
  const outputTokens = finiteNum(u.completion_tokens);
  const promptDetails = (u.prompt_tokens_details ?? undefined) as Record<string, unknown> | undefined;
  const completionDetails = (u.completion_tokens_details ?? undefined) as
    | Record<string, unknown>
    | undefined;
  const rawCached =
    finiteNum(promptDetails?.cached_tokens) ?? finiteNum(u.prompt_cache_hit_tokens);
  const missTokens = finiteNum(u.prompt_cache_miss_tokens);
  const cacheWriteTokens =
    finiteNum(u.cache_creation_input_tokens) ?? finiteNum(u.cache_write_tokens);
  const reasoningTokens = finiteNum(completionDetails?.reasoning_tokens);
  const totalTokens = finiteNum(u.total_tokens);

  const cacheReadTokens =
    rawCached !== undefined ? rawCached : undefined;
  const inputTokens =
    missTokens !== undefined
      ? missTokens
      : promptTokens !== undefined
        ? cacheReadTokens !== undefined
          ? Math.max(0, promptTokens - cacheReadTokens)
          : promptTokens
        : undefined;

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheWriteTokens === undefined &&
    reasoningTokens === undefined &&
    totalTokens === undefined
  ) {
    return undefined;
  }
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
  };
}

function sumOpt(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined && b === undefined) return undefined;
  return (a ?? 0) + (b ?? 0);
}

/** 累加两份 TokenUsage，保留稀疏性（都不存在时不造假 0） */
export function mergeTokenUsage(a?: TokenUsage, b?: TokenUsage): TokenUsage | undefined {
  if (!a) return b;
  if (!b) return a;
  const inputTokens = sumOpt(a.inputTokens, b.inputTokens);
  const outputTokens = sumOpt(a.outputTokens, b.outputTokens);
  const cacheReadTokens = sumOpt(a.cacheReadTokens, b.cacheReadTokens);
  const cacheWriteTokens = sumOpt(a.cacheWriteTokens, b.cacheWriteTokens);
  const reasoningTokens = sumOpt(a.reasoningTokens, b.reasoningTokens);
  const totalTokens = sumOpt(a.totalTokens, b.totalTokens);
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
  };
}

/** 计算缓存命中率 0..1；若从未返回任何缓存命中字段，返回 undefined 避免误显示 0% */
export function computeCacheHitRate(usage?: TokenUsage): number | undefined {
  if (!usage || usage.cacheReadTokens === undefined) return undefined;
  const cached = usage.cacheReadTokens;
  const uncached = usage.inputTokens ?? 0;
  const write = usage.cacheWriteTokens ?? 0;
  const denom = cached + uncached + write;
  if (denom <= 0) return undefined;
  return Math.max(0, Math.min(1, cached / denom));
}

/** 计算输出速度 tok/s；耗时过短（< 50ms）忽略噪声 */
export function computeTokensPerSec(input: {
  decodeTokens?: number;
  decodeMs?: number;
  outputTokens?: number;
  llmMs?: number;
}): number | undefined {
  const tokens = input.decodeTokens ?? input.outputTokens;
  const ms = input.decodeMs ?? input.llmMs;
  if (tokens === undefined || ms === undefined || tokens <= 0 || ms < 50) return undefined;
  return tokens / (ms / 1000);
}

/** 从 DSH 会话列表中 projections.values 提取原生指标（兼容 DSH 0.2.1-rc.5 字段） */
export function metricsFromDshProjections(values: unknown): SessionMetrics | undefined {
  if (!values || typeof values !== 'object') return undefined;
  const v = values as Record<string, unknown>;
  const tokenUsage = normalizeDshTokenUsage(v.tokenUsage);
  const stats = (v.sessionStats ?? undefined) as Record<string, unknown> | undefined;
  const cp = (v.contextPressure ?? undefined) as Record<string, unknown> | undefined;

  const turns = finiteNum(stats?.turns);
  const steps = finiteNum(stats?.steps);
  const llmMs = finiteNum(stats?.llmMs);
  const toolMs = finiteNum(stats?.toolMs);
  const ttftMs = finiteNum(stats?.ttftMs);
  const ttftSteps = finiteNum(stats?.ttftSteps);
  const decodeMs = finiteNum(stats?.decodeMs);
  const decodeTokens = finiteNum(stats?.decodeTokens);

  const tokensPerSec = computeTokensPerSec({
    decodeTokens,
    decodeMs,
    outputTokens: tokenUsage?.outputTokens,
    llmMs,
  });
  const cacheHitRate = computeCacheHitRate(tokenUsage);

  const contextTokens = finiteNum(cp?.contextTokens);
  const maxContextTokens = finiteNum(cp?.maxContextTokens);
  const usageRatio = finiteNum(cp?.usageRatio);
  const triggerRatio = finiteNum(cp?.triggerRatio);
  const contextPressure =
    contextTokens !== undefined || maxContextTokens !== undefined || usageRatio !== undefined
      ? {
          ...(contextTokens !== undefined ? { contextTokens } : {}),
          ...(maxContextTokens !== undefined ? { maxContextTokens } : {}),
          ...(usageRatio !== undefined ? { usageRatio } : {}),
          ...(triggerRatio !== undefined ? { triggerRatio } : {}),
        }
      : undefined;

  if (
    !tokenUsage &&
    turns === undefined &&
    steps === undefined &&
    llmMs === undefined &&
    toolMs === undefined &&
    !contextPressure
  ) {
    return undefined;
  }

  return {
    ...(tokenUsage ? { tokenUsage } : {}),
    ...(turns !== undefined ? { turns } : {}),
    ...(steps !== undefined ? { steps } : {}),
    ...(llmMs !== undefined ? { llmMs } : {}),
    ...(toolMs !== undefined ? { toolMs } : {}),
    ...(ttftMs !== undefined ? { ttftMs } : {}),
    ...(ttftSteps !== undefined ? { ttftSteps } : {}),
    ...(decodeMs !== undefined ? { decodeMs } : {}),
    ...(decodeTokens !== undefined ? { decodeTokens } : {}),
    ...(tokensPerSec !== undefined ? { tokensPerSec } : {}),
    ...(cacheHitRate !== undefined ? { cacheHitRate } : {}),
    ...(contextPressure ? { contextPressure } : {}),
  };
}

/** 计算单轮 tok/s（优先用 meta.decodeMs + meta.decodeTokens/outputTokens） */
export function turnTokensPerSec(turn: Turn): number | undefined {
  return computeTokensPerSec({
    decodeTokens: turn.meta?.decodeTokens,
    decodeMs: turn.meta?.decodeMs,
    outputTokens: turn.usage?.outputTokens,
    llmMs: turn.meta?.llmMs ?? turn.meta?.durationMs,
  });
}

/** 聚合会话指标：优先保留宿主原生 metrics，缺失部分从 turns 自动汇总（支撑快速模式全量指标） */
export function computeSessionMetrics(
  detail: Pick<SessionDetail, 'turns' | 'metrics'>,
): SessionMetrics {
  let usage: TokenUsage | undefined;
  let turnsCount = 0;
  let stepsCount = 0;
  let llmMs = 0;
  let hasLlmMs = false;
  let toolMs = 0;
  let hasToolMs = false;
  let ttftSum = 0;
  let ttftSteps = 0;
  let decodeMs = 0;
  let hasDecodeMs = false;
  let decodeTokens = 0;
  let hasDecodeTokens = false;

  for (const turn of detail.turns) {
    if (turn.role !== 'assistant') continue;
    turnsCount += 1;
    stepsCount += turn.meta?.steps ?? Math.max(1, turn.blocks.filter((b) => b.kind === 'tool').length);
    if (turn.usage) usage = mergeTokenUsage(usage, turn.usage);
    if (typeof turn.meta?.llmMs === 'number' && turn.meta.llmMs > 0) {
      llmMs += turn.meta.llmMs;
      hasLlmMs = true;
    } else if (typeof turn.meta?.durationMs === 'number' && turn.meta.durationMs > 0 && !turn.blocks.some((b) => b.kind === 'tool')) {
      llmMs += turn.meta.durationMs;
      hasLlmMs = true;
    }
    if (typeof turn.meta?.toolMs === 'number' && turn.meta.toolMs > 0) {
      toolMs += turn.meta.toolMs;
      hasToolMs = true;
    }
    if (typeof turn.meta?.ttftMs === 'number' && turn.meta.ttftMs > 0) {
      ttftSum += turn.meta.ttftMs;
      ttftSteps += 1;
    }
    if (typeof turn.meta?.decodeMs === 'number' && turn.meta.decodeMs > 0) {
      decodeMs += turn.meta.decodeMs;
      hasDecodeMs = true;
      const out = turn.meta.decodeTokens ?? turn.usage?.outputTokens;
      if (typeof out === 'number' && out > 0) {
        decodeTokens += out;
        hasDecodeTokens = true;
      }
    }
  }

  const base = detail.metrics;
  const mergedUsage = base?.tokenUsage ?? usage;
  const effDecodeMs = base?.decodeMs ?? (hasDecodeMs ? decodeMs : undefined);
  const effDecodeTokens =
    base?.decodeTokens ?? (hasDecodeTokens ? decodeTokens : mergedUsage?.outputTokens);
  const effLlmMs = base?.llmMs ?? (hasLlmMs ? llmMs : undefined);
  const effToolMs = base?.toolMs ?? (hasToolMs ? toolMs : undefined);
  const effTtftMs =
    base?.ttftMs ?? (ttftSteps > 0 ? Math.round(ttftSum / ttftSteps) : undefined);
  const effTtftSteps = base?.ttftSteps ?? (ttftSteps > 0 ? ttftSteps : undefined);
  const tokensPerSec =
    base?.tokensPerSec ??
    computeTokensPerSec({
      decodeTokens: effDecodeTokens,
      decodeMs: effDecodeMs,
      outputTokens: mergedUsage?.outputTokens,
      llmMs: effLlmMs,
    });
  const cacheHitRate = base?.cacheHitRate ?? computeCacheHitRate(mergedUsage);

  return {
    ...(mergedUsage ? { tokenUsage: mergedUsage } : {}),
    turns: base?.turns ?? turnsCount,
    steps: base?.steps ?? stepsCount,
    ...(effLlmMs !== undefined ? { llmMs: effLlmMs } : {}),
    ...(effToolMs !== undefined ? { toolMs: effToolMs } : {}),
    ...(effTtftMs !== undefined ? { ttftMs: effTtftMs } : {}),
    ...(effTtftSteps !== undefined ? { ttftSteps: effTtftSteps } : {}),
    ...(effDecodeMs !== undefined ? { decodeMs: effDecodeMs } : {}),
    ...(effDecodeTokens !== undefined ? { decodeTokens: effDecodeTokens } : {}),
    ...(tokensPerSec !== undefined ? { tokensPerSec } : {}),
    ...(cacheHitRate !== undefined ? { cacheHitRate } : {}),
    ...(base?.contextPressure ? { contextPressure: base.contextPressure } : {}),
  };
}

export function formatCompactNumber(n?: number): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  const rounded = Math.round(n);
  if (rounded >= 1_000_000) return `${(rounded / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (rounded >= 1_000) return `${(rounded / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(rounded);
}

export function formatCompactTokens(tokens?: number, estimated?: boolean): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return '';
  return `${estimated ? '~' : ''}${formatCompactNumber(tokens)} tok`;
}

export function formatSpeed(tokPerSec?: number): string {
  if (typeof tokPerSec !== 'number' || !Number.isFinite(tokPerSec) || tokPerSec <= 0) return '';
  return tokPerSec >= 100
    ? `${Math.round(tokPerSec)} tok/s`
    : `${tokPerSec.toFixed(1)} tok/s`;
}

export function formatHitRate(rate?: number): string {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return '';
  return `${Math.round(Math.max(0, Math.min(1, rate)) * 100)}%`;
}

export function formatDurationCompact(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec < 10 ? sec.toFixed(1) : Math.round(sec)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}
