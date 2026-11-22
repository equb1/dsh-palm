/**
 * 按住说话（WorkBuddy 风格）的纯几何与音波计算辅助。
 * 与 React Native 解耦，供单元测试与 UI 波形组件共用。
 */

/** 手指相对按下点向上拖动超过该位移（dp）即进入取消录音区 */
export const VOICE_CANCEL_DRAG_DY = -64;

export function isVoiceCancelZone(dy: number): boolean {
  return Number.isFinite(dy) && dy <= VOICE_CANCEL_DRAG_DY;
}

export function normalizeAmplitude(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  if (raw >= 1) return 1;
  return raw;
}

/**
 * 计算按住说话实时音波条高度（px）。
 * - 安静时呈现均匀、柔和呼吸的圆点（4.5–7px），视觉呼应 WorkBuddy 的松果点阵；
 * - 说话时以中心对称包络 + 双频行波实时跃动（最高 28px），在 120Hz 下流畅自然。
 */
export function computeWaveformBarHeights(
  level: number,
  phase: number,
  barCount = 24,
  minHeight = 4,
  maxHeight = 28,
): number[] {
  const safeCount = Math.max(4, Math.floor(barCount));
  const amp = normalizeAmplitude(level);
  const span = Math.max(1, maxHeight - minHeight);
  const center = (safeCount - 1) / 2;
  const heights: number[] = new Array(safeCount);

  for (let i = 0; i < safeCount; i += 1) {
    const dist = center > 0 ? Math.abs(i - center) / center : 0;
    // 中心高、两端缓降的平滑余弦包络
    const envelope = 0.28 + 0.72 * Math.cos(dist * Math.PI * 0.5);
    const waveA = 0.5 + 0.5 * Math.sin(phase * 3.4 + i * 0.58);
    const waveB = 0.5 + 0.5 * Math.cos(phase * 2.1 - i * 0.85);
    const wave = waveA * 0.62 + waveB * 0.38;
    const idleBreath = 0.04 + 0.05 * wave * envelope;
    const activeEnergy = amp * (0.24 + 0.76 * wave) * envelope;
    const ratio = Math.min(1, idleBreath + activeEnergy);
    heights[i] = Math.round((minHeight + span * ratio) * 10) / 10;
  }

  return heights;
}
