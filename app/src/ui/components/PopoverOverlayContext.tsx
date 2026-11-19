import React from 'react';
import { Keyboard, StyleSheet, View } from 'react-native';

export interface PopoverHostMetrics {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface PortalEntry {
  key: string;
  node: React.ReactNode;
}

interface PopoverOverlayContextValue {
  hasProvider: boolean;
  hostMetrics: PopoverHostMetrics;
  setPortal: (key: string, node: React.ReactNode | null) => void;
}

const PopoverOverlayContext = React.createContext<PopoverOverlayContextValue>({
  hasProvider: false,
  hostMetrics: { left: 0, top: 0, width: 0, height: 0 },
  setPortal: () => undefined,
});

/**
 * 同窗口根级弹窗宿主：渲染在当前 Activity 窗口内（替代系统 <Modal> Dialog），
 * 避免软键盘弹出时因 Modal 抢走焦点造成输入区突然收起、弹窗位置滞留在半空。
 */
export function PopoverOverlayProvider({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  const overlayRef = React.useRef<React.ComponentRef<typeof View>>(null);
  const [hostMetrics, setHostMetrics] = React.useState<PopoverHostMetrics>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });
  const [portals, setPortals] = React.useState<PortalEntry[]>([]);

  const measureHost = React.useCallback(() => {
    const node = overlayRef.current as
      | (React.ComponentRef<typeof View> & {
          measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void;
        })
      | null;
    if (!node?.measureInWindow) return;
    node.measureInWindow((x, y, width, height) => {
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return;
      }
      setHostMetrics((prev) =>
        prev.left === x && prev.top === y && prev.width === width && prev.height === height
          ? prev
          : { left: x, top: y, width, height },
      );
    });
  }, []);

  React.useEffect(() => {
    const showSub = Keyboard.addListener('keyboardDidShow', measureHost);
    const hideSub = Keyboard.addListener('keyboardDidHide', measureHost);
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [measureHost]);

  const setPortal = React.useCallback((key: string, node: React.ReactNode | null) => {
    setPortals((prev) => {
      const idx = prev.findIndex((item) => item.key === key);
      if (node === null) {
        if (idx < 0) return prev;
        return prev.filter((item) => item.key !== key);
      }
      if (idx >= 0) {
        const next = prev.slice();
        next[idx] = { key, node };
        return next;
      }
      return [...prev, { key, node }];
    });
  }, []);

  const ctx = React.useMemo<PopoverOverlayContextValue>(
    () => ({ hasProvider: true, hostMetrics, setPortal }),
    [hostMetrics, setPortal],
  );

  return (
    <PopoverOverlayContext.Provider value={ctx}>
      {children}
      <View
        ref={overlayRef}
        collapsable={false}
        onLayout={measureHost}
        pointerEvents="box-none"
        style={[StyleSheet.absoluteFill, { zIndex: 1200 }]}
      >
        {portals.map((entry) => (
          <React.Fragment key={entry.key}>{entry.node}</React.Fragment>
        ))}
      </View>
    </PopoverOverlayContext.Provider>
  );
}

export function usePopoverOverlay(): PopoverOverlayContextValue {
  return React.useContext(PopoverOverlayContext);
}
