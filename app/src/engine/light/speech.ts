/**
 * 云端语音能力客户端（全模式共用）：
 *  - DeepSeek 标准 API Key：POST /v1/tools/asr（转写）与 /v1/tools/tts（朗读）
 *  - 第三方 / 自用 OpenAI 兼容语音（如 硅基流动 SenseVoiceSmall、Groq Whisper、OpenAI Whisper）：
 *    POST {baseURL}/audio/transcriptions
 *
 * 注意：DeepSeek /v1/tools/asr 仅支持 sk-... 标准 API Key；账号 token（x-dsh-auth-token）会返回 401。
 */
import {
  deepSeekAuthHeaders,
  deepSeekRootUrl,
  isDeepSeekEndpoint,
  supportsDeepSeekSpeech,
} from './deepseekCaps';
import type { LightModelConfig } from './types';

export const MAX_ASR_BYTES = 8 * 1024 * 1024;
export const MAX_TTS_CHARS = 10_000;

export type DeepSeekVoiceId = 'stella' | 'tide';

export interface SpeechProviderPreset {
  id: 'siliconflow' | 'groq' | 'deepseek' | 'openai';
  label: string;
  baseURL: string;
  model: string;
  hint: string;
}

export const SPEECH_PROVIDER_PRESETS: readonly SpeechProviderPreset[] = [
  {
    id: 'siliconflow',
    label: '硅基流动 (免费 SenseVoice)',
    baseURL: 'https://api.siliconflow.cn/v1',
    model: 'FunAudioLLM/SenseVoiceSmall',
    hint: '注册送额度且 SenseVoiceSmall 免费层支持高精中英混读',
  },
  {
    id: 'groq',
    label: 'Groq (Whisper Turbo)',
    baseURL: 'https://api.groq.com/openai/v1',
    model: 'whisper-large-v3-turbo',
    hint: '注册免费 API Key 即可高速转写',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek 官方',
    baseURL: 'https://api.deepseek.com/v1',
    model: '',
    hint: '需 DeepSeek sk-... 付费 API Key（不支持账号 OAuth 登录态）',
  },
  {
    id: 'openai',
    label: 'OpenAI / 自定义兼容',
    baseURL: 'https://api.openai.com/v1',
    model: 'whisper-1',
    hint: '标准 OpenAI /audio/transcriptions 接口',
  },
] as const;

export interface CloudAsrConfigInput {
  baseURL?: string;
  apiKey?: string;
  authToken?: string;
  asrBaseURL?: string;
  asrApiKey?: string;
  asrModel?: string;
}

export interface ResolvedCloudAsrTarget {
  kind: 'deepseek' | 'openai-stt';
  baseURL: string;
  apiKey: string;
  model?: string;
}

export function defaultAsrModelForBaseUrl(baseURL: string): string {
  const lower = baseURL.toLowerCase();
  if (lower.includes('siliconflow')) return 'FunAudioLLM/SenseVoiceSmall';
  if (lower.includes('groq.com')) return 'whisper-large-v3-turbo';
  return 'whisper-1';
}

function normalizeSttBaseUrl(baseURL: string): string {
  const trimmed = baseURL.trim().replace(/\/+$/, '').replace(/\/audio\/transcriptions$/i, '');
  if (/\/v1$/i.test(trimmed)) return trimmed;
  return `${trimmed}/v1`;
}

function isKnownSttBaseUrl(baseURL: string): boolean {
  return /siliconflow|groq\.com|openai\.com/i.test(baseURL);
}

/** 解析可用的自用语音 API Key 配置：优先独立语音配置，其次自动复用支持 STT 的主渠道 Key */
export function resolveCloudAsrTarget(
  config: CloudAsrConfigInput | null | undefined,
): ResolvedCloudAsrTarget | null {
  if (!config) return null;
  const dedicatedKey = config.asrApiKey?.trim() ?? '';
  const dedicatedBase = config.asrBaseURL?.trim() ?? '';
  if (dedicatedKey && dedicatedBase) {
    if (isDeepSeekEndpoint(dedicatedBase)) {
      return { kind: 'deepseek', baseURL: dedicatedBase, apiKey: dedicatedKey };
    }
    return {
      kind: 'openai-stt',
      baseURL: normalizeSttBaseUrl(dedicatedBase),
      apiKey: dedicatedKey,
      model: config.asrModel?.trim() || defaultAsrModelForBaseUrl(dedicatedBase),
    };
  }

  const primaryKey = config.apiKey?.trim() ?? '';
  const primaryBase = config.baseURL?.trim() ?? '';
  if (!primaryKey || !primaryBase) return null;
  if (isDeepSeekEndpoint(primaryBase)) {
    return { kind: 'deepseek', baseURL: primaryBase, apiKey: primaryKey };
  }
  if (isKnownSttBaseUrl(primaryBase)) {
    return {
      kind: 'openai-stt',
      baseURL: normalizeSttBaseUrl(primaryBase),
      apiKey: primaryKey,
      model: config.asrModel?.trim() || defaultAsrModelForBaseUrl(primaryBase),
    };
  }
  return null;
}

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

async function postAsrMultipart(params: {
  endpoint: string;
  headers: Record<string, string>;
  model?: string;
  fileUri: string;
  options: AsrOptions;
}): Promise<string> {
  const { endpoint, headers, model, fileUri, options } = params;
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
  if (model) {
    form.append('model', model);
  }

  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);

  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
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

export async function transcribeAudioWithCloudAsr(
  config: CloudAsrConfigInput,
  fileUri: string,
  options: AsrOptions = {},
): Promise<string> {
  const target = resolveCloudAsrTarget(config);
  if (!target) {
    throw new Error('未配置可用的自用语音 API Key（支持硅基流动 / Groq / DeepSeek）');
  }
  const endpoint =
    target.kind === 'deepseek'
      ? `${deepSeekRootUrl(target.baseURL)}/v1/tools/asr`
      : `${target.baseURL}/audio/transcriptions`;
  return postAsrMultipart({
    endpoint,
    headers: { Authorization: `Bearer ${target.apiKey}` },
    ...(target.model ? { model: target.model } : {}),
    fileUri,
    options,
  });
}

export async function transcribeAudioWithDeepSeek(
  config: LightModelConfig,
  fileUri: string,
  options: AsrOptions = {},
): Promise<string> {
  const hint = speechUnsupportedHint(config);
  if (hint) throw new Error(hint);
  return postAsrMultipart({
    endpoint: `${deepSeekRootUrl(config.baseURL)}/v1/tools/asr`,
    headers: deepSeekAuthHeaders(config),
    fileUri,
    options,
  });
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
