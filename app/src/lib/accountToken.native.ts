import * as SecureStore from 'expo-secure-store';
import { File, Paths } from 'expo-file-system';
import { syncDshAccountGrant } from './host';

/** dsh 账号凭据：与完整引擎共用 `<filesDir>/home/.dsh/.credentials.yaml` */
const CREDENTIALS = new File(Paths.document, 'home/.dsh/.credentials.yaml');
/** App 内登录（轻引擎）拿到的 token：与完整引擎保持原子双向同步 */
const TOKEN_KEY = 'dsh-palm.deepseek.token';
const DEVICE_KEY = 'dsh-palm.deepseek.device';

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

/**
 * 解析 `records."deepseek-account-platform/default".payload.token`。
 *
 * 优先用 SecureStore 缓存的 token；
 * 没有的话再读完整引擎写的 .credentials.yaml，读到后回写 SecureStore。
 */
export async function loadAccountToken(): Promise<string | null> {
  try {
    const stored = await SecureStore.getItemAsync(TOKEN_KEY);
    if (stored && stored.trim().length > 0) return stored.trim();
  } catch {
    /* SecureStore 不可用时继续读文件 */
  }
  try {
    if (!CREDENTIALS.exists) return null;
    const text = await CREDENTIALS.text();
    const start = text.indexOf('deepseek-account-platform/default:');
    if (start < 0) return null;
    const block = text.slice(start);
    const match = block.match(/\btoken:\s*([^\n\r]+)/);
    if (!match) return null;
    const token = unquote(match[1] ?? '');
    if (token.length > 0) {
      // 读到了完整引擎写入的凭据，回写到 SecureStore，保持轻/完整双引擎一致
      try {
        await SecureStore.setItemAsync(TOKEN_KEY, token);
      } catch {
        // ignore
      }
      return token;
    }
    return null;
  } catch {
    return null;
  }
}

/** App 内登录成功：把 token 同时写入 SecureStore 与完整引擎的 .credentials.yaml (0600) */
export async function saveAccountToken(token: string): Promise<void> {
  try {
    await SecureStore.setItemAsync(TOKEN_KEY, token);
  } catch {
    // ignore
  }
  try {
    const deviceId = await loadDeepseekDeviceId();
    await syncDshAccountGrant(token, deviceId);
  } catch {
    // ignore
  }
}

export async function clearAccountToken(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(TOKEN_KEY);
  } catch {
    /* 已经没了就算了 */
  }
  try {
    await syncDshAccountGrant(null, null);
  } catch {
    // ignore
  }
}

/** 设备 id：auth_exchange 需要，随机生成一次后固定 */
export async function loadDeepseekDeviceId(): Promise<string | null> {
  try {
    const value = await SecureStore.getItemAsync(DEVICE_KEY);
    return value && value.trim().length > 0 ? value.trim() : null;
  } catch {
    return null;
  }
}

export async function saveDeepseekDeviceId(id: string): Promise<void> {
  try {
    await SecureStore.setItemAsync(DEVICE_KEY, id);
  } catch {
    /* 存不上就每次重新生成，不影响登录 */
  }
}
