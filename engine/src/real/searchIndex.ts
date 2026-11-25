import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { SessionSearchHit } from '../../../app/src/protocol';
import { readSessionLogBuffer } from './logReader';
import { projectRecords } from './project';
import type { SessionLogFile } from './sessionFs';
import { buildSessionSearchText, matchSessionText } from './sessionSearch';

export interface SearchIndexEntry {
  sessionId: string;
  path: string;
  mtimeMs: number;
  size: number;
  title: string;
  updatedAt: number;
  text: string;
}

interface SearchIndexDiskPayload {
  version: number;
  entries: Record<string, SearchIndexEntry>;
}

const INDEX_VERSION = 1;

export interface SearchableSessionItem {
  sessionId: string;
  title: string;
  updatedAt: number;
  running: boolean;
}

export class SessionSearchIndex {
  private readonly indexPath: string;
  private entries = new Map<string, SearchIndexEntry>();
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  lastStats = { hits: 0, misses: 0 };

  constructor(dshHome: string) {
    this.indexPath = join(dshHome, 'search-index.json');
  }

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      try {
        const raw = await readFile(this.indexPath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<SearchIndexDiskPayload>;
        if (parsed && parsed.version === INDEX_VERSION && parsed.entries && typeof parsed.entries === 'object') {
          for (const [sessionId, entry] of Object.entries(parsed.entries)) {
            if (
              entry &&
              typeof entry.path === 'string' &&
              typeof entry.mtimeMs === 'number' &&
              typeof entry.size === 'number' &&
              typeof entry.text === 'string'
            ) {
              this.entries.set(sessionId, {
                sessionId,
                path: entry.path,
                mtimeMs: entry.mtimeMs,
                size: entry.size,
                title: typeof entry.title === 'string' ? entry.title : '',
                updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0,
                text: entry.text,
              });
            }
          }
        }
      } catch {
        // 首次建索引或索引损坏时从空开始重建
      } finally {
        this.loaded = true;
        this.loadPromise = null;
      }
    })();
    return this.loadPromise;
  }

  private async flush(): Promise<void> {
    const payload: SearchIndexDiskPayload = {
      version: INDEX_VERSION,
      entries: Object.fromEntries(this.entries.entries()),
    };
    const dir = dirname(this.indexPath);
    await mkdir(dir, { recursive: true }).catch(() => undefined);
    const tmpPath = `${this.indexPath}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmpPath, JSON.stringify(payload), 'utf8');
    await rename(tmpPath, this.indexPath).catch(async () => {
      await writeFile(this.indexPath, JSON.stringify(payload), 'utf8');
    });
  }

  invalidate(sessionId: string): void {
    this.entries.delete(sessionId);
  }

  async search(options: {
    query: string;
    limit: number;
    items: SearchableSessionItem[];
    tombstones?: Set<string>;
    resolveLog: (item: SearchableSessionItem) => Promise<SessionLogFile | null>;
    readLogBuffer: (path: string) => Promise<Buffer>;
  }): Promise<SessionSearchHit[]> {
    await this.ensureLoaded();
    const q = options.query.trim().toLowerCase();
    const tombstones = options.tombstones ?? new Set<string>();
    const activeIds = new Set<string>();
    const results: SessionSearchHit[] = [];
    let dirty = false;
    let hits = 0;
    let misses = 0;

    for (const item of options.items) {
      if (tombstones.has(item.sessionId)) continue;
      activeIds.add(item.sessionId);
      const log = await options.resolveLog(item).catch(() => null);
      if (!log) continue;

      let entry = this.entries.get(item.sessionId);
      const isFresh =
        entry !== undefined &&
        entry.path === log.path &&
        entry.mtimeMs === log.mtimeMs &&
        entry.size === log.size;

      if (isFresh && entry) {
        hits += 1;
        if (entry.title !== item.title || entry.updatedAt !== item.updatedAt) {
          entry = { ...entry, title: item.title, updatedAt: item.updatedAt };
          this.entries.set(item.sessionId, entry);
          dirty = true;
        }
      } else {
        misses += 1;
        let buffer: Buffer;
        try {
          buffer = await options.readLogBuffer(log.path);
        } catch {
          continue;
        }
        let text = '';
        try {
          const records = readSessionLogBuffer(buffer);
          const projected = projectRecords(records, { finalizeUnfinished: !item.running });
          text = buildSessionSearchText(
            [item.title, projected.title ?? ''].filter(Boolean).join('\n'),
            projected.turns,
          );
        } catch {
          continue;
        }
        entry = {
          sessionId: item.sessionId,
          path: log.path,
          mtimeMs: log.mtimeMs,
          size: log.size,
          title: item.title,
          updatedAt: item.updatedAt,
          text,
        };
        this.entries.set(item.sessionId, entry);
        dirty = true;
      }

      const searchable = entry.title === item.title ? entry.text : `${item.title}\n${entry.text}`;
      const match = matchSessionText(searchable, q);
      if (!match) continue;
      results.push({
        sessionId: item.sessionId,
        title: item.title,
        snippet: match.snippet,
        updatedAt: item.updatedAt,
        matches: match.matches,
      });
    }

    for (const existingId of this.entries.keys()) {
      if (tombstones.has(existingId) || !activeIds.has(existingId)) {
        this.entries.delete(existingId);
        dirty = true;
      }
    }

    this.lastStats = { hits, misses };
    if (dirty) {
      await this.flush().catch(() => undefined);
    }

    results.sort((a, b) => b.updatedAt - a.updatedAt);
    return results.slice(0, options.limit);
  }
}
