/**
 * Phase 0 探针：实测 DeepSeek 账号模式（x-dsh-auth-token）与 API Key（Bearer）
 * 对 Build-a-Chatbot 各项接口/参数的支持范围，并打印关键 SSE/文件引用响应结构。
 *
 * 用法：
 *   node --import tsx scripts/probe-deepseek-chatbot.ts
 *   DEEPSEEK_API_KEY=sk-... node --import tsx scripts/probe-deepseek-chatbot.ts
 *   node --import tsx scripts/probe-deepseek-chatbot.ts --sse
 *
 * 注意：绝不在 stdout 打印完整 token 或 API Key。
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

interface AuthTarget {
  label: 'account' | 'apiKey';
  headers: Record<string, string>;
  summary: string;
}

interface ProbeOutcome {
  name: string;
  endpoint: string;
  status: number;
  ok: boolean;
  note: string;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function loadLocalAccountToken(): string | null {
  const candidates = [
    process.env.DSH_CREDENTIALS_FILE,
    join(homedir(), '.dsh', '.credentials.yaml'),
  ].filter((v): v is string => Boolean(v && v.trim()));

  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const text = readFileSync(file, 'utf8');
      const start = text.indexOf('deepseek-account-platform/default:');
      if (start < 0) continue;
      const block = text.slice(start);
      const match = block.match(/\btoken:\s*([^\n\r]+)/);
      const token = match ? unquote(match[1] ?? '') : '';
      if (token.length > 0) return token;
    } catch {
      // ignore unreadable file
    }
  }
  return null;
}

/** 生成 0.2s 16kHz 16-bit 单声道静音 PCM WAV（用于探测 /v1/tools/asr） */
function createSilentWav(durationSec = 0.2, sampleRate = 16_000): Uint8Array {
  const numSamples = Math.max(1, Math.floor(sampleRate * durationSec));
  const dataBytes = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeStr = (offset: number, s: string): void => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);
  return new Uint8Array(buf);
}

/** 构造最小合法 PDF（含可见文本 "HELLO DSH PALM"）用于测试 /v1/files */
function createMinimalPdf(): Uint8Array {
  const streamBody = 'BT /F1 18 Tf 72 720 Td (HELLO DSH PALM 2026) Tj ET';
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamBody, 'ascii')} >>\nstream\n${streamBody}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(pdf, 'ascii'));
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 20_000,
): Promise<{ status: number; ok: boolean; contentType: string; text: string; byteLength: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const contentType = res.headers.get('content-type') ?? '';
    if (/audio|octet-stream/i.test(contentType)) {
      const ab = await res.arrayBuffer();
      return {
        status: res.status,
        ok: res.ok,
        contentType,
        text: `<binary ${ab.byteLength} bytes>`,
        byteLength: ab.byteLength,
      };
    }
    const text = await res.text();
    return { status: res.status, ok: res.ok, contentType, text, byteLength: text.length };
  } catch (error) {
    return {
      status: 0,
      ok: false,
      contentType: '',
      text: error instanceof Error ? error.message : String(error),
      byteLength: 0,
    };
  } finally {
    clearTimeout(timer);
  }
}

function summarizeBody(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= 260 ? flat : `${flat.slice(0, 259)}…`;
}

async function runSuite(baseUrl: string, target: AuthTarget, inspectSse: boolean): Promise<ProbeOutcome[]> {
  const results: ProbeOutcome[] = [];
  const base = baseUrl.replace(/\/+$/, '');

  // 1. /v1/models
  {
    const res = await fetchWithTimeout(`${base}/v1/models`, {
      method: 'GET',
      headers: { Accept: 'application/json', ...target.headers },
    });
    let note = summarizeBody(res.text);
    if (res.ok) {
      try {
        const parsed = JSON.parse(res.text) as { data?: Array<{ id?: string }> };
        const ids = (parsed.data ?? []).map((m) => m.id).filter(Boolean);
        note = `models=[${ids.join(', ')}]`;
      } catch {
        // keep raw summary
      }
    }
    results.push({ name: 'models.list', endpoint: 'GET /v1/models', status: res.status, ok: res.ok, note });
  }

  // 2. chat/completions + title (SSE if requested)
  {
    const res = await fetchWithTimeout(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...target.headers },
      body: JSON.stringify({
        model: 'deepseek-flash',
        messages: [{ role: 'user', content: '用一句话解释什么是量子隧穿效应。' }],
        max_tokens: 128,
        stream: inspectSse,
        title: { enabled: true },
      }),
    });
    const note = inspectSse
      ? res.text
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .slice(-5)
          .join('\n')
      : summarizeBody(res.text);
    results.push({
      name: inspectSse ? 'chat + title (SSE tail)' : 'chat + title',
      endpoint: 'POST /v1/chat/completions',
      status: res.status,
      ok: res.ok,
      note,
    });
  }

  // 3. chat/completions + built-in web tools
  {
    const res = await fetchWithTimeout(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...target.headers },
      body: JSON.stringify({
        model: 'deepseek-flash',
        tools: [
          { type: 'deepseek_web_search', name: 'deepseek_web_search' },
          { type: 'deepseek_read_url', name: 'deepseek_read_url' },
        ],
        messages: [{ role: 'user', content: '查一下 DeepSeek API 最新发布的 Build a Chatbot 指南有哪些功能，简短总结。' }],
        max_tokens: 512,
        stream: inspectSse,
      }),
    }, 30_000);
    let note = res.text.slice(0, 800);
    if (inspectSse) {
      const lines = res.text.split('\n').filter((l) => l.startsWith('data:') && !l.includes('[DONE]'));
      const interesting = lines.filter((l) => {
        try {
          const j = JSON.parse(l.slice(5).trim()) as { choices?: Array<{ delta?: Record<string, unknown>; finish_reason?: unknown }> };
          const d = j.choices?.[0]?.delta ?? {};
          const keys = Object.keys(d).filter((k) => k !== 'content' && k !== 'reasoning_content');
          return keys.length > 0 || j.choices?.[0]?.finish_reason != null;
        } catch {
          return true;
        }
      });
      note = `totalChunks=${lines.length}\ninteresting:\n${interesting.slice(0, 12).join('\n')}\ntail:\n${lines.slice(-4).join('\n')}`;
    }
    results.push({
      name: inspectSse ? 'builtin web tools (SSE)' : 'builtin web tools',
      endpoint: 'POST /v1/chat/completions (deepseek_web_search)',
      status: res.status,
      ok: res.ok,
      note,
    });
  }

  // 4. /v1/tools/search
  {
    const res = await fetchWithTimeout(`${base}/v1/tools/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...target.headers },
      body: JSON.stringify({ query: 'DeepSeek API', count: 2 }),
    });
    results.push({
      name: 'tools.search',
      endpoint: 'POST /v1/tools/search',
      status: res.status,
      ok: res.ok,
      note: summarizeBody(res.text),
    });
  }

  // 5. /v1/tools/fetch
  {
    const res = await fetchWithTimeout(`${base}/v1/tools/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...target.headers },
      body: JSON.stringify({ url: 'https://api-docs.deepseek.com/' }),
    });
    results.push({
      name: 'tools.fetch',
      endpoint: 'POST /v1/tools/fetch',
      status: res.status,
      ok: res.ok,
      note: summarizeBody(res.text),
    });
  }

  // 6. /v1/files with PDF + chat/completions reference
  {
    const pdf = createMinimalPdf();
    const form = new FormData();
    form.append('purpose', 'text_recognition');
    form.append('file', new Blob([Buffer.from(pdf)], { type: 'application/pdf' }), 'probe.pdf');
    const res = await fetchWithTimeout(`${base}/v1/files`, {
      method: 'POST',
      headers: { ...target.headers },
      body: form,
    });
    let fileId: string | null = null;
    if (res.ok) {
      try {
        const parsed = JSON.parse(res.text) as { id?: string };
        if (typeof parsed.id === 'string') fileId = parsed.id;
      } catch {
        // ignore
      }
    }
    results.push({
      name: 'files.upload (PDF)',
      endpoint: 'POST /v1/files (text_recognition)',
      status: res.status,
      ok: res.ok,
      note: summarizeBody(res.text),
    });

    if (fileId) {
      const chatRes = await fetchWithTimeout(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...target.headers },
        body: JSON.stringify({
          model: 'deepseek-flash',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'file', file_id: fileId },
                { type: 'text', text: 'PDF 里写的文本是什么？' },
              ],
            },
          ],
          max_tokens: 64,
          stream: false,
        }),
      });
      results.push({
        name: 'chat + file_id',
        endpoint: 'POST /v1/chat/completions (document file_id)',
        status: chatRes.status,
        ok: chatRes.ok,
        note: summarizeBody(chatRes.text),
      });

      await fetchWithTimeout(`${base}/v1/files/${encodeURIComponent(fileId)}`, {
        method: 'DELETE',
        headers: { ...target.headers },
      }).catch(() => undefined);
    }
  }

  // 7. /v1/tools/tts
  {
    const res = await fetchWithTimeout(`${base}/v1/tools/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...target.headers },
      body: JSON.stringify({ text: '你好', voice_id: 'stella', format: 'wav' }),
    });
    results.push({
      name: 'tools.tts',
      endpoint: 'POST /v1/tools/tts',
      status: res.status,
      ok: res.ok,
      note: res.ok ? `contentType=${res.contentType} bytes=${res.byteLength}` : summarizeBody(res.text),
    });
  }

  // 8. /v1/tools/asr
  {
    const wav = createSilentWav();
    const form = new FormData();
    form.append('file', new Blob([Buffer.from(wav)], { type: 'audio/wav' }), 'probe.wav');
    const res = await fetchWithTimeout(`${base}/v1/tools/asr`, {
      method: 'POST',
      headers: { ...target.headers },
      body: form,
    });
    results.push({
      name: 'tools.asr',
      endpoint: 'POST /v1/tools/asr',
      status: res.status,
      ok: res.ok,
      note: summarizeBody(res.text),
    });
  }

  return results;
}

async function main(): Promise<void> {
  const baseUrl = process.env.DEEPSEEK_BASE_URL?.trim() || 'https://api.deepseek.com';
  const inspectSse = process.argv.includes('--sse');
  const targets: AuthTarget[] = [];

  const accountToken = process.env.DSH_AUTH_TOKEN?.trim() || loadLocalAccountToken();
  if (accountToken) {
    targets.push({
      label: 'account',
      headers: { 'x-dsh-auth-token': accountToken },
      summary: `account(${accountToken.length})`,
    });
  }

  const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
  if (apiKey) {
    targets.push({
      label: 'apiKey',
      headers: { Authorization: `Bearer ${apiKey}` },
      summary: `apiKey(${apiKey.length})`,
    });
  }

  if (targets.length === 0) {
    console.error('未找到 ~/.dsh/.credentials.yaml 账号 token 或 DEEPSEEK_API_KEY，无法探测。');
    process.exitCode = 1;
    return;
  }

  for (const target of targets) {
    console.log(`\n=== Probe Target: ${target.label} [${target.summary}] -> ${baseUrl} ===`);
    const outcomes = await runSuite(baseUrl, target, inspectSse);
    for (const item of outcomes) {
      const tag = item.ok ? 'PASS' : 'FAIL';
      console.log(`[${tag}] ${item.name} (${item.endpoint}) -> HTTP ${item.status}\n${item.note}\n`);
    }
  }
}

void main();
