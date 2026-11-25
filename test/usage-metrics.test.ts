import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { projectRecords } from '../app/src/lib/dshProject';
import {
  computeCacheHitRate,
  computeSessionMetrics,
  computeTokensPerSec,
  estimateTokens,
  formatCompactTokens,
  formatSpeed,
  metricsFromDshProjections,
  normalizeDshTokenUsage,
  normalizeOpenAiUsage,
} from '../app/src/lib/usageMetrics';
import type { SessionDetail } from '../app/src/protocol';

describe('Token / 速率（tok/s）/ 缓存命中率指标体系', () => {
  it('normalizeOpenAiUsage 正确拆分 DeepSeek/OpenAI 含缓存 prompt_tokens 与 reasoning_tokens', () => {
    const deepseek = normalizeOpenAiUsage({
      prompt_tokens: 1000,
      completion_tokens: 300,
      prompt_cache_hit_tokens: 800,
      prompt_cache_miss_tokens: 200,
      completion_tokens_details: { reasoning_tokens: 180 },
      total_tokens: 1300,
    });
    assert.deepEqual(deepseek, {
      inputTokens: 200,
      outputTokens: 300,
      cacheReadTokens: 800,
      reasoningTokens: 180,
      totalTokens: 1300,
    });
    assert.equal(computeCacheHitRate(deepseek), 0.8);

    const openaiCached = normalizeOpenAiUsage({
      prompt_tokens: 500,
      completion_tokens: 100,
      prompt_tokens_details: { cached_tokens: 300 },
    });
    assert.deepEqual(openaiCached, {
      inputTokens: 200,
      outputTokens: 100,
      cacheReadTokens: 300,
    });

    // 无缓存明细时不伪造 cacheReadTokens=0，避免误展示 0%
    const plain = normalizeOpenAiUsage({ prompt_tokens: 12, completion_tokens: 7 });
    assert.deepEqual(plain, { inputTokens: 12, outputTokens: 7 });
    assert.equal(computeCacheHitRate(plain), undefined);
  });

  it('normalizeDshTokenUsage 保留 DSH 未缓存口径并提取官方 projections.values 速率与上下文占比', () => {
    const u = normalizeDshTokenUsage({
      uncachedInputTokens: 250,
      cacheReadTokens: 750,
      cacheWriteTokens: 0,
      outputTokens: 160,
      totalTokens: 1160,
    });
    assert.deepEqual(u, {
      inputTokens: 250,
      outputTokens: 160,
      cacheReadTokens: 750,
      cacheWriteTokens: 0,
      totalTokens: 1160,
    });
    assert.equal(computeCacheHitRate(u), 0.75);

    const metrics = metricsFromDshProjections({
      tokenUsage: {
        uncachedInputTokens: 250,
        cacheReadTokens: 750,
        outputTokens: 400,
        totalTokens: 1400,
      },
      sessionStats: {
        turns: 2,
        steps: 5,
        llmMs: 12_000,
        toolMs: 3_000,
        ttftMs: 450,
        ttftSteps: 2,
        decodeMs: 10_000,
        decodeTokens: 400,
      },
      contextPressure: {
        contextTokens: 32_000,
        maxContextTokens: 128_000,
        usageRatio: 0.25,
      },
    });
    assert.ok(metrics);
    assert.equal(metrics.tokensPerSec, 40);
    assert.equal(formatSpeed(metrics.tokensPerSec), '40.0 tok/s');
    assert.equal(metrics.cacheHitRate, 0.75);
    assert.equal(metrics.contextPressure?.usageRatio, 0.25);
  });

  it('computeSessionMetrics 聚合快速模式多轮指标，computeTokensPerSec 过滤 <50ms 噪声', () => {
    assert.equal(computeTokensPerSec({ decodeTokens: 10, decodeMs: 12 }), undefined);
    const detail: Pick<SessionDetail, 'turns' | 'metrics'> = {
      turns: [
        {
          id: 't1',
          role: 'assistant',
          createdAt: 1000,
          status: 'done',
          blocks: [{ kind: 'text', id: 'b1', text: 'ok' }],
          usage: { inputTokens: 100, cacheReadTokens: 300, outputTokens: 200 },
          meta: { ttftMs: 400, decodeMs: 4000, llmMs: 4400, toolMs: 500, decodeTokens: 200 },
        },
        {
          id: 't2',
          role: 'assistant',
          createdAt: 6000,
          status: 'done',
          blocks: [{ kind: 'text', id: 'b2', text: 'done' }],
          usage: { inputTokens: 50, cacheReadTokens: 550, outputTokens: 100 },
          meta: { ttftMs: 200, decodeMs: 2000, llmMs: 2200, decodeTokens: 100 },
        },
      ],
    };
    const agg = computeSessionMetrics(detail);
    assert.equal(agg.turns, 2);
    assert.equal(agg.tokensPerSec, 50);
    assert.equal(agg.cacheHitRate, 0.85);
    assert.equal(agg.ttftMs, 300);
    assert.equal(agg.llmMs, 6600);
    assert.equal(agg.toolMs, 500);
  });

  it('projectRecords 为每段 thinking 与 tool 记录精确 durationMs 与估算 token（带 ~ 前缀约定）', () => {
    const proj = projectRecords([
      { event: { type: 'user/message', time: 1000, data: { id: 'u1', content: '查下文件' } } },
      {
        event: {
          type: 'assistant/message',
          seq: 2,
          time: 2600,
          data: {
            turn: 1,
            step: 0,
            message: {
              id: 'm1',
              content: [
                { type: 'thinking', thinking: '先列出工作区根目录检查结构' },
                { type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: { command: 'ls -la' } },
              ],
            },
            usage: { inputTokens: 40, cacheReadTokens: 160, outputTokens: 30 },
          },
        },
      },
      { event: { type: 'tool/call', time: 2650, data: { turn: 1, callId: 'c1', name: 'bash', arguments: '{"command":"ls -la"}' } } },
      { event: { type: 'tool/result', time: 3150, data: { callId: 'c1', message: { toolCallId: 'c1', content: 'README.md\nsrc/' } } } },
      { event: { type: 'turn/end', time: 3500, data: { turn: 1, reason: { kind: 'completed' } } } },
    ]);
    const turn = proj.turns[1]!;
    const thinking = turn.blocks[0]!;
    assert.equal(thinking.kind, 'thinking');
    if (thinking.kind === 'thinking') {
      assert.equal(thinking.durationMs, 1600);
      assert.ok((thinking.tokens ?? 0) > 0);
      assert.equal(thinking.estimatedTokens, true);
      assert.match(formatCompactTokens(thinking.tokens, thinking.estimatedTokens), /^~/);
    }
    const tool = turn.blocks[1]!;
    assert.equal(tool.kind, 'tool');
    if (tool.kind === 'tool') {
      assert.equal(tool.durationMs, 500);
      assert.ok((tool.tokens ?? 0) >= estimateTokens('bash'));
      assert.equal(tool.estimatedTokens, true);
    }
    assert.equal(turn.meta?.llmMs, 1600);
    assert.equal(turn.meta?.toolMs, 500);
  });
});
