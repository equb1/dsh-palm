export interface RecordedAudio {
  path: string;
  uri: string;
  bytes: number;
  durationMs: number;
}

export interface SpeechRecognitionEvent {
  type: 'ready' | 'partial' | 'end' | 'result' | 'error';
  text?: string;
  code?: number;
  message?: string;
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

export async function cancelAudioRecord(): Promise<boolean> {
  return false;
}

export function onAudioAmplitude(_listener: (level: number) => void): () => void {
  return () => undefined;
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

export interface SpeechDialogResult {
  cancelled: boolean;
  text: string;
}

export async function isNativeSpeechAvailable(): Promise<boolean> {
  return false;
}

export async function isSpeechDialogAvailable(): Promise<boolean> {
  return false;
}

export async function launchSpeechDialog(_localeTag?: string): Promise<SpeechDialogResult | null> {
  return null;
}

export async function startSpeechRecognition(_localeTag?: string): Promise<boolean> {
  return false;
}

export async function stopSpeechRecognition(): Promise<{ text: string } | null> {
  return null;
}

export async function cancelSpeechRecognition(): Promise<boolean> {
  return false;
}

export function onSpeechRecognitionEvent(_listener: (event: SpeechRecognitionEvent) => void): () => void {
  return () => undefined;
}

export async function writeTempTtsWav(_bytes: Uint8Array, _turnId: string): Promise<string> {
  throw new Error('当前环境不支持原生音频播放');
}

export interface NativeAsrUploadParams {
  endpoint: string;
  authHeader?: string;
  fileUri: string;
  fileName: string;
  mimeType: string;
  model?: string;
  timeoutMs?: number;
}

export interface NativeTtsParams {
  endpoint: string;
  authHeader?: string;
  text: string;
  voiceId?: string;
  format?: 'wav' | 'pcm';
  turnId: string;
  timeoutMs?: number;
}

export const nativeSpeechHttpAvailable = false;

export async function uploadAudioMultipartNative(_params: NativeAsrUploadParams): Promise<string> {
  throw new Error('当前环境不支持原生音频上传');
}

export async function synthesizeTtsToFileNative(_params: NativeTtsParams): Promise<string> {
  throw new Error('当前环境不支持原生语音合成下载');
}
