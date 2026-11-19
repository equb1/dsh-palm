export interface WebSearchItem {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchBridgeResult {
  source: string;
  items: WebSearchItem[];
  error?: string;
}

export type WebViewSearchHandler = (
  query: string,
  limit: number,
  signal: AbortSignal,
) => Promise<WebSearchBridgeResult>;

let handler: WebViewSearchHandler | null = null;

/**
 * 由 UI 层挂载隐身 Chromium WebView 后注册搜索桥接。
 * 纯 HTTP fetch 遇到搜索站反爬/JS 挑战时，自动退回到真浏览器环境抓取公开搜索结果。
 */
export function setWebViewSearchHandler(next: WebViewSearchHandler | null): void {
  handler = next;
}

export function hasWebViewSearchHandler(): boolean {
  return handler !== null;
}

export async function runWebViewSearch(
  query: string,
  limit: number,
  signal: AbortSignal,
): Promise<WebSearchBridgeResult | null> {
  if (!handler || signal.aborted) return null;
  return handler(query, limit, signal);
}

