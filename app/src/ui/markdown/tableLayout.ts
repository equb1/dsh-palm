/**
 * 分享长图卡片里的自适应表格列宽权重计算。
 *
 * 长图场景不能横向滚动：依据每列展示文本的视觉宽度按比例分配 flex 权重，
 * 避免“日期”等短列和“详细说明”长列均分宽度导致长列被挤成竖条。
 */

const STRIP_MD_RE = /!\[([^\]]*)\]\([^)]+\)|\[([^\]]+)\]\([^)]+\)|[`*_~]/g;

function visualTextWidth(raw: string): number {
  const clean = String(raw ?? '')
    .replace(STRIP_MD_RE, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
  let width = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const code = clean.charCodeAt(i);
    // 全角/汉字/CJK 标点在等比例下占据更大横向空间
    width += code > 0x7f ? 1.8 : 1;
  }
  return width;
}

/**
 * 为 `forShareCard` 模式下的表格计算每列 flex 权重。
 * - 短列（如「日期」4~12 宽度）与长列（如说明文字）之间保持约 1:3~1:5 的合理比例；
 * - 即使单列特别长也不把其它列压没（下限 6、上限 36）。
 */
export function computeShareTableWeights(header: string[], rows: string[][]): number[] {
  const colCount = header.length;
  if (colCount <= 0) return [];
  if (colCount === 1) return [1];

  const sampleRows = rows.slice(0, 40);
  const weights: number[] = [];

  for (let c = 0; c < colCount; c += 1) {
    const headerW = visualTextWidth(header[c] ?? '');
    let bodyMax = 0;
    let bodySum = 0;
    let bodyCount = 0;
    for (const row of sampleRows) {
      const w = visualTextWidth(row[c] ?? '');
      if (w > 0) {
        bodySum += w;
        bodyCount += 1;
        if (w > bodyMax) bodyMax = w;
      }
    }
    const bodyAvg = bodyCount > 0 ? bodySum / bodyCount : 0;
    // 同时参考表头、均值与峰值，兼顾短标题+长正文列
    const score = Math.max(headerW, bodyAvg * 0.65 + bodyMax * 0.35);
    weights.push(Math.max(6, Math.min(36, Math.round(score || 6))));
  }

  return weights;
}
