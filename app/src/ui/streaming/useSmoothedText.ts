import React from 'react';

import { nextRevealLength, safeRevealIndex } from './reveal';

/**
 * rAF 驱动的正文揭示。时间戳放在 ref 里，target 每帧变化不会把时钟重置；
 * 流结束时立即取消动画并显示完整 target，避免“网络结束后还在打字”。
 */
export function useSmoothedText(target: string, streaming: boolean): string {
  const [visible, setVisible] = React.useState(target);
  const targetRef = React.useRef(target);
  const revealedRef = React.useRef(target.length);
  const lastTsRef = React.useRef(0);

  targetRef.current = target;

  React.useEffect(() => {
    if (target.length < revealedRef.current) {
      revealedRef.current = target.length;
      setVisible(target);
      return;
    }
    if (!streaming) {
      revealedRef.current = target.length;
      setVisible(target);
    }
  }, [target, streaming]);

  React.useEffect(() => {
    if (!streaming) return undefined;
    let raf = 0;
    lastTsRef.current = 0;
    const tick = (ts: number): void => {
      const previous = lastTsRef.current;
      lastTsRef.current = ts;
      const dt = previous > 0 ? ts - previous : 16;
      const current = targetRef.current;
      const next = nextRevealLength(revealedRef.current, current.length, dt);
      const safe = safeRevealIndex(current, next);
      if (safe !== revealedRef.current) {
        revealedRef.current = safe;
        setVisible(current.slice(0, safe));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      lastTsRef.current = 0;
    };
  }, [streaming]);

  return streaming ? visible : target;
}
