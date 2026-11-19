import type { AttachmentKind } from './types';

/** 将本地文件路径规范化为 RN `<Image source={{ uri }}>` 可加载的 URI。 */
export function attachmentImageUri(path?: string): string | undefined {
  const trimmed = path?.trim();
  if (!trimmed) return undefined;
  if (
    trimmed.startsWith('file://') ||
    trimmed.startsWith('content://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://')
  ) {
    return trimmed;
  }
  if (trimmed.startsWith('/')) {
    return `file://${trimmed}`;
  }
  return undefined;
}

/** 根据文件名 / MIME / 种类生成卡片第二行的简短格式标签（参考 Screenshot 4）。 */
export function attachmentFormatLabel(
  name: string,
  mime?: string,
  kind?: AttachmentKind,
): string {
  const lower = name.trim().toLowerCase();
  const dot = lower.lastIndexOf('.');
  const ext = dot > 0 && dot < lower.length - 1 ? lower.slice(dot + 1) : '';
  if (ext === 'doc' || ext === 'docx') return 'word';
  if (ext === 'xls' || ext === 'xlsx' || ext === 'csv') return '表格';
  if (ext === 'ppt' || ext === 'pptx') return '演示';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'md' || ext === 'markdown') return 'markdown';
  if (ext) return ext.slice(0, 8);

  const mimeLower = mime?.trim().toLowerCase() ?? '';
  if (mimeLower.includes('wordprocessingml') || mimeLower.includes('msword')) return 'word';
  if (mimeLower.includes('spreadsheetml') || mimeLower.includes('ms-excel')) return '表格';
  if (mimeLower.includes('presentationml') || mimeLower.includes('powerpoint')) return '演示';
  if (mimeLower === 'application/pdf') return 'pdf';
  if (mimeLower.startsWith('image/')) return mimeLower.slice('image/'.length);

  switch (kind) {
    case 'image':
      return '图片';
    case 'document':
      return '文档';
    case 'video':
      return '视频';
    case 'audio':
      return '音频';
    default:
      return '文件';
  }
}

/** 字节数转为紧凑人类可读文本（`47KB` / `1.4MB`）。 */
export function formatByteSize(bytes?: number): string | undefined {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return undefined;
  if (bytes < 1024) return `${Math.round(bytes)}B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

/** 文件图标徽章底色：Word 蓝、表格绿、PPT 橙、PDF 红，其余用中性强调色。 */
export function attachmentBadgeColor(formatLabel: string, fallback: string): string {
  if (formatLabel === 'word') return '#2563EB';
  if (formatLabel === '表格') return '#16A34A';
  if (formatLabel === '演示') return '#EA580C';
  if (formatLabel === 'pdf') return '#DC2626';
  return fallback;
}
