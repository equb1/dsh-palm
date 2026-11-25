export type CollapsiblePhase = 'closed' | 'measuring' | 'expanding' | 'open' | 'collapsing';

export function initialCollapsiblePhase(open: boolean): CollapsiblePhase {
  return open ? 'open' : 'closed';
}

export function reduceCollapsibleOpen(
  current: CollapsiblePhase,
  targetOpen: boolean,
  measuredHeight: number,
): CollapsiblePhase {
  if (targetOpen) {
    if (current === 'open' || current === 'expanding' || current === 'measuring') {
      return current;
    }
    if (current === 'collapsing') {
      return measuredHeight > 0 ? 'expanding' : 'measuring';
    }
    return 'measuring';
  }
  if (current === 'closed' || current === 'measuring') {
    return 'closed';
  }
  return measuredHeight > 0 ? 'collapsing' : 'closed';
}

export function isCollapsibleMounted(phase: CollapsiblePhase): boolean {
  return phase !== 'closed';
}

export function isCollapsibleSteadyOpen(phase: CollapsiblePhase): boolean {
  return phase === 'open';
}

export function isCollapsibleClipped(phase: CollapsiblePhase): boolean {
  return phase === 'measuring' || phase === 'expanding' || phase === 'collapsing';
}

export function shouldSyncLiveContent(open: boolean, phase: CollapsiblePhase): boolean {
  return open && phase === 'open';
}

export function computeRevealDurationMs(
  height: number,
  direction: 'expand' | 'collapse',
): number {
  const safe = Math.max(0, height);
  if (direction === 'expand') {
    return Math.min(260, Math.max(180, Math.round(160 + safe * 0.14)));
  }
  return Math.min(220, Math.max(160, Math.round(145 + safe * 0.12)));
}

export const COLLAPSIBLE_AUTOSCROLL_SUPPRESS_MS = 340;

export function nextSuppressAutoScrollUntil(
  now: number,
  windowMs = COLLAPSIBLE_AUTOSCROLL_SUPPRESS_MS,
): number {
  return now + windowMs;
}

export function shouldSuppressAutoScroll(
  now: number,
  suppressUntil: number,
  force: boolean,
): boolean {
  return !force && now < suppressUntil;
}
