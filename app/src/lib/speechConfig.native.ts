import * as SecureStore from 'expo-secure-store';

import type { DeepSeekVoiceId } from '../engine/light/speech';
import type { StoredSpeechConfig } from './speechConfig';

export type { StoredSpeechConfig };

const KEY = 'dsh-palm.speech.config.v1';
const DS_SPEECH_KEY = 'dsh-palm.deepseek.speech.key.v1';
const DS_TTS_VOICE_KEY = 'dsh-palm.deepseek.tts.voice.v1';

export async function loadSpeechConfig(): Promise<StoredSpeechConfig | null> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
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
    await SecureStore.setItemAsync(KEY, JSON.stringify(config));
  } catch {
    // ignore
  }
}

export async function clearSpeechConfig(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(KEY);
  } catch {
    // ignore
  }
}

export async function loadDeepSeekSpeechKey(): Promise<string | null> {
  try {
    const raw = await SecureStore.getItemAsync(DS_SPEECH_KEY);
    const trimmed = raw?.trim() ?? '';
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

export async function saveDeepSeekSpeechKey(apiKey: string): Promise<void> {
  const trimmed = apiKey.trim();
  try {
    if (trimmed) {
      await SecureStore.setItemAsync(DS_SPEECH_KEY, trimmed);
    } else {
      await SecureStore.deleteItemAsync(DS_SPEECH_KEY);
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
    const raw = await SecureStore.getItemAsync(DS_TTS_VOICE_KEY);
    return raw === 'tide' ? 'tide' : 'stella';
  } catch {
    return 'stella';
  }
}

export async function saveTtsVoice(voice: DeepSeekVoiceId): Promise<void> {
  try {
    await SecureStore.setItemAsync(DS_TTS_VOICE_KEY, voice);
  } catch {
    // ignore
  }
}
