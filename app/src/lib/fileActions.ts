/**
 * 打开/分享工作区文件（web / 非原生兜底）。
 *
 * 手机实现见 `fileActions.native.ts`；web 上没有 expo 的文件预览/原生分享，
 * 明确告诉用户去真机，而不是静默失败。
 */
import type { OpenFileResult, ReadWorkspaceTextResult } from './fileActions.types';

export type { OpenFileResult, ReadWorkspaceTextResult } from './fileActions.types';

export async function workspaceFileExists(_relPath: string): Promise<boolean> {
  return false;
}

export async function resolveWorkspaceFileUri(
  _relPath: string,
): Promise<{ ok: boolean; uri?: string; name?: string; bytes?: number; message?: string }> {
  return {
    ok: false,
    message: 'web 预览里没有手机工作区；请在 Android 真机上查看本地文件。',
  };
}

export async function readWorkspaceTextFile(_relPath: string): Promise<ReadWorkspaceTextResult> {
  return {
    ok: false,
    reason: 'unsupported',
    message: 'web 预览里没有手机工作区；请在 Android 真机上查看本地文件。',
  };
}

export async function writeWorkspaceTextFile(
  _relPath: string,
  _content: string,
): Promise<OpenFileResult> {
  return {
    ok: false,
    reason: 'unsupported',
    message: 'web 预览里不支持写入手机工作区。',
  };
}

export async function openWorkspaceFile(_relPath: string, _mime?: string): Promise<OpenFileResult> {
  return {
    ok: false,
    reason: 'unsupported',
    message: 'web 预览里没有手机工作区；请在 Android 真机上打开生成文件。',
  };
}

export async function shareWorkspaceFile(_relPath: string, _mime?: string): Promise<OpenFileResult> {
  return {
    ok: false,
    reason: 'unsupported',
    message: 'web 预览里没有原生分享；请在 Android 真机上分享生成文件。',
  };
}
