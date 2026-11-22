import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';

import type {
  NativeAsrUploadParams,
  NativeTtsParams,
  RecordedAudio,
  SpeechDialogResult,
  SpeechRecognitionEvent,
} from './audio';

export type {
  NativeAsrUploadParams,
  NativeTtsParams,
  RecordedAudio,
  SpeechDialogResult,
  SpeechRecognitionEvent,
};

interface HostAudioNativeModule {
  requestAudioPermission?(): Promise<boolean>;
  startAudioRecord?(): Promise<boolean>;
  stopAudioRecord?(): Promise<RecordedAudio | null>;
  cancelAudioRecord?(): Promise<boolean>;
  playAudioFile?(pathOrUri: string): Promise<boolean>;
  stopAudioPlayback?(): Promise<boolean>;
  isNativeSpeechAvailable?(): Promise<boolean>;
  isSpeechDialogAvailable?(): Promise<boolean>;
  launchSpeechDialog?(localeTag: string | null): Promise<{ cancelled?: boolean; text?: string } | null>;
  startSpeechRecognition?(localeTag: string | null): Promise<boolean>;
  stopSpeechRecognition?(): Promise<{ text?: string } | null>;
  cancelSpeechRecognition?(): Promise<boolean>;
  uploadAudioMultipart?(
    endpoint: string,
    authHeader: string | null,
    fileUri: string,
    fileName: string,
    mimeType: string,
    model: string | null,
    timeoutMs: number,
  ): Promise<string>;
  synthesizeTtsToFile?(
    endpoint: string,
    authHeader: string | null,
    text: string,
    voiceId: string,
    format: string,
    turnId: string,
    timeoutMs: number,
  ): Promise<string>;
}

const native: HostAudioNativeModule | null =
  Platform.OS === 'android'
    ? ((NativeModules.DshPalmHost as HostAudioNativeModule | undefined) ?? null)
    : null;

export const audioNativeAvailable = Boolean(
  native?.startAudioRecord && native?.stopAudioRecord && native?.playAudioFile,
);

export async function requestAudioPermission(): Promise<boolean> {
  if (!native?.requestAudioPermission) return false;
  try {
    return await native.requestAudioPermission();
  } catch {
    return false;
  }
}

export async function startAudioRecord(): Promise<boolean> {
  if (!native?.startAudioRecord) return false;
  return await native.startAudioRecord();
}

export async function stopAudioRecord(): Promise<RecordedAudio | null> {
  if (!native?.stopAudioRecord) return null;
  return await native.stopAudioRecord();
}

export async function cancelAudioRecord(): Promise<boolean> {
  if (!native?.cancelAudioRecord) return false;
  try {
    return Boolean(await native.cancelAudioRecord());
  } catch {
    return false;
  }
}

export function onAudioAmplitude(listener: (level: number) => void): () => void {
  if (Platform.OS !== 'android') return () => undefined;
  const sub = DeviceEventEmitter.addListener('dshPalmAudioAmplitude', (raw: unknown) => {
    const map = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const level = typeof map.level === 'number' && Number.isFinite(map.level) ? map.level : 0;
    listener(Math.max(0, Math.min(1, level)));
  });
  return () => sub.remove();
}

export async function playAudioFile(pathOrUri: string): Promise<boolean> {
  if (!native?.playAudioFile) return false;
  return await native.playAudioFile(pathOrUri);
}

export async function stopAudioPlayback(): Promise<boolean> {
  if (!native?.stopAudioPlayback) return false;
  try {
    return await native.stopAudioPlayback();
  } catch {
    return false;
  }
}

export function onAudioPlaybackEnded(listener: () => void): () => void {
  if (Platform.OS !== 'android') return () => undefined;
  const sub = DeviceEventEmitter.addListener('dshPalmAudioPlaybackEnded', listener);
  return () => sub.remove();
}

export async function isNativeSpeechAvailable(): Promise<boolean> {
  if (!native?.isNativeSpeechAvailable) return false;
  try {
    return Boolean(await native.isNativeSpeechAvailable());
  } catch {
    return false;
  }
}

export async function isSpeechDialogAvailable(): Promise<boolean> {
  if (!native?.isSpeechDialogAvailable) return false;
  try {
    return Boolean(await native.isSpeechDialogAvailable());
  } catch {
    return false;
  }
}

export async function launchSpeechDialog(localeTag = 'zh-CN'): Promise<SpeechDialogResult | null> {
  if (!native?.launchSpeechDialog) return null;
  const result = await native.launchSpeechDialog(localeTag);
  if (!result) return null;
  return {
    cancelled: Boolean(result.cancelled),
    text: typeof result.text === 'string' ? result.text.trim() : '',
  };
}

export async function startSpeechRecognition(localeTag = 'zh-CN'): Promise<boolean> {
  if (!native?.startSpeechRecognition) return false;
  return Boolean(await native.startSpeechRecognition(localeTag));
}

export async function stopSpeechRecognition(): Promise<{ text: string } | null> {
  if (!native?.stopSpeechRecognition) return null;
  const result = await native.stopSpeechRecognition();
  if (!result) return null;
  return { text: typeof result.text === 'string' ? result.text : '' };
}

export async function cancelSpeechRecognition(): Promise<boolean> {
  if (!native?.cancelSpeechRecognition) return false;
  try {
    return Boolean(await native.cancelSpeechRecognition());
  } catch {
    return false;
  }
}

export function onSpeechRecognitionEvent(listener: (event: SpeechRecognitionEvent) => void): () => void {
  if (Platform.OS !== 'android') return () => undefined;
  const sub = DeviceEventEmitter.addListener('dshPalmSpeechEvent', (raw: unknown) => {
    const map = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const type =
      map.type === 'ready' ||
      map.type === 'partial' ||
      map.type === 'end' ||
      map.type === 'result' ||
      map.type === 'error'
        ? map.type
        : 'error';
    listener({
      type,
      ...(typeof map.text === 'string' ? { text: map.text } : {}),
      ...(typeof map.code === 'number' ? { code: map.code } : {}),
      ...(typeof map.message === 'string' ? { message: map.message } : {}),
    });
  });
  return () => sub.remove();
}

export async function writeTempTtsWav(bytes: Uint8Array, turnId: string): Promise<string> {
  const dir = new Directory(Paths.cache, 'tts');
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  const safeId = turnId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'turn';
  const file = new File(dir, `${safeId}-${Date.now()}.wav`);
  file.write(bytes);
  return file.uri;
}

export const nativeSpeechHttpAvailable = Boolean(
  native?.uploadAudioMultipart && native?.synthesizeTtsToFile,
);

export async function uploadAudioMultipartNative(params: NativeAsrUploadParams): Promise<string> {
  if (!native?.uploadAudioMultipart) {
    throw new Error('原生音频上传通道不可用');
  }
  return await native.uploadAudioMultipart(
    params.endpoint,
    params.authHeader ?? null,
    params.fileUri,
    params.fileName,
    params.mimeType,
    params.model ?? null,
    params.timeoutMs ?? 30_000,
  );
}

export async function synthesizeTtsToFileNative(params: NativeTtsParams): Promise<string> {
  if (!native?.synthesizeTtsToFile) {
    throw new Error('原生语音合成下载通道不可用');
  }
  return await native.synthesizeTtsToFile(
    params.endpoint,
    params.authHeader ?? null,
    params.text,
    params.voiceId ?? 'stella',
    params.format ?? 'wav',
    params.turnId,
    params.timeoutMs ?? 45_000,
  );
}
