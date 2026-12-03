import type { DeepSeekVoiceId } from '../engine/light/speech';

export interface StoredSpeechConfig {
  baseURL: string;
  apiKey: string;
  model: string;
}

const KEY = 'dsh-palm.speech.config.v1';
const DS_SPEECH_KEY = 'dsh-palm.deepseek.speech.key.v1';
const DS_TTS_VOICE_KEY = 'dsh-palm.deepseek.tts.voice.v1';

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

export async function loadDeepSeekSpeechKey(): Promise<string | null> {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(DS_SPEECH_KEY) : null;
    const trimmed = raw?.trim() ?? '';
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

export async function saveDeepSeekSpeechKey(apiKey: string): Promise<void> {
  const trimmed = apiKey.trim();
  try {
    if (typeof localStorage !== 'undefined') {
      if (trimmed) localStorage.setItem(DS_SPEECH_KEY, trimmed);
      else localStorage.removeItem(DS_SPEECH_KEY);
    }
  } catch {
    // ignore
  }
}

export async function clearDeepSeekSpeechKey(): Promise<void> {
  await saveDeepSeekSpeechKey('');
}

export async function loadTtsVoice(): Promise<DeepSeekVoiceId> {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(DS_TTS_VOICE_KEY) : null;
    return raw === 'tide' ? 'tide' : 'stella';
  } catch {
    return 'stella';
  }
}

export async function saveTtsVoice(voice: DeepSeekVoiceId): Promise<void> {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DS_TTS_VOICE_KEY, voice);
    }
  } catch {
    // ignore
  }
}
