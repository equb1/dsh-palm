/**
 * 解析用户气泡里由 `promptWithFiles()` 拼出的 `[附件]` 元数据块。
 *
 * 历史会话与新消息统一在展示层做无损剥离，绝不修改发给模型的 `session.history`：
 * - 图片附件渲染为可点击预览的圆角缩略图网格；
 * - 其他附件渲染为紧凑文件芯片；
 * - 用户正文保持纯净，纯发图时不再显示原始 `/workspace/uploads/...` 路径或误触发「收起」。
 */

export interface ParsedUserAttachment {
  /** 原始路径，如 `/workspace/uploads/3c4519219f2cb54b-4115.jpg` */
  rawPath: string;
  /** 相对于工作区根目录的路径，如 `uploads/3c4519219f2cb54b-4115.jpg` */
  relPath: string;
  /** 原始文件名 */
  fileName: string;
  /** 去掉收件随机哈希前缀后的易读文件名 */
  displayName: string;
  mime: string;
  sizeLabel: string;
  statusLabel: string;
  isImage: boolean;
}

export interface ParsedUserBubbleContent {
  attachments: ParsedUserAttachment[];
  /** 剥离 `[附件]` 块和视觉降级备注后的纯用户正文 */
  bodyText: string;
  /** 可选的视觉降级/超限提示行 */
  visionNote?: string;
}

const IMAGE_EXT_RE = /\.(?:jpe?g|png|webp|gif|bmp|heic|heif|avif)$/i;
const ATTACHMENT_LINE_RE =
  /^-\s+(\/(?:workspace|root\/work)\/\S+)\s+\(([^,()]+),\s*([^,()]+)(?:,\s*([^()]+))?\)\s*$/;
const VISION_NOTE_RE =
  /^(?:注意：|提示：|（).*(?:视觉|图片|上限|不支持|降级).*(?:。|）)$/;

function toWorkspaceRelPath(rawPath: string): string {
  return rawPath.replace(/^\/(?:workspace|root\/work)\//i, '').replace(/^\/+/, '');
}

function cleanDisplayFileName(fileName: string): string {
  // 收件管线命名格式通常为 `<12-16位hex>-<原名>`（例如 `3c4519219f2cb54b-4115.jpg`）
  const stripped = fileName.replace(/^[0-9a-f]{12,20}-(?=.+\.)/i, '');
  return stripped || fileName;
}

function isImageAttachment(mime: string, fileName: string): boolean {
  if (/^image\//i.test(mime)) return true;
  return IMAGE_EXT_RE.test(fileName);
}

/**
 * 解析用户消息中的 `[附件]` 块与正文。
 * 若不含合法 `[附件]` 头部，原样返回 `{ attachments: [], bodyText: rawText }`。
 */
export function parseUserBubbleAttachments(rawText: string): ParsedUserBubbleContent {
  const normalized = String(rawText ?? '').replace(/\r\n?/g, '\n');
  const trimmedStart = normalized.trimStart();
  if (!trimmedStart.startsWith('[附件]\n') && !trimmedStart.startsWith('[附件] \n')) {
    return { attachments: [], bodyText: normalized.trim() };
  }

  const lines = trimmedStart.split('\n');
  const attachments: ParsedUserAttachment[] = [];
  let cursor = 1;

  while (cursor < lines.length) {
    const line = lines[cursor]!.trim();
    const match = ATTACHMENT_LINE_RE.exec(line);
    if (!match) break;
    const rawPath = match[1]!;
    const mime = match[2]!.trim();
    const sizeLabel = match[3]!.trim();
    const statusLabel = (match[4] ?? '').trim();
    const relPath = toWorkspaceRelPath(rawPath);
    const segments = relPath.split('/').filter(Boolean);
    const fileName = segments[segments.length - 1] ?? relPath;
    attachments.push({
      rawPath,
      relPath,
      fileName,
      displayName: cleanDisplayFileName(fileName),
      mime,
      sizeLabel,
      statusLabel,
      isImage: isImageAttachment(mime, fileName),
    });
    cursor += 1;
  }

  if (attachments.length === 0) {
    return { attachments: [], bodyText: normalized.trim() };
  }

  let visionNote: string | undefined;
  if (cursor < lines.length) {
    const maybeNote = lines[cursor]!.trim();
    if (maybeNote && VISION_NOTE_RE.test(maybeNote)) {
      visionNote = maybeNote;
      cursor += 1;
    }
  }

  // 跳过附件块和正文之间的空行
  while (cursor < lines.length && lines[cursor]!.trim() === '') {
    cursor += 1;
  }

  const bodyText = lines.slice(cursor).join('\n').trim();
  return {
    attachments,
    bodyText,
    ...(visionNote ? { visionNote } : {}),
  };
}

/**
 * 把可能含 `[附件]` 元数据的用户消息整理成简洁单行预览（用于会话标题、列表摘要与剪贴板/记忆清洗）。
 */
export function formatUserTurnPreview(rawText: string, maxLen = 60): string {
  const parsed = parseUserBubbleAttachments(rawText);
  if (parsed.attachments.length === 0) {
    const clean = parsed.bodyText.replace(/\s+/g, ' ').trim();
    return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
  }
  const imageCount = parsed.attachments.filter((a) => a.isImage).length;
  const fileCount = parsed.attachments.length - imageCount;
  const parts: string[] = [];
  if (imageCount > 0) parts.push(imageCount === 1 ? '[图片]' : `[${imageCount}张图片]`);
  if (fileCount > 0) {
    const firstFile = parsed.attachments.find((a) => !a.isImage);
    parts.push(
      fileCount === 1 && firstFile ? `[附件 ${firstFile.displayName}]` : `[${fileCount}个附件]`,
    );
  }
  if (parsed.bodyText) {
    parts.push(parsed.bodyText.replace(/\s+/g, ' ').trim());
  }
  const joined = parts.join(' ').trim();
  return joined.length > maxLen ? `${joined.slice(0, maxLen)}…` : joined;
}
