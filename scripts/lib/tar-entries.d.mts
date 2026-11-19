export function normalizeTarEntry(entry: string): string;
export function listTarEntries(archive: string, options?: { maxBuffer?: number }): Set<string>;
