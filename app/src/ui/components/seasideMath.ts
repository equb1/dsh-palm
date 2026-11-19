/**
 * 《碧海晴空（seaside）》无缝海岸波形曲线几何生成器。
 *
 * 将波浪周期 W 等分为两个半周（上波峰 + 下波谷），并重复绘制两个完整周期（总宽 2 * W）。
 * 当条带水平平移恰好一个周期 [-W -> 0] 或 [0 -> -W] 并循环重置时，
 * 起点 y(0) 与周期点 y(W)、终点 y(2W) 的纵坐标及切线斜率完全相等，保证 60 FPS 零跳帧无缝轮播。
 */
export interface WavePathSpec {
  /** 单个波浪周期长度（px），通常取当前视口宽度 >= 360 */
  periodWidth: number;
  /** 波浪基准 Y 坐标 */
  baseY: number;
  /** 波幅（上下偏离 baseY 的高度，px） */
  amplitude: number;
  /** SVG 填充总高度（px） */
  svgHeight: number;
  /** 闭合区域填满到底部的 path d */
  fillPath: string;
  /** 仅描波浪上缘的开放路径 path d（供白色泡沫浪脊线使用） */
  crestPath: string;
}

export function buildSeamlessWavePaths(params: {
  periodWidth: number;
  baseY: number;
  amplitude: number;
  svgHeight: number;
}): WavePathSpec {
  const w = Math.max(320, Math.round(params.periodWidth));
  const half = w / 2;
  const { baseY, amplitude, svgHeight } = params;

  const segments: string[] = [`M 0 ${baseY}`];
  // 四个半周期 = 两个完整正弦周期，总宽 2 * w；起点与 w 处斜率均为上扬入峰，实现严格周期闭合
  for (let i = 0; i < 4; i += 1) {
    const startX = i * half;
    const ctrlX = startX + half / 2;
    const endX = startX + half;
    const ctrlY = i % 2 === 0 ? baseY - amplitude : baseY + amplitude;
    if (i === 0) {
      segments.push(`Q ${ctrlX} ${ctrlY} ${endX} ${baseY}`);
    } else {
      segments.push(`T ${endX} ${baseY}`);
    }
  }

  const crestPath = segments.join(' ');
  const fillPath = `${crestPath} L ${w * 2} ${svgHeight} L 0 ${svgHeight} Z`;

  return {
    periodWidth: w,
    baseY,
    amplitude,
    svgHeight,
    fillPath,
    crestPath,
  };
}

/** 根据视口宽度计算海面星芒碎光点的固定分布坐标，避免文字中轴线正中央堆积高光 */
export interface SeaSparklePoint {
  x: number;
  bottomOffset: number;
  size: number;
  group: 'a' | 'b';
}

export function buildSeaSparklePoints(viewportWidth: number): SeaSparklePoint[] {
  const w = Math.max(320, viewportWidth);
  return [
    { x: Math.round(w * 0.14), bottomOffset: 248, size: 7, group: 'a' },
    { x: Math.round(w * 0.31), bottomOffset: 230, size: 5, group: 'b' },
    { x: Math.round(w * 0.56), bottomOffset: 254, size: 8, group: 'a' },
    { x: Math.round(w * 0.72), bottomOffset: 222, size: 6, group: 'b' },
    { x: Math.round(w * 0.84), bottomOffset: 242, size: 9, group: 'a' },
    { x: Math.round(w * 0.91), bottomOffset: 214, size: 5, group: 'b' },
  ];
}
