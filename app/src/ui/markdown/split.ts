/**
 * 流式 Markdown 的 stable/tail 切分。
 *
 * 只在“空行且在 code fence 外”切：stable 前缀已经稳定，可以只解析一次；
 * tail 是仍在增长的最后一个块，每帧只重解析它。
 *
 * 纯函数，Node 可测；MarkdownView 只负责渲染。
 */
export function splitStableMarkdown(text: string): { stable: string; tail: string } {
  const lines = text.split('\n');
  let fence = false;
  let cut = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.trim();
    if (line.startsWith('```')) fence = !fence;
    else if (!fence && line === '') cut = i;
  }
  if (cut < 0) return { stable: '', tail: text };
  return {
    stable: lines.slice(0, cut).join('\n'),
    tail: lines.slice(cut + 1).join('\n'),
  };
}
