import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';
import { Directory, File, FileMode, Paths } from 'expo-file-system';

import {
  encodeUint32LE,
  inspectWavHeader,
  repairWavHeaderBytes,
} from '../engine/light/speech';
import type {
  AudioPlaybackStateEvent,
  NativeAsrUploadParams,
  NativeStreamTtsParams,
  NativeTtsParams,
  RecordedAudio,
  SpeechDialogResult,
  SpeechRecognitionEvent,
} from './audio';

export type {
  AudioPlaybackStateEvent,
  NativeAsrUploadParams,
  NativeStreamTtsParams,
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
  streamTtsAndPlay?(
    endpoint: string,
    authHeader: string | null,
    text: string,
    voiceId: string,
    turnId: string,
    cacheKey: string,
    timeoutMs: number,
  ): Promise<boolean>;
  getOfflineAsrStatus?(): Promise<OfflineAsrStatus | null>;
  downloadOfflineAsrModel?(): Promise<boolean>;
  cancelOfflineAsrDownload?(): Promise<boolean>;
  deleteOfflineAsrModel?(): Promise<boolean>;
  setOfflineAsrEnabled?(enabled: boolean): Promise<boolean>;
  transcribeOfflineAudio?(fileUri: string): Promise<string>;
}

export interface OfflineAsrStatus {
  installed: boolean;
  enabled: boolean;
  readyForUse: boolean;
  downloading: boolean;
  progress: number;
  bytesDownloaded: number;
  totalBytes: number;
  loaded: boolean;
  error: string | null;
  stage?: 'idle' | 'downloading_tokens' | 'downloading_model' | 'verifying';
  mirrorLabel?: string | null;
}

const offlineAsrHost: HostAudioNativeModule | null =
  Platform.OS === 'android'
    ? ((NativeModules.DshPalmHost as HostAudioNativeModule | undefined) ?? null)
    : null;

export const offlineAsrAvailable = Boolean(
  offlineAsrHost?.getOfflineAsrStatus && offlineAsrHost?.transcribeOfflineAudio,
);

export async function getOfflineAsrStatus(): Promise<OfflineAsrStatus | null> {
  if (!offlineAsrHost?.getOfflineAsrStatus) return null;
  try {
    return (await offlineAsrHost.getOfflineAsrStatus()) ?? null;
  } catch {
    return null;
  }
}

export async function downloadOfflineAsrModel(): Promise<boolean> {
  if (!offlineAsrHost?.downloadOfflineAsrModel) {
    throw new Error('当前原生宿主未包含离线语音模块');
  }
  return offlineAsrHost.downloadOfflineAsrModel();
}

export async function cancelOfflineAsrDownload(): Promise<boolean> {
  if (!offlineAsrHost?.cancelOfflineAsrDownload) return false;
  return offlineAsrHost.cancelOfflineAsrDownload();
}

export async function deleteOfflineAsrModel(): Promise<boolean> {
  if (!offlineAsrHost?.deleteOfflineAsrModel) return false;
  return offlineAsrHost.deleteOfflineAsrModel();
}

export async function setOfflineAsrEnabled(enabled: boolean): Promise<boolean> {
  if (!offlineAsrHost?.setOfflineAsrEnabled) return false;
  return offlineAsrHost.setOfflineAsrEnabled(enabled);
}

export async function transcribeOfflineAudio(fileUri: string): Promise<string> {
  if (!offlineAsrHost?.transcribeOfflineAudio) {
    throw new Error('当前原生宿主未包含离线语音模块');
  }
  return offlineAsrHost.transcribeOfflineAudio(fileUri);
}

export function onOfflineAsrProgress(listener: (status: OfflineAsrStatus) => void): () => void {
  const sub = DeviceEventEmitter.addListener('dshPalmOfflineAsrProgress', (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return;
    listener(raw as OfflineAsrStatus);
  });
  return () => sub.remove();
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

/**
 * 原地修复本地流式 WAV 文件的 RIFF / data 占位长度（如 0xFFFFFFFF / 0）。
 * 通过 FileHandle 只读写前 512 字节 + 8 字节偏移，零拷贝且可通过 JS 热更新直接生效。
 */
async function repairLocalWavFileIfNeeded(pathOrUri: string): Promise<void> {
  const uri = pathOrUri.startsWith('file://') ? pathOrUri : `file://${pathOrUri}`;
  if (!uri.toLowerCase().endsWith('.wav')) return;
  const file = new File(uri);
  if (!file.exists) return;

  let handle: ReturnType<File['open']> | null = null;
  try {
    handle = file.open(FileMode.ReadWrite);
    const totalSize = handle.size ?? 0;
    if (totalSize < 12) return;
    const headLen = Math.min(totalSize, 4096);
    handle.offset = 0;
    const head = handle.readBytesSync(headLen);
    const inspection = inspectWavHeader(head, totalSize);
    if (inspection.kind === 'json') {
      const raw = new TextDecoder().decode(head).trim();
      let detail = raw.slice(0, 180);
      try {
        const parsed = JSON.parse(raw) as { error?: { message?: string }; message?: string };
        detail = parsed.error?.message || parsed.message || detail;
      } catch {
        /* ignore */
      }
      throw new Error(`语音合成返回异常内容：${detail || '非音频数据'}`);
    }
    if (inspection.kind === 'wav' && inspection.needsPatch) {
      handle.offset = 4;
      handle.writeBytesSync(encodeUint32LE(inspection.expectedRiffSize));
      handle.offset = inspection.dataSizeOffset;
      handle.writeBytesSync(encodeUint32LE(inspection.expectedDataSize));
    }
    return;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('语音合成返回异常内容')) {
      throw err;
    }
    // 兜底：若部分机型 FileHandle 随机写不可用，退回整文件读写修复
    try {
      const allBytes = await file.bytes();
      const inspection = inspectWavHeader(allBytes, allBytes.byteLength);
      if (inspection.kind === 'wav' && inspection.needsPatch) {
        const repaired = repairWavHeaderBytes(allBytes);
        await file.write(repaired);
      }
    } catch {
      /* 不阻断后续播放尝试 */
    }
  } finally {
    try {
      handle?.close();
    } catch {
      /* ignore */
    }
  }
}

export async function playAudioFile(pathOrUri: string): Promise<boolean> {
  if (!native?.playAudioFile) return false;
  await repairLocalWavFileIfNeeded(pathOrUri);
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

export function onAudioPlaybackState(listener: (event: AudioPlaybackStateEvent) => void): () => void {
  if (Platform.OS !== 'android') return () => undefined;
  const sub = DeviceEventEmitter.addListener('dshPalmAudioPlaybackState', (raw: unknown) => {
    const map = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const state = map.state === 'playing' || map.state === 'ended' ? map.state : null;
    if (!state) return;
    listener({
      state,
      ...(typeof map.turnId === 'string' && map.turnId ? { turnId: map.turnId } : {}),
    });
  });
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
  await file.write(repairWavHeaderBytes(bytes));
  return file.uri;
}

export const nativeSpeechHttpAvailable = Boolean(
  native?.uploadAudioMultipart && native?.synthesizeTtsToFile,
);

export const nativeStreamingTtsAvailable = Boolean(native?.streamTtsAndPlay);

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
  const uri = await native.synthesizeTtsToFile(
    params.endpoint,
    params.authHeader ?? null,
    params.text,
    params.voiceId ?? 'stella',
    params.format ?? 'wav',
    params.turnId,
    params.timeoutMs ?? 45_000,
  );
  await repairLocalWavFileIfNeeded(uri);
  return uri;
}

export async function streamTtsAndPlayNative(params: NativeStreamTtsParams): Promise<boolean> {
  if (!native?.streamTtsAndPlay) {
    throw new Error('原生流式语音朗读通道不可用');
  }
  return await native.streamTtsAndPlay(
    params.endpoint,
    params.authHeader ?? null,
    params.text,
    params.voiceId ?? 'stella',
    params.turnId,
    params.cacheKey,
    params.timeoutMs ?? 45_000,
  );
}
