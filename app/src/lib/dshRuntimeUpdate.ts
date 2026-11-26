/**
 * DSH 完整模式内核独立热更新（Runtime OTA）协议与版本比较。
 *
 * 与 Expo EAS OTA 互补：
 * - EAS OTA 更新 App 前端界面与快速模式；
 * - DSH Runtime OTA 独立拉取并校验裁剪后的 linux-arm64 `/opt/dsh/node_modules` 层
 *   与最新 `plugin-compat.json`，通过 proot bind 覆盖生效，失败自动回滚到 APK 内置版本。
 */

export const DEFAULT_DSH_RUNTIME_MANIFEST_URL =
  'https://github.com/equb1/dsh-palm/releases/download/dsh-runtime-latest/dsh-runtime-latest.json';

export interface DshRuntimeManifest {
  version: string;
  tarUrl: string;
  sha256: string;
  bytes: number;
  publishedAt: string;
  pluginCompatUrl?: string;
  notes?: string;
}

export interface DshRuntimeUpdateCheck {
  currentVersion: string;
  latest?: DshRuntimeManifest;
  hasUpdate: boolean;
  manifestUrl: string;
  error?: string;
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  pre: Array<number | string>;
}

function parseVersion(raw: string): ParsedSemver | null {
  const clean = raw.trim().replace(/^v/i, '');
  const match = clean.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/);
  if (!match) return null;
  const pre = match[4]
    ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : [];
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre,
  };
}

/**
 * 比较两个 DSH 版本号（语义化版本 + 预发布号，例如 0.2.2-rc.5 < 0.2.2 < 0.2.3-alpha.1 < 0.2.3）。
 * 返回值：> 0 表示 a > b，< 0 表示 a < b，0 表示相等。
 */
export function compareDshVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return a.trim().localeCompare(b.trim());
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  // 正式版 > 预发布版
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  const len = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < len; i += 1) {
    const ia = pa.pre[i];
    const ib = pb.pre[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    if (ia === ib) continue;
    if (typeof ia === 'number' && typeof ib === 'number') return ia - ib;
    if (typeof ia === 'number') return -1;
    if (typeof ib === 'number') return 1;
    return ia.localeCompare(ib);
  }
  return 0;
}

export function parseRuntimeManifest(raw: unknown): DshRuntimeManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const version = typeof obj.version === 'string' ? obj.version.trim() : '';
  const tarUrl = typeof obj.tarUrl === 'string' ? obj.tarUrl.trim() : '';
  const sha256 = typeof obj.sha256 === 'string' ? obj.sha256.trim().toLowerCase() : '';
  const bytes = typeof obj.bytes === 'number' && Number.isFinite(obj.bytes) ? obj.bytes : 0;
  const publishedAt = typeof obj.publishedAt === 'string' ? obj.publishedAt.trim() : '';
  if (!version || !/^https?:\/\//i.test(tarUrl) || !/^[0-9a-f]{64}$/.test(sha256)) {
    return null;
  }
  const pluginCompatUrl =
    typeof obj.pluginCompatUrl === 'string' && /^https?:\/\//i.test(obj.pluginCompatUrl.trim())
      ? obj.pluginCompatUrl.trim()
      : undefined;
  const notes = typeof obj.notes === 'string' && obj.notes.trim() ? obj.notes.trim() : undefined;
  return {
    version,
    tarUrl,
    sha256,
    bytes,
    publishedAt,
    ...(pluginCompatUrl ? { pluginCompatUrl } : {}),
    ...(notes ? { notes } : {}),
  };
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

export async function checkDshRuntimeUpdate(
  currentVersion: string,
  manifestUrl = DEFAULT_DSH_RUNTIME_MANIFEST_URL,
  timeoutMs = 12_000,
): Promise<DshRuntimeUpdateCheck> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${manifestUrl}?t=${Date.now()}`, {
      signal: controller.signal as unknown as undefined,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return {
        currentVersion,
        hasUpdate: false,
        manifestUrl,
        error:
          res.status === 404
            ? '云端尚未发布新版 DSH 运行时包（首次自动巡检构建完成后即可在线检测）'
            : `检查失败（HTTP ${res.status}）`,
      };
    }
    const json = await res.json();
    const manifest = parseRuntimeManifest(json);
    if (!manifest) {
      return {
        currentVersion,
        hasUpdate: false,
        manifestUrl,
        error: '云端运行时清单格式无效或缺少 SHA-256 校验值',
      };
    }
    const hasUpdate = compareDshVersions(manifest.version, currentVersion) > 0;
    return {
      currentVersion,
      latest: manifest,
      hasUpdate,
      manifestUrl,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      currentVersion,
      hasUpdate: false,
      manifestUrl,
      error: /abort/i.test(msg) ? '检查超时，请检查网络连接后重试' : `网络不可达：${msg}`,
    };
  } finally {
    clearTimeout(timer);
  }
}
