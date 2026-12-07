import type { MemoryEntry, MemoryState } from './memoryCore';

export type { MemoryEntry, MemoryState };

let memState: MemoryState = { enabled: true, entries: [] };

export async function loadPersonalMemory(): Promise<MemoryState> {
  return { enabled: memState.enabled, entries: memState.entries.slice() };
}

export async function savePersonalMemory(state: MemoryState): Promise<void> {
  memState = { enabled: state.enabled, entries: state.entries.slice() };
}

export async function readRawMemoryMarkdown(): Promise<string> {
  const { serializeMemoryMarkdown } = await import('./memoryCore');
  return serializeMemoryMarkdown(memState.entries);
}

export async function writeRawMemoryMarkdown(markdown: string): Promise<MemoryState> {
  const { parseMemoryMarkdown } = await import('./memoryCore');
  memState = parseMemoryMarkdown(markdown, memState.enabled);
  return { enabled: memState.enabled, entries: memState.entries.slice() };
}
