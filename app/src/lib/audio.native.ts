import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';

import type { RecordedAudio } from './audio';

export type { RecordedAudio };

interface HostAudioNativeModule {
  requestAudioPermission?(): Promise<boolean>;
  startAudioRecord?(): Promise<boolean>;
  stopAudioRecord?(): Promise<RecordedAudio | null>;
  playAudioFile?(pathOrUri: string): Promise<boolean>;
  stopAudioPlayback?(): Promise<boolean>;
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

export async function writeTempTtsWav(bytes: Uint8Array, turnId: string): Promise<string> {
  const dir = new Directory(Paths.cache, 'tts');
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  const safeId = turnId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'turn';
  const file = new File(dir, `${safeId}-${Date.now()}.wav`);
  file.write(bytes);
  return file.uri;
}
