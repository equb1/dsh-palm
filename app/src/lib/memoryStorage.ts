import type { MemoryEntry, MemoryState } from './memoryCore';

export type { MemoryEntry, MemoryState };

let memState: MemoryState = { enabled: true, autoCollect: true, entries: [] };

export async function loadPersonalMemory(): Promise<MemoryState> {
  return {
    enabled: memState.enabled,
    autoCollect: memState.autoCollect !== false,
    entries: memState.entries.slice(),
  };
}

export async function savePersonalMemory(state: MemoryState): Promise<void> {
  memState = {
    enabled: state.enabled,
    autoCollect: state.autoCollect !== false,
    entries: state.entries.slice(),
  };
}

export async function readRawMemoryMarkdown(): Promise<string> {
  const { serializeMemoryMarkdown } = await import('./memoryCore');
  return serializeMemoryMarkdown(memState.entries);
}

export async function writeRawMemoryMarkdown(markdown: string): Promise<MemoryState> {
  const { parseMemoryMarkdown } = await import('./memoryCore');
  const parsed = parseMemoryMarkdown(markdown, memState.enabled);
  memState = { ...parsed, autoCollect: memState.autoCollect !== false };
  return {
    enabled: memState.enabled,
    autoCollect: memState.autoCollect !== false,
    entries: memState.entries.slice(),
  };
}
