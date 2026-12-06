/**
 * 应用内 HTML 预览纯函数工具：
 *  - 识别工作区 HTML 文件路径与对话内 HTML 代码块；
 *  - 提取 <title> 作为顶栏标题；
 *  - 为「保存到工作区」生成安全的默认文件名。
 */

const HTML_EXT_RE = /\.(html?|xhtml)$/i;
const HTML_LANG_RE = /^(html?|xhtml)$/i;
const HTML_DOC_PREFIX_RE = /^\s*(?:<!doctype\s+html\b|<html[\s>])/i;
const HTML_TITLE_RE = /<title[^>]*>([\s\S]*?)<\/title>/i;

export interface HtmlPreviewPayload {
  title: string;
  html: string;
  /** 若来自工作区文件，记录相对路径（支持分享 / 外部打开） */
  relPath?: string;
  /** WebView baseUrl（本地文件所在目录 URI，便于解析同目录相对资源） */
  baseUrl?: string;
}

export function isHtmlFilePath(pathOrName: string): boolean {
  const clean = String(pathOrName ?? '').trim().replace(/[?#].*$/, '');
  return HTML_EXT_RE.test(clean);
}

export function looksLikeHtmlCodeBlock(lang: string | undefined, code: string): boolean {
  const rawLang = String(lang ?? '').trim();
  const body = String(code ?? '');
  if (!body.trim()) return false;
  if (HTML_LANG_RE.test(rawLang)) {
    return /<[a-z!/][^>]*>/i.test(body);
  }
  return HTML_DOC_PREFIX_RE.test(body);
}

export function extractHtmlTitle(html: string, fallback = 'HTML 预览'): string {
  const match = HTML_TITLE_RE.exec(String(html ?? ''));
  if (!match) return fallback;
  const decoded = match[1]!
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return decoded || fallback;
}

export function suggestHtmlSaveName(title: string): string {
  const safe = String(title ?? '')
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  const stem = safe || `page_${Date.now().toString(36)}`;
  return isHtmlFilePath(stem) ? stem : `${stem}.html`;
}
