/**
 * 会话导出（非原生端）：只提供纯函数 + 文本分享。
 *
 * 原生端同名文件 `transcriptExport.native.ts` 会用 fflate 打 ZIP 并交给系统分享；
 * 两边保持相同签名，Metro 按平台选实现。纯函数放这里，Node 测试可直接 import。
 */
import type { SessionDetail, Turn } from '../protocol';

export interface TranscriptExportResult {
  ok: boolean;
  /** zip = 导出压缩包；text = 退回 Markdown/文本分享 */
  mode: 'zip' | 'text';
  path?: string;
  error?: string;
}

function turnPlainText(turn: Turn): string {
  return turn.blocks
    .map((block) => (block.kind === 'text' ? block.text : ''))
    .join('')
    .trim();
}

export function buildTranscriptMarkdown(
  session: Pick<SessionDetail, 'title' | 'turns'>,
  exportedAt = new Date(),
): string {
  const lines: string[] = [`# ${session.title}`, '', `> 导出时间：${exportedAt.toISOString()}`, ''];
  for (const turn of session.turns) {
    const text = turnPlainText(turn);
    if (!text) continue;
    lines.push(`## ${turn.role === 'user' ? '我' : '助手'}`, '', text, '');
  }
  return lines.join('\n').trimEnd() + '\n';
}

/** 文件名里去掉路径分隔符/控制字符，保留中文 */
export function transcriptFileName(title: string, exportedAt = new Date()): string {
  const safe = (title || '会话')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  const stamp = exportedAt.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `${safe || '会话'}-${stamp}.zip`;
}

export function buildTranscriptFiles(
  session: SessionDetail,
  exportedAt = new Date(),
): Record<string, Uint8Array> {
  // 和 vaultSync 一样用 polyfill 后的 Buffer：Hermes 对 TextEncoder 的支持不保证
  const encode = (text: string): Uint8Array => Uint8Array.from(Buffer.from(text, 'utf8'));
  const markdown = buildTranscriptMarkdown(session, exportedAt);
  const metadata = {
    version: 1,
    exportedAt: exportedAt.toISOString(),
    sessionId: session.id,
    title: session.title,
    presetId: session.presetId,
    engine: session.hostId,
    permission: session.permission ?? null,
    turns: session.turns.length,
  };
  return {
    'transcript.md': encode(markdown),
    'metadata.json': encode(JSON.stringify(metadata, null, 2)),
    'session.json': encode(JSON.stringify(session, null, 2)),
  };
}

/** Web / Expo Go：没有原生文件分享，调用方回退到 Share.share(markdown) */
export async function exportTranscriptZip(_session: SessionDetail): Promise<TranscriptExportResult> {
  return {
    ok: false,
    mode: 'text',
    error: '当前平台没有 ZIP 分享能力，已回退为文本分享',
  };
}
