declare module 'expo-crypto' {
  export function getRandomBytes(byteCount: number): Uint8Array;
  export function randomUUID(): string;
  export function digestStringAsync(
    algorithm: string,
    str: string,
    options?: { encoding?: 'hex' | 'base64' },
  ): Promise<string>;
  export enum CryptoDigestAlgorithm {
    SHA256 = 'SHA-256',
  }
  export enum CryptoEncoding {
    HEX = 'hex',
    BASE64 = 'base64',
  }
}

declare module 'expo-updates' {
  export const isEmbeddedLaunch: boolean;
  export const isEnabled: boolean;
  export const updateId: string | null;
  export const createdAt: Date | null;
  export const channel: string | null;
  export const runtimeVersion: string | null;
  export const checkAutomatically: string | null;
  export const manifest: Record<string, unknown> | null;
  export function checkForUpdateAsync(): Promise<{ isAvailable: boolean; manifest?: Record<string, unknown> }>;
  export function fetchUpdateAsync(): Promise<{ isNew: boolean; isRollBackToEmbedded?: boolean; manifest?: Record<string, unknown> }>;
  export function reloadAsync(): Promise<void>;
  export interface NativeUpdateInfo {
    type?: string;
    updateId?: string;
    createdAt?: Date | string;
    manifest?: Record<string, unknown>;
  }
  export function useUpdates(): {
    currentlyRunning?: {
      updateId?: string;
      runtimeVersion?: string;
    };
    isStartupProcedureRunning?: boolean;
    isUpdateAvailable?: boolean;
    isUpdatePending?: boolean;
    isChecking?: boolean;
    isDownloading?: boolean;
    downloadProgress?: number;
    availableUpdate?: NativeUpdateInfo;
    downloadedUpdate?: NativeUpdateInfo;
  };
}
