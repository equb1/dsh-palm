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

/**
 * 计算互动表格（消息内 & 全屏弹窗）各列的真实像素宽度：
 * - 短列紧凑（最低 76px）
 * - 长列适度放宽（最高 260px，随 fontSize 微调），避免短列过宽、长列过窄
 */
export function computeColumnWidths(
  header: string[],
  rows: string[][],
  fontSize = 12,
): number[] {
  const colCount = header.length;
  if (colCount <= 0) return [];
  const scale = Math.max(0.85, fontSize / 12);
  const minW = Math.round(76 * scale);
  const maxW = Math.round(256 * scale);
  const sampleRows = rows.slice(0, 60);
  const widths: number[] = [];

  for (let c = 0; c < colCount; c += 1) {
    const headerW = visualTextWidth(header[c] ?? '');
    let maxBodyW = 0;
    let sumBodyW = 0;
    let bodyCount = 0;
    for (const row of sampleRows) {
      const w = visualTextWidth(row[c] ?? '');
      if (w > 0) {
        sumBodyW += w;
        bodyCount += 1;
        if (w > maxBodyW) maxBodyW = w;
      }
    }
    const avgBodyW = bodyCount > 0 ? sumBodyW / bodyCount : 0;
    const effectiveChars = Math.max(headerW, avgBodyW * 0.5 + maxBodyW * 0.5);
    const px = Math.round((effectiveChars * 7.8 + 26) * scale);
    widths.push(Math.max(minW, Math.min(maxW, px)));
  }
  return widths;
}

export function computeColumnOffsets(widths: number[]): number[] {
  const offsets: number[] = [];
  let acc = 0;
  for (const w of widths) {
    offsets.push(acc);
    acc += w;
  }
  return offsets;
}

export interface VisibleColumnRange {
  startCol: number;
  endCol: number;
  totalCols: number;
  leftHidden: boolean;
  rightHidden: boolean;
  ratio: number;
}

export function computeVisibleColumnRange(
  scrollX: number,
  viewportWidth: number,
  widths: number[],
): VisibleColumnRange {
  const totalCols = widths.length;
  if (totalCols === 0) {
    return {
      startCol: 0,
      endCol: 0,
      totalCols: 0,
      leftHidden: false,
      rightHidden: false,
      ratio: 0,
    };
  }
  const totalWidth = widths.reduce((sum, w) => sum + w, 0);
  const safeViewport = Math.max(1, viewportWidth);
  const maxScroll = Math.max(0, totalWidth - safeViewport);
  const clampedX = Math.max(0, Math.min(scrollX, maxScroll));

  let acc = 0;
  let startCol = 1;
  let endCol = totalCols;
  let foundStart = false;
  for (let i = 0; i < totalCols; i += 1) {
    const colStart = acc;
    const colEnd = acc + widths[i]!;
    acc = colEnd;
    if (!foundStart && colEnd > clampedX + 12) {
      startCol = i + 1;
      foundStart = true;
    }
    if (colStart < clampedX + safeViewport - 12) {
      endCol = i + 1;
    }
  }
  if (endCol < startCol) endCol = startCol;

  return {
    startCol,
    endCol,
    totalCols,
    leftHidden: clampedX > 8,
    rightHidden: clampedX < maxScroll - 8,
    ratio: maxScroll > 0 ? Math.min(1, clampedX / maxScroll) : 0,
  };
}
