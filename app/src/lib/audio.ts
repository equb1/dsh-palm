export interface RecordedAudio {
  path: string;
  uri: string;
  bytes: number;
  durationMs: number;
}

export const audioNativeAvailable = false;

export async function requestAudioPermission(): Promise<boolean> {
  return false;
}

export async function startAudioRecord(): Promise<boolean> {
  return false;
}

export async function stopAudioRecord(): Promise<RecordedAudio | null> {
  return null;
}

export async function playAudioFile(_pathOrUri: string): Promise<boolean> {
  return false;
}

export async function stopAudioPlayback(): Promise<boolean> {
  return false;
}

export function onAudioPlaybackEnded(_listener: () => void): () => void {
  return () => undefined;
}

export async function writeTempTtsWav(_bytes: Uint8Array, _turnId: string): Promise<string> {
  throw new Error('当前环境不支持原生音频播放');
}
