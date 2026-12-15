/**
 * 个人长期记忆（`<document>/workspace/MEMORY.md`）真机存储实现。
 * 严格避免从 `./memoryStorage` 做 runtime 值导入（防 Metro `.native.ts` 循环白屏）。
 */
import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';

import {
  MEMORY_WORKSPACE_REL_PATH,
  parseMemoryMarkdown,
  serializeMemoryMarkdown,
  type MemoryEntry,
  type MemoryState,
} from './memoryCore';

export type { MemoryEntry, MemoryState };

const MEMORY_ENABLED_KEY = 'dsh-palm.memory.enabled';
const MEMORY_AUTO_COLLECT_KEY = 'dsh-palm.memory.autoCollect';
const MEMORY_AUTO_OFF_MARKER = '.dsh-memory-auto-off';

function workspaceRoot(): Directory {
  const root = new Directory(Paths.document, 'workspace');
  if (!root.exists) root.create({ intermediates: true, idempotent: true });
  return root;
}

function memoryFile(): File {
  return new File(workspaceRoot(), MEMORY_WORKSPACE_REL_PATH);
}

function autoCollectOffMarker(): File {
  return new File(workspaceRoot(), MEMORY_AUTO_OFF_MARKER);
}

async function readMemoryEnabledFlag(): Promise<boolean> {
  try {
    const raw = await SecureStore.getItemAsync(MEMORY_ENABLED_KEY);
    if (raw === '0') return false;
    return true;
  } catch {
    return true;
  }
}

async function writeMemoryEnabledFlag(enabled: boolean): Promise<void> {
  try {
    await SecureStore.setItemAsync(MEMORY_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

async function readMemoryAutoCollectFlag(): Promise<boolean> {
  try {
    const raw = await SecureStore.getItemAsync(MEMORY_AUTO_COLLECT_KEY);
    if (raw === '0') return false;
    return true;
  } catch {
    return true;
  }
}

async function writeMemoryAutoCollectFlag(enabled: boolean): Promise<void> {
  try {
    await SecureStore.setItemAsync(MEMORY_AUTO_COLLECT_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
  // 同步工作区标记文件，让独立守护进程 dsh-light-daemon 零配置读取开关状态
  try {
    const marker = autoCollectOffMarker();
    if (enabled) {
      if (marker.exists) marker.delete();
    } else {
      marker.write('0');
    }
  } catch {
    // ignore
  }
}

export async function loadPersonalMemory(): Promise<MemoryState> {
  const [enabled, autoCollect] = await Promise.all([
    readMemoryEnabledFlag(),
    readMemoryAutoCollectFlag(),
  ]);
  try {
    const file = memoryFile();
    if (!file.exists) {
      return { enabled, autoCollect, entries: [] };
    }
    const text = await file.text();
    return { ...parseMemoryMarkdown(text, enabled), autoCollect };
  } catch {
    return { enabled, autoCollect, entries: [] };
  }
}

export async function savePersonalMemory(state: MemoryState): Promise<void> {
  const autoCollect = state.autoCollect !== false;
  await Promise.all([
    writeMemoryEnabledFlag(state.enabled),
    writeMemoryAutoCollectFlag(autoCollect),
  ]);
  try {
    const file = memoryFile();
    const md = serializeMemoryMarkdown(state.entries);
    file.write(md);
  } catch {
    // ignore
  }
}

export async function readRawMemoryMarkdown(): Promise<string> {
  try {
    const file = memoryFile();
    if (!file.exists) return serializeMemoryMarkdown([]);
    return await file.text();
  } catch {
    return serializeMemoryMarkdown([]);
  }
}

export async function writeRawMemoryMarkdown(markdown: string): Promise<MemoryState> {
  const [enabled, autoCollect] = await Promise.all([
    readMemoryEnabledFlag(),
    readMemoryAutoCollectFlag(),
  ]);
  const parsed = { ...parseMemoryMarkdown(markdown, enabled), autoCollect };
  try {
    const file = memoryFile();
    file.write(markdown);
  } catch {
    // ignore
  }
  return parsed;
}
