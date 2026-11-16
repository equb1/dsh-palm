/**
 * DeepSeek 语音能力客户端：
 *  - POST /v1/tools/asr（音频转文字）
 *  - POST /v1/tools/tts（文字合成语音 WAV）
 *
 * 注意：实测仅支持标准 DeepSeek API Key（Authorization: Bearer）；
 * DSH 账号 token（x-dsh-auth-token）会返回 401 missing key。
 */
import { deepSeekAuthHeaders, deepSeekRootUrl, supportsDeepSeekSpeech } from './deepseekCaps';
import type { LightModelConfig } from './types';

export const MAX_ASR_BYTES = 8 * 1024 * 1024;
export const MAX_TTS_CHARS = 10_000;

export type DeepSeekVoiceId = 'stella' | 'tide';

export interface AsrOptions {
  fileName?: string;
  mimeType?: string;
  bytes?: Uint8Array;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface TtsOptions {
  voiceId?: DeepSeekVoiceId;
  format?: 'wav' | 'pcm';
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export function speechUnsupportedHint(config: Pick<LightModelConfig, 'baseURL' | 'apiKey' | 'authToken'>): string | null {
  if (supportsDeepSeekSpeech(config)) return null;
  if (config.authToken?.trim()) {
    return '语音转写与朗读接口目前需要配置 DeepSeek API Key（官方账号登录模式暂不支持 /v1/tools/asr 与 /v1/tools/tts）';
  }
  return '语音转写与朗读仅在配置 DeepSeek API Key 后可用';
}

export async function transcribeAudioWithDeepSeek(
  config: LightModelConfig,
  fileUri: string,
  options: AsrOptions = {},
): Promise<string> {
  const hint = speechUnsupportedHint(config);
  if (hint) throw new Error(hint);

  const fetchImpl = options.fetchImpl ?? fetch;
  const form = new FormData();
  const fileName = options.fileName ?? 'recording.wav';
  const mimeType = options.mimeType ?? 'audio/wav';

  if (options.bytes) {
    if (options.bytes.byteLength > MAX_ASR_BYTES) {
      throw new Error('录音超过 8 MiB 上限');
    }
    const copy = new Uint8Array(options.bytes.byteLength);
    copy.set(options.bytes);
    form.append('file', new Blob([copy.buffer], { type: mimeType }), fileName);
  } else {
    const uri = fileUri.startsWith('file://') ? fileUri : `file://${fileUri}`;
    form.append('file', { uri, name: fileName, type: mimeType } as unknown as Blob);
  }

  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);

  try {
    const res = await fetchImpl(`${deepSeekRootUrl(config.baseURL)}/v1/tools/asr`, {
      method: 'POST',
      headers: deepSeekAuthHeaders(config),
      body: form as unknown as RequestInit['body'],
      signal: controller.signal as unknown as RequestInit['signal'],
    });
    const raw = await res.text();
    if (!res.ok) {
      let detail = raw.slice(0, 200);
      try {
        const parsed = JSON.parse(raw) as { error?: { message?: string }; message?: string };
        detail = parsed.error?.message || parsed.message || detail;
      } catch {
        // ignore
      }
      throw new Error(`语音识别失败（HTTP ${res.status}）：${detail}`);
    }
    const json = JSON.parse(raw) as { text?: unknown; transcript?: unknown };
    const text =
      typeof json.text === 'string'
        ? json.text
        : typeof json.transcript === 'string'
          ? json.transcript
          : '';
    return text.trim();
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

/** 清理 Markdown 标记以便语音更自然 */
export function normalizeTextForTts(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, '（代码段已略）')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_~>-]{1,3}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TTS_CHARS);
}

export async function synthesizeSpeechWithDeepSeek(
  config: LightModelConfig,
  rawText: string,
  options: TtsOptions = {},
): Promise<Uint8Array> {
  const hint = speechUnsupportedHint(config);
  if (hint) throw new Error(hint);

  const text = normalizeTextForTts(rawText);
  if (!text) throw new Error('没有可朗读的文本内容');

  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 45_000);

  try {
    const res = await fetchImpl(`${deepSeekRootUrl(config.baseURL)}/v1/tools/tts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...deepSeekAuthHeaders(config),
      },
      body: JSON.stringify({
        text,
        voice_id: options.voiceId ?? 'stella',
        format: options.format ?? 'wav',
      }),
      signal: controller.signal as unknown as RequestInit['signal'],
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let detail = errText.slice(0, 200);
      try {
        const parsed = JSON.parse(errText) as { error?: { message?: string }; message?: string };
        detail = parsed.error?.message || parsed.message || detail;
      } catch {
        // ignore
      }
      throw new Error(`语音合成失败（HTTP ${res.status}）：${detail}`);
    }
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}
