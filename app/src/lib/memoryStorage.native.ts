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

function memoryFile(): File {
  const root = new Directory(Paths.document, 'workspace');
  if (!root.exists) root.create({ intermediates: true, idempotent: true });
  return new File(root, MEMORY_WORKSPACE_REL_PATH);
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

export async function loadPersonalMemory(): Promise<MemoryState> {
  const enabled = await readMemoryEnabledFlag();
  try {
    const file = memoryFile();
    if (!file.exists) {
      return { enabled, entries: [] };
    }
    const text = await file.text();
    return parseMemoryMarkdown(text, enabled);
  } catch {
    return { enabled, entries: [] };
  }
}

export async function savePersonalMemory(state: MemoryState): Promise<void> {
  await writeMemoryEnabledFlag(state.enabled);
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
  const enabled = await readMemoryEnabledFlag();
  const parsed = parseMemoryMarkdown(markdown, enabled);
  try {
    const file = memoryFile();
    file.write(markdown);
  } catch {
    // ignore
  }
  return parsed;
}
