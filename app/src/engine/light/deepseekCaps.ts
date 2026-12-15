/**
 * DeepSeek 官方 API（Build-a-Chatbot）能力门控与鉴权辅助。
 *
 * 经 Phase 0 实测（scripts/probe-deepseek-chatbot.ts）：
 *  - 标准 API Key（Bearer）：支持全部接口；
 *  - DSH 账号模式（x-dsh-auth-token）：支持 /v1/models、chat/completions（含 title、
 *    deepseek_web_search、deepseek_read_url、{type:'file', file_id}）、/v1/tools/search、
 *    /v1/tools/fetch 与 /v1/files；但 /v1/tools/asr 与 /v1/tools/tts 返回 401 missing key。
 *  - 第三方 OpenAI 兼容渠道：不透传 DeepSeek 专属参数，防止 400/422。
 */
import type { LightModelConfig } from './types';

export function isDeepSeekEndpoint(baseURL: string): boolean {
  return /^https?:\/\/(?:[\w-]+\.)?deepseek\.com(?:[/:]|$)/i.test(baseURL.trim());
}

export function isDeepSeekAccountMode(config: Pick<LightModelConfig, 'authToken'>): boolean {
  return Boolean(config.authToken?.trim());
}

/** 从 baseURL（可能带 /v1 或 /chat/completions）提取根域名 */
export function deepSeekRootUrl(baseURL: string): string {
  return baseURL
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/v1$/i, '');
}

export function deepSeekAuthHeaders(
  config: Pick<LightModelConfig, 'apiKey' | 'authToken'>,
): Record<string, string> {
  const authToken = config.authToken?.trim();
  if (authToken) return { 'x-dsh-auth-token': authToken };
  const apiKey = config.apiKey?.trim();
  if (apiKey) return { Authorization: `Bearer ${apiKey}` };
  return {};
}

export function supportsDeepSeekTitle(config: Pick<LightModelConfig, 'baseURL'>): boolean {
  return isDeepSeekEndpoint(config.baseURL);
}

export function supportsDeepSeekWebTools(
  config: Pick<LightModelConfig, 'baseURL' | 'apiKey' | 'authToken'>,
): boolean {
  return isDeepSeekEndpoint(config.baseURL) && Boolean(config.authToken?.trim() || config.apiKey?.trim());
}

/** Chat Completions 内置服务端联网工具对 deepseek-flash（含带日期后缀版本如 deepseek-flash-1214 / deepseek-v4.1-flash-1214）开启 */
export function supportsDeepSeekBuiltinWebTools(
  config: Pick<LightModelConfig, 'baseURL' | 'apiKey' | 'authToken' | 'model'>,
): boolean {
  return (
    supportsDeepSeekWebTools(config) &&
    /^deepseek-(?:v4(?:\.\d+)?-)?flash(?:[-_]\d{4})?$/i.test(config.model.trim())
  );
}

/**
 * 归一化 DeepSeek 官方模型展示名：
 * DeepSeek 官方自 2026-12-14 起将 `deepseek-flash` 别名路由至最新 `DeepSeek-V4.1-Flash-1214`，
 * 若服务端目录返回的名称尚未带上日期后缀（如 `DeepSeek-V4.1-Flash` 或 `deepseek-flash`），
 * 自动补齐 `-1214` 后缀；若服务端已返回任意 4 位日期后缀（含未来新版），则完整保留原名。
 */
export function formatDeepSeekModelDisplayName(
  id: string,
  rawName?: string,
  providerOrBaseUrl?: string,
): string {
  const cleanId = id.trim();
  const cleanName = (rawName ?? '').trim() || cleanId;
  const isOfficial =
    !providerOrBaseUrl ||
    /deepseek/i.test(providerOrBaseUrl) ||
    /^light$/i.test(providerOrBaseUrl.trim());
  if (!isOfficial) return cleanName;
  if (/[-_]\d{4}\b/.test(cleanName) || /[-_]\d{4}\b/.test(cleanId)) {
    return cleanName;
  }
  if (/^deepseek-(?:v4\.1-)?flash$/i.test(cleanId) || /^deepseek-v4\.1-flash$/i.test(cleanName)) {
    return 'DeepSeek-V4.1-Flash-1214';
  }
  return cleanName;
}

export function supportsDeepSeekFilesApi(
  config: Pick<LightModelConfig, 'baseURL' | 'apiKey' | 'authToken'>,
): boolean {
  return isDeepSeekEndpoint(config.baseURL) && Boolean(config.authToken?.trim() || config.apiKey?.trim());
}

/** 语音工具端点（/v1/tools/asr & /v1/tools/tts）实测仅接受标准 API Key */
export function supportsDeepSeekSpeech(
  config: Pick<LightModelConfig, 'baseURL' | 'apiKey' | 'authToken'>,
): boolean {
  return (
    isDeepSeekEndpoint(config.baseURL) &&
    !isDeepSeekAccountMode(config) &&
    Boolean(config.apiKey?.trim())
  );
}
