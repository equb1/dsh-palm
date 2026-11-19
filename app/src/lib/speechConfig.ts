export interface StoredSpeechConfig {
  baseURL: string;
  apiKey: string;
  model: string;
}

const KEY = 'dsh-palm.speech.config.v1';

export async function loadSpeechConfig(): Promise<StoredSpeechConfig | null> {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSpeechConfig>;
    if (!parsed.baseURL || !parsed.apiKey) return null;
    return {
      baseURL: String(parsed.baseURL).trim(),
      apiKey: String(parsed.apiKey).trim(),
      model: typeof parsed.model === 'string' ? parsed.model.trim() : '',
    };
  } catch {
    return null;
  }
}

export async function saveSpeechConfig(config: StoredSpeechConfig): Promise<void> {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(KEY, JSON.stringify(config));
    }
  } catch {
    // ignore
  }
}

export async function clearSpeechConfig(): Promise<void> {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}
