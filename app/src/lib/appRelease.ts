/**
 * 统一应用更新清单（完整安装包 APK + 同版本热更新 OTA）：
 *  - 优先检查是否有更高版本的完整安装包（含原生能力升级）；
 *  - 若当前安装包已是最新，则检查同 runtimeVersion 的热更新；
 *  - 两种更新均在弹窗中呈现清晰的中文更新内容，并做严格隐私脱敏（绝不暴露个人账号或仓库用户名）。
 */
import { compareDshVersions } from './dshRuntimeUpdate';

export const APP_RELEASE_MANIFEST_URLS: readonly string[] = [
  'https://cdn.jsdelivr.net/gh/equb1/dsh-palm@develop/releases/latest.json',
  'https://raw.githubusercontent.com/equb1/dsh-palm/develop/releases/latest.json',
] as const;

export interface AppOtaNotesInfo {
  runtimeVersion: string;
  title?: string;
  notes: string[];
  publishedAt?: string;
}

export interface AppReleaseManifest {
  version: string;
  versionCode?: number;
  apkUrl: string;
  sha256?: string;
  sizeBytes?: number;
  publishedAt?: string;
  title?: string;
  notes: string[];
  ota?: AppOtaNotesInfo;
}

export type UnifiedUpdateOffer =
  | {
      kind: 'apk';
      version: string;
      title: string;
      notes: string[];
      publishedAt?: string;
      apkUrl: string;
      sha256?: string;
      sizeBytes?: number;
    }
  | {
      kind: 'ota';
      version: string;
      title: string;
      notes: string[];
      publishedAt?: string;
      updateId?: string;
    };

export interface OtaCheckInput {
  available: boolean;
  updateId?: string;
  createdAt?: string;
  title?: string;
  notes?: string[];
}

const DEFAULT_FALLBACK_NOTES = ['包含体验优化与稳定性修复'];

/**
 * 脱敏清洗更新条目：移除可能误入的个人账号名、仓库链接、邮箱或原始 commit hash，
 * 确保弹窗中只展示干净面向用户的产品更新内容。
 */
export function sanitizeReleaseLine(line: string): string {
  return line
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/@?npcdyc(?:\/[a-z0-9._-]+)?/gi, '')
    .replace(/@?equb1(?:\/[a-z0-9._-]+)?/gi, '')
    .replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, '')
    .replace(/\b[0-9a-f]{40}\b/gi, '')
    .replace(/^[-*•·\s]+/, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/[（(]\s*[)）]/g, '')
    .trim();
}

export function sanitizeReleaseNotes(raw: unknown, fallback: readonly string[] = DEFAULT_FALLBACK_NOTES): string[] {
  const lines: string[] = [];
  if (typeof raw === 'string') {
    for (const part of raw.split(/\r?\n/)) {
      const cleaned = sanitizeReleaseLine(part);
      if (cleaned) lines.push(cleaned);
    }
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      for (const part of item.split(/\r?\n/)) {
        const cleaned = sanitizeReleaseLine(part);
        if (cleaned) lines.push(cleaned);
      }
    }
  }
  const deduped = Array.from(new Set(lines));
  return deduped.length > 0 ? deduped : [...fallback];
}

export function extractReleaseNotesFromManifest(manifest: unknown): {
  title?: string;
  notes: string[];
  publishedAt?: string;
} {
  if (!manifest || typeof manifest !== 'object') {
    return { notes: [] };
  }
  const m = manifest as Record<string, unknown>;
  const extra = m.extra && typeof m.extra === 'object' ? (m.extra as Record<string, unknown>) : undefined;
  const expoClient =
    extra?.expoClient && typeof extra.expoClient === 'object'
      ? (extra.expoClient as Record<string, unknown>)
      : undefined;
  const clientExtra =
    expoClient?.extra && typeof expoClient.extra === 'object'
      ? (expoClient.extra as Record<string, unknown>)
      : undefined;
  const metadata =
    m.metadata && typeof m.metadata === 'object' ? (m.metadata as Record<string, unknown>) : undefined;

  const candidate =
    clientExtra?.releaseNotes ??
    extra?.releaseNotes ??
    metadata?.releaseNotes ??
    m.releaseNotes;

  if (!candidate) return { notes: [] };
  if (typeof candidate === 'string' || Array.isArray(candidate)) {
    return { notes: sanitizeReleaseNotes(candidate, []) };
  }
  if (typeof candidate === 'object') {
    const obj = candidate as Record<string, unknown>;
    const title = typeof obj.title === 'string' ? sanitizeReleaseLine(obj.title) : '';
    const notes = sanitizeReleaseNotes(obj.items ?? obj.notes, []);
    const publishedAt = typeof obj.publishedAt === 'string' ? obj.publishedAt.trim() : '';
    return {
      ...(title ? { title } : {}),
      notes,
      ...(publishedAt ? { publishedAt } : {}),
    };
  }
  return { notes: [] };
}

export function parseAppReleaseManifest(raw: unknown): AppReleaseManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const version = typeof obj.version === 'string' ? obj.version.trim().replace(/^v/i, '') : '';
  const apkUrl = typeof obj.apkUrl === 'string' ? obj.apkUrl.trim() : '';
  if (!version || !/^https?:\/\//i.test(apkUrl)) return null;

  const versionCode =
    typeof obj.versionCode === 'number' && Number.isFinite(obj.versionCode)
      ? Math.floor(obj.versionCode)
      : undefined;
  const sha256 =
    typeof obj.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(obj.sha256.trim())
      ? obj.sha256.trim().toLowerCase()
      : undefined;
  const sizeBytes =
    typeof obj.sizeBytes === 'number' && Number.isFinite(obj.sizeBytes) && obj.sizeBytes > 0
      ? Math.floor(obj.sizeBytes)
      : undefined;
  const publishedAt = typeof obj.publishedAt === 'string' ? obj.publishedAt.trim() : undefined;
  const title = typeof obj.title === 'string' ? sanitizeReleaseLine(obj.title) : undefined;
  const notes = sanitizeReleaseNotes(obj.notes);

  let ota: AppOtaNotesInfo | undefined;
  if (obj.ota && typeof obj.ota === 'object') {
    const o = obj.ota as Record<string, unknown>;
    const rt = typeof o.runtimeVersion === 'string' ? o.runtimeVersion.trim() : '';
    const oNotes = sanitizeReleaseNotes(o.notes ?? o.items, []);
    if (rt && oNotes.length > 0) {
      const oTitle = typeof o.title === 'string' ? sanitizeReleaseLine(o.title) : '';
      const oPub = typeof o.publishedAt === 'string' ? o.publishedAt.trim() : '';
      ota = {
        runtimeVersion: rt,
        ...(oTitle ? { title: oTitle } : {}),
        notes: oNotes,
        ...(oPub ? { publishedAt: oPub } : {}),
      };
    }
  }

  return {
    version,
    ...(versionCode !== undefined ? { versionCode } : {}),
    apkUrl,
    ...(sha256 ? { sha256 } : {}),
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    ...(title ? { title } : {}),
    notes,
    ...(ota ? { ota } : {}),
  };
}

export function compareAppVersions(a: string, b: string): number {
  return compareDshVersions(a, b);
}

/**
 * 汇总「完整安装包」与「同版本热更新」检测结果：
 *  - 有更高版本的完整安装包 -> 优先返回完整包更新弹窗；
 *  - 否则若有同版本热更新 -> 返回热更新弹窗（优先用 manifest 自带日志，其次云端 ota 日志兜底）；
 *  - 均无更新 -> 返回 null。
 */
export function resolveUnifiedUpdateOffer(params: {
  currentVersion: string | null | undefined;
  currentRuntimeVersion?: string | null;
  releaseManifest?: AppReleaseManifest | null;
  otaCheck?: OtaCheckInput | null;
}): UnifiedUpdateOffer | null {
  const curVer = (params.currentVersion ?? '').trim();
  const curRt = (params.currentRuntimeVersion ?? curVer).trim();
  const rel = params.releaseManifest ?? null;

  if (rel && curVer && compareAppVersions(rel.version, curVer) > 0) {
    return {
      kind: 'apk',
      version: rel.version,
      title: rel.title || `发现新版本 v${rel.version}`,
      notes: sanitizeReleaseNotes(rel.notes),
      ...(rel.publishedAt ? { publishedAt: rel.publishedAt } : {}),
      apkUrl: rel.apkUrl,
      ...(rel.sha256 ? { sha256: rel.sha256 } : {}),
      ...(rel.sizeBytes !== undefined ? { sizeBytes: rel.sizeBytes } : {}),
    };
  }

  const ota = params.otaCheck;
  if (ota?.available) {
    const manifestNotes = sanitizeReleaseNotes(ota.notes, []);
    const cloudOtaNotes =
      rel?.ota && (!curRt || rel.ota.runtimeVersion === curRt)
        ? sanitizeReleaseNotes(rel.ota.notes, [])
        : [];
    const notes =
      manifestNotes.length > 0
        ? manifestNotes
        : cloudOtaNotes.length > 0
          ? cloudOtaNotes
          : [...DEFAULT_FALLBACK_NOTES];
    const title =
      (ota.title ? sanitizeReleaseLine(ota.title) : '') ||
      rel?.ota?.title ||
      `发现新热更新（v${curRt || curVer || '最新'}）`;
    const publishedAt = ota.createdAt || rel?.ota?.publishedAt;
    return {
      kind: 'ota',
      version: curRt || curVer || '最新',
      title,
      notes,
      ...(publishedAt ? { publishedAt } : {}),
      ...(ota.updateId ? { updateId: ota.updateId } : {}),
    };
  }

  return null;
}

export const AUTO_UPDATE_COOLDOWN_MS = 2 * 60_000;
export const AUTO_UPDATE_SNOOZE_MS = 24 * 60 * 60_000;

export interface UpdatePromptSnooze {
  fingerprint: string;
  dismissedAt: number;
}

/** 为一次更新弹窗生成唯一指纹：新版 APK 按 version，新 OTA 按 updateId */
export function updateOfferFingerprint(offer: UnifiedUpdateOffer): string {
  if (offer.kind === 'apk') return `apk:${offer.version}`;
  const key = offer.updateId?.trim() || `${offer.version}:${offer.publishedAt ?? ''}:${offer.title}`;
  return `ota:${key}`;
}

/**
 * 自动更新弹窗决策（纯函数，Node 可测）：
 * - 用户已对同一指纹点过「稍后再说」且在 24h 内 → `snoozed`（新版本/新 updateId 立刻打破静默）；
 * - 当前对话正在生成或等待审批 → `defer-busy`（延后到空闲再弹，不打断干活）；
 * - 其余情况 → `prompt` 立即主动弹出统一更新弹窗。
 */
export function shouldAutoPromptUpdate(params: {
  offer: UnifiedUpdateOffer;
  snooze?: UpdatePromptSnooze | null;
  now?: number;
  conversationBusy?: boolean;
}): 'prompt' | 'defer-busy' | 'snoozed' {
  const now = params.now ?? Date.now();
  const fp = updateOfferFingerprint(params.offer);
  if (
    params.snooze &&
    params.snooze.fingerprint === fp &&
    now - params.snooze.dismissedAt < AUTO_UPDATE_SNOOZE_MS
  ) {
    return 'snoozed';
  }
  if (params.conversationBusy) {
    return 'defer-busy';
  }
  return 'prompt';
}

export async function fetchLatestAppRelease(options?: {
  urls?: readonly string[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<AppReleaseManifest | null> {
  const urls = options?.urls ?? APP_RELEASE_MANIFEST_URLS;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 3_500;
  if (urls.length === 0) return null;

  // 并行竞速所有镜像源：任一源返回合法清单立即 resolve 并中止其余请求，最坏耗时从 16s 压到 3.5s
  return await new Promise<AppReleaseManifest | null>((resolve) => {
    let settled = false;
    let remaining = urls.length;
    const controllers: AbortController[] = [];

    const finish = (value: AppReleaseManifest | null): void => {
      if (settled) return;
      settled = true;
      for (const c of controllers) {
        try {
          c.abort();
        } catch {
          /* ignore */
        }
      }
      resolve(value);
    };

    for (const baseUrl of urls) {
      const controller = new AbortController();
      controllers.push(controller);
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const sep = baseUrl.includes('?') ? '&' : '?';
      void (async () => {
        try {
          const res = await fetchImpl(`${baseUrl}${sep}t=${Date.now()}`, {
            signal: controller.signal as unknown as RequestInit['signal'],
            headers: { Accept: 'application/json' },
          });
          if (!res.ok) return;
          const json = await res.json();
          const parsed = parseAppReleaseManifest(json);
          if (parsed) {
            finish(parsed);
          }
        } catch {
          // 忽略单源失败，等其余镜像源
        } finally {
          clearTimeout(timer);
          remaining -= 1;
          if (remaining <= 0 && !settled) {
            finish(null);
          }
        }
      })();
    }
  });
}
