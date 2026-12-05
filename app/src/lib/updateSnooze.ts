import type { UpdatePromptSnooze } from './appRelease';

const KEY = 'dsh-palm.update.snooze.v1';

export async function loadUpdateSnooze(): Promise<UpdatePromptSnooze | null> {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UpdatePromptSnooze>;
    if (typeof parsed.fingerprint !== 'string' || typeof parsed.dismissedAt !== 'number') {
      return null;
    }
    return { fingerprint: parsed.fingerprint, dismissedAt: parsed.dismissedAt };
  } catch {
    return null;
  }
}

export async function saveUpdateSnooze(snooze: UpdatePromptSnooze): Promise<void> {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(KEY, JSON.stringify(snooze));
  } catch {
    /* ignore */
  }
}
