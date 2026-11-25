/**
 * DeepSeek DSML 工具调用标记过滤与清洗工具。
 *
 * 当模型在只出计划模式（tools=[]）或部分兼容代理未启用结构化 tool_calls 时，
 * DeepSeek 系列模型偶尔会在正文 content 中直接吐出 `<｜DSML｜function_calls>` / `<｜｜DSML｜｜ calls>` 等 XML 文本。
 * 这里在流式输出与落库前实时剥离 DSML 块，避免原始协议标记直接泄漏到 UI。
 */

export interface ExtractedDsmlCall {
  name: string;
  params: Record<string, string>;
}

/** 匹配 `<｜DSML｜...>`、`<｜｜DSML｜｜...>`、`<|DSML|...>` 及对应的闭合标签 */
const DSML_OPEN_RE = /<(?:\uFF5C{1,2}|\|{1,2})\s*DSML\s*(?:\uFF5C{1,2}|\|{1,2})\s*(?:function_)?calls?\s*>/i;
const DSML_ANY_TAG_RE = /<\/?(?:\uFF5C{1,2}|\|{1,2})\s*DSML\s*(?:\uFF5C{1,2}|\|{1,2})[^>\n]*>+?/gi;
const DSML_BLOCK_RE =
  /<(?:\uFF5C{1,2}|\|{1,2})\s*DSML\s*(?:\uFF5C{1,2}|\|{1,2})\s*(?:function_)?calls?\s*>[\s\S]*?(?:<\/(?:\uFF5C{1,2}|\|{1,2})\s*DSML\s*(?:\uFF5C{1,2}|\|{1,2})\s*(?:function_)?calls?\s*>+|(?=$))/gi;
const DSML_INVOKE_RE =
  /<(?:\uFF5C{1,2}|\|{1,2})\s*DSML\s*(?:\uFF5C{1,2}|\|{1,2})\s*invoke\s+name="([^"]+)"[^>]*>([\s\S]*?)(?:<\/(?:\uFF5C{1,2}|\|{1,2})\s*DSML\s*(?:\uFF5C{1,2}|\|{1,2})\s*invoke\s*>|(?=<\/?(?:\uFF5C{1,2}|\|{1,2})\s*DSML\s*(?:\uFF5C{1,2}|\|{1,2})\s*(?:invoke\b|(?:function_)?calls?\b))|$)/gi;
const DSML_PARAM_RE =
  /<(?:\uFF5C{1,2}|\|{1,2})\s*DSML\s*(?:\uFF5C{1,2}|\|{1,2})\s*parameter\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/(?:\uFF5C{1,2}|\|{1,2})\s*DSML\s*(?:\uFF5C{1,2}|\|{1,2})\s*parameter\s*>/gi;

/** 判断尾部片段是否可能是 `<｜DSML｜` / `<|DSML|` 的半截前缀 */
function trailingDsmlPrefixLength(text: string): number {
  const lastLt = text.lastIndexOf('<');
  if (lastLt < 0) return 0;
  const tail = text.slice(lastLt);
  if (tail.length > 24) return 0;
  // 若已包含 `>` 说明是一个完整标签，无需再等
  if (tail.includes('>')) return 0;
  if (/^<(?:\/)?(?:\uFF5C|\|){0,2}[DSML\uFF5C|\s]*$/i.test(tail)) {
    return tail.length;
  }
  return 0;
}

export function extractDsmlCalls(rawText: string): ExtractedDsmlCall[] {
  const calls: ExtractedDsmlCall[] = [];
  DSML_INVOKE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DSML_INVOKE_RE.exec(rawText)) !== null) {
    const name = (match[1] ?? '').trim();
    const body = match[2] ?? '';
    const params: Record<string, string> = {};
    DSML_PARAM_RE.lastIndex = 0;
    let pMatch: RegExpExecArray | null;
    while ((pMatch = DSML_PARAM_RE.exec(body)) !== null) {
      const pName = (pMatch[1] ?? '').trim();
      const pVal = (pMatch[2] ?? '').trim();
      if (pName) params[pName] = pVal;
    }
    if (name) calls.push({ name, params });
  }
  return calls;
}

export function stripDsmlMarkup(text: string): {
  cleanText: string;
  sawDsml: boolean;
  extractedCalls: ExtractedDsmlCall[];
} {
  if (!text) return { cleanText: '', sawDsml: false, extractedCalls: [] };
  const sawDsml = DSML_OPEN_RE.test(text) || /<(?:\uFF5C{1,2}|\|{1,2})\s*DSML/i.test(text);
  if (!sawDsml) return { cleanText: text, sawDsml: false, extractedCalls: [] };
  const extractedCalls = extractDsmlCalls(text);
  const cleanText = text
    .replace(DSML_BLOCK_RE, '')
    .replace(DSML_ANY_TAG_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { cleanText, sawDsml: true, extractedCalls };
}

/** 如果模型只吐出了 DSML 调用而无任何正文，构造可读的中文计划步骤兜底 */
export function buildPlanFallbackFromDsml(calls: ExtractedDsmlCall[]): string {
  if (calls.length === 0) {
    return '### 执行计划\n\n1. 核对需求上下文与可用资料。\n2. 分步收集必要信息并整理结果。\n3. 汇总清晰答案交付用户。';
  }
  const steps: string[] = ['### 执行计划\n'];
  calls.forEach((c, idx) => {
    const stepNo = idx + 1;
    if (c.name === 'web_search') {
      const q = c.params.query || '相关资料';
      steps.push(`${stepNo}. 联网检索关键信息：「${q}」`);
    } else if (c.name === 'web_fetch') {
      const u = c.params.url || '目标网页';
      steps.push(`${stepNo}. 读取参考网页内容：${u}`);
    } else if (c.name === 'read_file' || c.name === 'list_dir') {
      const p = c.params.path || '/workspace';
      steps.push(`${stepNo}. 读取工作区内容：\`${p}\``);
    } else {
      steps.push(`${stepNo}. 调用 \`${c.name}\` 获取所需数据`);
    }
  });
  steps.push(`${calls.length + 1}. 综合上述结果进行核对，整理清晰回答并交付。`);
  steps.push('\n> 确认后点击「批准并开始执行」，系统将按上述步骤自动执行。');
  return steps.join('\n');
}

export interface DsmlStreamFilter {
  push: (delta: string) => string;
  flush: () => string;
  readonly sawDsml: boolean;
  readonly capturedRaw: string;
}

/**
 * 创建流式 DSML 过滤器：正常文本立即透传，遇到 `<｜DSML｜...>` 区块时缓冲抑制，
 * 避免流式阶段把半截 XML 推到界面上再回删导致闪烁。
 */
export function createDsmlStreamFilter(): DsmlStreamFilter {
  let pending = '';
  let insideDsml = false;
  let sawDsmlFlag = false;
  let capturedRaw = '';

  const CLOSE_CALLS_RE = /<\/(?:\uFF5C{1,2}|\|{1,2})\s*DSML\s*(?:\uFF5C{1,2}|\|{1,2})\s*(?:function_)?calls?\s*>+/i;
  const ANY_OPEN_MARKER_RE = /<(?:\uFF5C{1,2}|\|{1,2})\s*DSML(?:\uFF5C{1,2}|\|{1,2})/i;

  const processBuffer = (finalFlush: boolean): string => {
    let out = '';
    while (pending.length > 0) {
      if (insideDsml) {
        const closeMatch = CLOSE_CALLS_RE.exec(pending);
        if (closeMatch) {
          const endIdx = closeMatch.index + closeMatch[0].length;
          capturedRaw += pending.slice(0, endIdx);
          pending = pending.slice(endIdx).replace(/^\s+/, '');
          insideDsml = false;
          continue;
        }
        // 单条标签或未闭合块：保留末尾一小段以免跨越 chunk 的闭合标签被拆断
        if (!finalFlush && pending.length > 48) {
          capturedRaw += pending.slice(0, pending.length - 48);
          pending = pending.slice(-48);
          break;
        }
        if (finalFlush) {
          capturedRaw += pending;
          pending = '';
        }
        break;
      }

      const openMatch = ANY_OPEN_MARKER_RE.exec(pending);
      if (openMatch) {
        sawDsmlFlag = true;
        out += pending.slice(0, openMatch.index);
        pending = pending.slice(openMatch.index);
        insideDsml = true;
        continue;
      }

      if (finalFlush) {
        out += pending;
        pending = '';
        break;
      }

      const holdLen = trailingDsmlPrefixLength(pending);
      if (holdLen > 0) {
        out += pending.slice(0, pending.length - holdLen);
        pending = pending.slice(pending.length - holdLen);
        break;
      }

      out += pending;
      pending = '';
    }
    return out;
  };

  return {
    push(delta: string): string {
      if (!delta) return '';
      pending += delta;
      return processBuffer(false);
    },
    flush(): string {
      return processBuffer(true);
    },
    get sawDsml(): boolean {
      return sawDsmlFlag;
    },
    get capturedRaw(): string {
      return capturedRaw;
    },
  };
}
