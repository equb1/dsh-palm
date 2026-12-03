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

export interface DeepSeekVoiceOption {
  id: DeepSeekVoiceId;
  label: string;
  gender: '女声' | '男声';
  tagline: string;
}

/** DeepSeek 官方 /v1/tools/tts 内置音色（对齐 dsh-Go） */
export const DEEPSEEK_TTS_VOICES: readonly DeepSeekVoiceOption[] = [
  { id: 'stella', label: '海星', gender: '女声', tagline: '清澈自然 · 默认音色' },
  { id: 'tide', label: '暗潮', gender: '男声', tagline: '沉稳清晰 · 播报质感' },
] as const;

export function isDeepSeekVoiceId(value: unknown): value is DeepSeekVoiceId {
  return value === 'stella' || value === 'tide';
}

export function deepSeekVoiceLabel(voiceId: DeepSeekVoiceId): string {
  const found = DEEPSEEK_TTS_VOICES.find((v) => v.id === voiceId);
  return found ? `${found.label}（${found.gender}）` : '海星（女声）';
}

/** 生成稳定的 TTS 本地音频缓存键（同一段回复+同一音色再次点击 0ms 秒播） */
export function buildTtsCacheKey(voiceId: DeepSeekVoiceId, normalizedText: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const src = `${voiceId}\u0000${normalizedText}`;
  for (let i = 0; i < src.length; i += 1) {
    const code = src.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code + ((i & 0xff) << 8);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${voiceId}_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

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
  /** 从「设置 → API Key」保存的 DeepSeek 标准 API Key，全模式共用 ASR / TTS 兜底 */
  deepSeekApiKey?: string;
}

export interface ResolvedCloudAsrTarget {
  kind: 'deepseek' | 'openai-stt';
  baseURL: string;
  apiKey: string;
  model?: string;
}

export interface ResolvedDeepSeekTtsTarget {
  baseURL: string;
  apiKey: string;
}

export interface VoiceReadinessSummary {
  asr: {
    mode: 'cloud-deepseek' | 'cloud-openai' | 'offline' | 'system';
    ready: boolean;
    label: string;
    detail: string;
  };
  tts: {
    ready: boolean;
    source: 'dedicated' | 'primary' | 'shared' | 'none';
    label: string;
    detail: string;
    voiceId: DeepSeekVoiceId;
  };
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

/** 解析可用的自用语音 API Key 配置：优先独立语音配置，其次自动复用支持 STT 的主渠道 Key，最后兜底全局 DeepSeek API Key */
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
  if (primaryKey && primaryBase) {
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
  }

  const dsKey = config.deepSeekApiKey?.trim() ?? '';
  if (dsKey) {
    return {
      kind: 'deepseek',
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: dsKey,
    };
  }
  return null;
}

/** 解析可用的 DeepSeek TTS 朗读凭据（全模式通用：独立语音页 DeepSeek Key > 轻引擎 DeepSeek Key > 全局 DeepSeek API Key） */
export function resolveDeepSeekTtsTarget(
  config: CloudAsrConfigInput | null | undefined,
): ResolvedDeepSeekTtsTarget | null {
  if (!config) return null;
  const dedicatedKey = config.asrApiKey?.trim() ?? '';
  const dedicatedBase = config.asrBaseURL?.trim() ?? '';
  if (dedicatedKey && dedicatedBase && isDeepSeekEndpoint(dedicatedBase)) {
    return { baseURL: dedicatedBase, apiKey: dedicatedKey };
  }

  const primaryKey = config.apiKey?.trim() ?? '';
  const primaryBase = config.baseURL?.trim() ?? '';
  if (primaryKey && primaryBase && isDeepSeekEndpoint(primaryBase)) {
    return { baseURL: primaryBase, apiKey: primaryKey };
  }

  const dsKey = config.deepSeekApiKey?.trim() ?? '';
  if (dsKey) {
    return { baseURL: 'https://api.deepseek.com/v1', apiKey: dsKey };
  }
  return null;
}

/** 计算当前「语音输入」与「会话朗读」的实际生效链路，供设置页总览卡展示 */
export function computeVoiceReadiness(
  config: CloudAsrConfigInput | null | undefined,
  offlineAsr: { installed?: boolean; enabled?: boolean; readyForUse?: boolean } | null | undefined,
  ttsVoice: DeepSeekVoiceId = 'stella',
): VoiceReadinessSummary {
  const cloudAsr = resolveCloudAsrTarget(config);
  const offlineReady = Boolean(offlineAsr?.readyForUse || (offlineAsr?.installed && offlineAsr?.enabled));
  let asr: VoiceReadinessSummary['asr'];
  if (cloudAsr?.kind === 'deepseek') {
    asr = {
      mode: 'cloud-deepseek',
      ready: true,
      label: 'DeepSeek 云端直录',
      detail: '共用 DeepSeek API Key，按住或点击麦克风直接转写',
    };
  } else if (cloudAsr?.kind === 'openai-stt') {
    const lower = cloudAsr.baseURL.toLowerCase();
    const providerLabel = lower.includes('siliconflow')
      ? '硅基流动 SenseVoice'
      : lower.includes('groq.com')
        ? 'Groq Whisper'
        : '自定义云端语音';
    asr = {
      mode: 'cloud-openai',
      ready: true,
      label: providerLabel,
      detail: `应用内免弹窗直录${cloudAsr.model ? ` · ${cloudAsr.model}` : ''}`,
    };
  } else if (offlineReady) {
    asr = {
      mode: 'offline',
      ready: true,
      label: '本地离线 SenseVoice',
      detail: '端侧离线中英混读，免 Key 且无需网络',
    };
  } else {
    asr = {
      mode: 'system',
      ready: true,
      label: '系统语音输入（免 Key）',
      detail: '可选填自用语音 Key 或下载离线 SenseVoice 开启免弹窗直录',
    };
  }

  const ttsTarget = resolveDeepSeekTtsTarget(config);
  const voiceText = deepSeekVoiceLabel(ttsVoice);
  let tts: VoiceReadinessSummary['tts'];
  if (ttsTarget) {
    const dedicatedHit = Boolean(
      config?.asrApiKey?.trim() &&
        config?.asrBaseURL?.trim() &&
        isDeepSeekEndpoint(config.asrBaseURL),
    );
    const primaryHit =
      !dedicatedHit &&
      Boolean(
        config?.apiKey?.trim() &&
          config?.baseURL?.trim() &&
          isDeepSeekEndpoint(config.baseURL),
      );
    const source: 'dedicated' | 'primary' | 'shared' = dedicatedHit
      ? 'dedicated'
      : primaryHit
        ? 'primary'
        : 'shared';
    const sourceDetail =
      source === 'primary'
        ? '自动复用当前 DeepSeek 对话 Key · 全模式通用'
        : source === 'dedicated'
          ? '使用已配置的 DeepSeek 语音 Key · 全模式通用'
          : '自动复用统一 DeepSeek API Key · 切换模式不丢失';
    tts = {
      ready: true,
      source,
      label: `已就绪 · ${voiceText}`,
      detail: sourceDetail,
      voiceId: ttsVoice,
    };
  } else {
    tts = {
      ready: false,
      source: 'none',
      label: '需配置 DeepSeek Key',
      detail: '与对话共用同一把 DeepSeek sk-... Key，配置一次全模式通用',
      voiceId: ttsVoice,
    };
  }

  return { asr, tts };
}

export interface AsrOptions {
  fileName?: string;
  mimeType?: string;
  bytes?: Uint8Array;
  fetchImpl?: typeof fetch;
  /** Android 原生 multipart 上传通道（绕开 RN 0.88 FormDataPart 实现异常） */
  nativeUpload?: (params: {
    endpoint: string;
    authHeader?: string;
    fileUri: string;
    fileName: string;
    mimeType: string;
    model?: string;
    timeoutMs?: number;
  }) => Promise<string>;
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

/** 组装纯 RFC-7578 multipart/form-data 字节流，彻底规避 RN FormDataPart 兼容问题 */
export function buildMultipartAudioBody(params: {
  fileBytes: Uint8Array;
  fileName: string;
  mimeType: string;
  model?: string;
  boundary?: string;
}): { contentType: string; body: Uint8Array } {
  const boundary = params.boundary ?? `----DshPalmAsr${Date.now().toString(36)}`;
  const enc = new TextEncoder();
  const safeName = params.fileName.replace(/"/g, '') || 'recording.wav';
  const head = enc.encode(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${safeName}"\r\n` +
      `Content-Type: ${params.mimeType || 'audio/wav'}\r\n\r\n`,
  );
  const modelChunk = params.model
    ? enc.encode(
        `\r\n--${boundary}\r\n` +
          `Content-Disposition: form-data; name="model"\r\n\r\n` +
          params.model,
      )
    : new Uint8Array(0);
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(
    head.byteLength + params.fileBytes.byteLength + modelChunk.byteLength + tail.byteLength,
  );
  let offset = 0;
  body.set(head, offset);
  offset += head.byteLength;
  body.set(params.fileBytes, offset);
  offset += params.fileBytes.byteLength;
  if (modelChunk.byteLength > 0) {
    body.set(modelChunk, offset);
    offset += modelChunk.byteLength;
  }
  body.set(tail, offset);
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body,
  };
}

function parseAsrResponseText(raw: string): string {
  const json = JSON.parse(raw) as { text?: unknown; transcript?: unknown };
  const text =
    typeof json.text === 'string'
      ? json.text
      : typeof json.transcript === 'string'
        ? json.transcript
        : '';
  return text.trim();
}

async function postAsrMultipart(params: {
  endpoint: string;
  headers: Record<string, string>;
  model?: string;
  fileUri: string;
  options: AsrOptions;
}): Promise<string> {
  const { endpoint, headers, model, fileUri, options } = params;
  const fileName = options.fileName ?? 'recording.wav';
  const mimeType = options.mimeType ?? 'audio/wav';
  const timeoutMs = options.timeoutMs ?? 30_000;

  if (options.nativeUpload && !options.fetchImpl && !options.bytes) {
    const raw = await options.nativeUpload({
      endpoint,
      ...(headers.Authorization ? { authHeader: headers.Authorization } : {}),
      fileUri,
      fileName,
      mimeType,
      ...(model ? { model } : {}),
      timeoutMs,
    });
    return parseAsrResponseText(raw);
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  let reqHeaders: Record<string, string> = { ...headers };
  let reqBody: RequestInit['body'];

  if (options.bytes) {
    if (options.bytes.byteLength > MAX_ASR_BYTES) {
      throw new Error('录音超过 8 MiB 上限');
    }
    const multipart = buildMultipartAudioBody({
      fileBytes: options.bytes,
      fileName,
      mimeType,
      ...(model ? { model } : {}),
    });
    reqHeaders = { ...reqHeaders, 'Content-Type': multipart.contentType };
    reqBody = multipart.body as unknown as RequestInit['body'];
  } else {
    const form = new FormData();
    const uri = fileUri.startsWith('file://') ? fileUri : `file://${fileUri}`;
    form.append('file', { uri, name: fileName, type: mimeType } as unknown as Blob);
    if (model) {
      form.append('model', model);
    }
    reqBody = form as unknown as RequestInit['body'];
  }

  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: reqHeaders,
      body: reqBody,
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
    return parseAsrResponseText(raw);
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

export type WavHeaderInspection =
  | {
      kind: 'wav';
      needsPatch: boolean;
      expectedRiffSize: number;
      dataSizeOffset: number;
      dataPayloadOffset: number;
      expectedDataSize: number;
    }
  | { kind: 'json' }
  | { kind: 'other' };

function readAscii4(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

export function encodeUint32LE(value: number): Uint8Array {
  const clamped = Math.max(0, Math.min(0xffffffff, Math.floor(value))) >>> 0;
  return new Uint8Array([
    clamped & 0xff,
    (clamped >>> 8) & 0xff,
    (clamped >>> 16) & 0xff,
    (clamped >>> 24) & 0xff,
  ]);
}

/**
 * 检测 WAV 头部是否存在流式占位长度（如 0xFFFFFFFF / 0x7FFFFFFF / 0 或与真实文件大小不符）。
 * DeepSeek `/v1/tools/tts` 在 HTTP 流式返回 WAV 时无法预先知晓总长度，Android MediaPlayer
 * 对流式占位长度会直接抛出 `Prepare failed.: status=0x1`，必须在播放前回填准确字节数。
 */
export function inspectWavHeader(headerBytes: Uint8Array, totalFileSize: number): WavHeaderInspection {
  if (headerBytes.byteLength >= 12 && readAscii4(headerBytes, 0) === 'RIFF' && readAscii4(headerBytes, 8) === 'WAVE') {
    let offset = 12;
    while (offset + 8 <= headerBytes.byteLength) {
      const id = readAscii4(headerBytes, offset);
      const chunkSize = readUint32LE(headerBytes, offset + 4);
      if (id === 'data') {
        const dataSizeOffset = offset + 4;
        const dataPayloadOffset = offset + 8;
        const declaredRiffSize = readUint32LE(headerBytes, 4);
        const expectedRiffSize = Math.min(0xfffffffe, Math.max(0, totalFileSize - 8));
        const expectedDataSize = Math.min(0xfffffffe, Math.max(0, totalFileSize - dataPayloadOffset));
        const isSentinel = (n: number): boolean => n === 0 || n === 0xffffffff || n === 0x7fffffff;
        const needsPatch =
          totalFileSize >= dataPayloadOffset &&
          (isSentinel(declaredRiffSize) ||
            declaredRiffSize !== expectedRiffSize ||
            isSentinel(chunkSize) ||
            chunkSize !== expectedDataSize);
        return {
          kind: 'wav',
          needsPatch,
          expectedRiffSize,
          dataSizeOffset,
          dataPayloadOffset,
          expectedDataSize,
        };
      }
      if (chunkSize === 0xffffffff || chunkSize === 0x7fffffff || chunkSize > totalFileSize) {
        break;
      }
      offset += 8 + chunkSize + (chunkSize & 1);
    }
    return { kind: 'other' };
  }

  // 检测服务端是否在 200 响应体中返回了 JSON 错误对象
  let firstNonWs = 0;
  while (
    firstNonWs < headerBytes.byteLength &&
    (headerBytes[firstNonWs] === 0x20 ||
      headerBytes[firstNonWs] === 0x09 ||
      headerBytes[firstNonWs] === 0x0a ||
      headerBytes[firstNonWs] === 0x0d)
  ) {
    firstNonWs += 1;
  }
  if (firstNonWs < headerBytes.byteLength && headerBytes[firstNonWs] === 0x7b) {
    return { kind: 'json' };
  }
  return { kind: 'other' };
}

/** 修复内存中的流式 WAV 字节流头部长度；非 WAV 或已合法则原样返回 */
export function repairWavHeaderBytes(bytes: Uint8Array): Uint8Array {
  const inspection = inspectWavHeader(bytes, bytes.byteLength);
  if (inspection.kind !== 'wav' || !inspection.needsPatch) return bytes;
  const patched = new Uint8Array(bytes);
  patched.set(encodeUint32LE(inspection.expectedRiffSize), 4);
  patched.set(encodeUint32LE(inspection.expectedDataSize), inspection.dataSizeOffset);
  return patched;
}

export async function synthesizeSpeechWithDeepSeek(
  config: LightModelConfig | CloudAsrConfigInput,
  rawText: string,
  options: TtsOptions = {},
): Promise<Uint8Array> {
  const target = resolveDeepSeekTtsTarget(config);
  if (!target) {
    const hasAccount = Boolean('authToken' in config && config.authToken?.trim());
    throw new Error(
      hasAccount
        ? '朗读接口需要配置 DeepSeek API Key（官方账号登录模式暂不支持 /v1/tools/tts，可在「设置 → API Key」填写）'
        : '请先在「设置 → API Key」或「模型提供商 → 语音转文字」配置 DeepSeek API Key 后再朗读',
    );
  }

  const text = normalizeTextForTts(rawText);
  if (!text) throw new Error('没有可朗读的文本内容');

  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 45_000);

  try {
    const res = await fetchImpl(`${deepSeekRootUrl(target.baseURL)}/v1/tools/tts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${target.apiKey}`,
      },
      body: JSON.stringify({
        text,
        voice_id: options.voiceId ?? 'stella',
        format: options.format ?? 'wav',
        filter_markdown: true,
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
    return repairWavHeaderBytes(new Uint8Array(buf));
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}
