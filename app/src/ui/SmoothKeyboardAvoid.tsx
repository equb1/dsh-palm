import React from 'react';
import {
  Animated,
  Easing,
  Keyboard,
  Platform,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
  type KeyboardEvent,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

export interface KeyboardAvoidState {
  keyboardVisible: boolean;
  keyboardHeight: number;
  /** 键盘弹出时避让区内部实际可用的最大垂直高度；键盘关闭时为 0（不限制） */
  availableHeight: number;
}

const KeyboardAvoidContext = React.createContext<KeyboardAvoidState>({
  keyboardVisible: false,
  keyboardHeight: 0,
  availableHeight: 0,
});

export function useKeyboardAvoid(): KeyboardAvoidState {
  return React.useContext(KeyboardAvoidContext);
}

interface SmoothKeyboardAvoidProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  offset?: number;
  /** 可选传入内部 ScrollView ref：弹键盘时自动把获焦输入框滚到键盘上方 */
  scrollRef?: React.RefObject<React.ElementRef<typeof ScrollView> | null>;
  /** 与 scrollRef 配合记录当前滚动 Y 偏移（若外部未传也会尽量通过 contentOffset 跟踪） */
  scrollOffsetY?: React.MutableRefObject<number>;
}

type AvoidContainerRef = React.ElementRef<typeof View> & {
  measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void;
};

/**
 * 通用键盘避让容器（兼容 Android adjustResize、Android 15 edgeToEdge、iOS 及 Modal 内嵌场景）：
 * 1. 通过 measureInWindow 实时比对闭合态底边与当前键盘顶边，精确计算需要补足的 paddingBottom，
 *    既不在原生 adjustResize 生效时重复顶起，也不在 edgeToEdge/Modal 失效时漏避让。
 * 2. 通过 KeyboardAvoidContext 向 Composer 等子面板广播真实可用高度，避免上方展开面板把底部输入框挤进键盘。
 * 3. 可配合 useKeyboardScrollAssist / scrollRef 自动把表单底部获焦输入框滚到键盘上方可视区。
 */
export function SmoothKeyboardAvoid({
  children,
  style,
  offset = 0,
  scrollRef,
  scrollOffsetY,
}: SmoothKeyboardAvoidProps): React.ReactElement {
  const { height: windowHeight } = useWindowDimensions();
  const containerRef = React.useRef<React.ElementRef<typeof View>>(null);
  const keyboardPadding = React.useRef(new Animated.Value(0)).current;
  const activeAnimRef = React.useRef<Animated.CompositeAnimation | null>(null);

  const rawKeyboardHeightRef = React.useRef(0);
  const keyboardScreenYRef = React.useRef(0);
  const closedBottomRef = React.useRef(0);
  const layoutHeightRef = React.useRef(0);
  const settleTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const [avoidState, setAvoidState] = React.useState<KeyboardAvoidState>({
    keyboardVisible: false,
    keyboardHeight: 0,
    availableHeight: 0,
  });

  const animatePadding = React.useCallback(
    (target: number, duration: number, isWill: boolean): void => {
      activeAnimRef.current?.stop();
      if (target <= 0) {
        keyboardPadding.setValue(0);
        return;
      }
      activeAnimRef.current = Animated.timing(keyboardPadding, {
        toValue: target,
        duration,
        easing: isWill ? Easing.bezier(0.2, 0.8, 0.25, 1) : Easing.out(Easing.quad),
        useNativeDriver: false,
      });
      activeAnimRef.current.start(({ finished }) => {
        if (finished) activeAnimRef.current = null;
      });
    },
    [keyboardPadding],
  );

  const ensureFocusedVisible = React.useCallback(
    (keyboardTopY: number): void => {
      if (!scrollRef?.current || keyboardTopY <= 0) return;
      const focused = (
        TextInput as unknown as {
          State?: {
            currentlyFocusedInput?: () => {
              measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void;
            } | null;
          };
        }
      ).State?.currentlyFocusedInput?.();
      if (!focused?.measureInWindow) return;
      focused.measureInWindow((_x, y, _w, h) => {
        if (!Number.isFinite(y) || !Number.isFinite(h) || h <= 0) return;
        const bottom = y + h;
        const clearance = keyboardTopY - 20;
        if (bottom > clearance && scrollRef.current) {
          const currentY = scrollOffsetY?.current ?? 0;
          const delta = bottom - clearance;
          scrollRef.current.scrollTo({ y: Math.max(0, currentY + delta), animated: true });
        }
      });
    },
    [scrollOffsetY, scrollRef],
  );

  const syncWithWindow = React.useCallback(
    (duration: number, isWill: boolean): void => {
      const rawHeight = rawKeyboardHeightRef.current;
      if (rawHeight <= 0) {
        activeAnimRef.current?.stop();
        animatePadding(0, duration, isWill);
        setAvoidState({ keyboardVisible: false, keyboardHeight: 0, availableHeight: 0 });
        return;
      }

      const apply = (measuredBottom: number | null, measuredHeight: number | null): void => {
        const containerH = measuredHeight && measuredHeight > 0 ? measuredHeight : layoutHeightRef.current;
        const alreadyShrunk =
          measuredBottom !== null && closedBottomRef.current > 0
            ? Math.max(0, closedBottomRef.current - measuredBottom)
            : 0;
        const neededPadding = Math.max(0, Math.round(rawHeight - offset - alreadyShrunk));
        const safeAvailable =
          containerH > 0
            ? Math.max(160, Math.round(containerH - neededPadding))
            : Math.max(160, Math.round(windowHeight - rawHeight - 64));

        animatePadding(neededPadding, duration, isWill);
        setAvoidState({
          keyboardVisible: true,
          keyboardHeight: rawHeight,
          availableHeight: safeAvailable,
        });

        const screenY = keyboardScreenYRef.current;
        const keyboardTopY =
          screenY > 0 && screenY < windowHeight ? screenY : Math.max(0, windowHeight - rawHeight);
        ensureFocusedVisible(keyboardTopY);
      };

      const node = containerRef.current as AvoidContainerRef | null;
      if (node?.measureInWindow) {
        node.measureInWindow((_x, y, _w, h) => {
          apply(Number.isFinite(y) && Number.isFinite(h) ? y + h : null, Number.isFinite(h) ? h : null);
        });
      } else {
        apply(null, null);
      }
    },
    [animatePadding, ensureFocusedVisible, offset, windowHeight],
  );

  const onLayout = React.useCallback(
    (e: LayoutChangeEvent): void => {
      const { height } = e.nativeEvent.layout;
      layoutHeightRef.current = height;

      if (rawKeyboardHeightRef.current <= 0) {
        const node = containerRef.current as AvoidContainerRef | null;
        if (node?.measureInWindow) {
          node.measureInWindow((_x, y, _w, h) => {
            if (rawKeyboardHeightRef.current <= 0 && Number.isFinite(y) && Number.isFinite(h) && h > 0) {
              closedBottomRef.current = y + h;
            }
          });
        }
        return;
      }

      // Android adjustResize 常在 keyboardDidShow 后补发一次 onLayout，这里重新对齐一次消除多余 padding
      syncWithWindow(90, false);
    },
    [syncWithWindow],
  );

  React.useEffect(() => {
    const clearSettle = (): void => {
      if (settleTimerRef.current) {
        clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
    };

    const handleShow = (e: KeyboardEvent, isWill: boolean): void => {
      const rawHeight = e.endCoordinates.height;
      rawKeyboardHeightRef.current = rawHeight;
      keyboardScreenYRef.current = e.endCoordinates.screenY ?? 0;
      const duration =
        e.duration && e.duration > 0 ? e.duration : Platform.OS === 'ios' ? 250 : 140;

      syncWithWindow(duration, isWill);
      clearSettle();
      if (!isWill) {
        // Android 上部分机型键盘弹出与窗口缩放分两帧到位，延迟再校验并自动滚焦点
        settleTimerRef.current = setTimeout(() => {
          settleTimerRef.current = null;
          if (rawKeyboardHeightRef.current > 0) syncWithWindow(80, false);
        }, 90);
      }
    };

    const handleHide = (e: KeyboardEvent | undefined, isWill: boolean): void => {
      clearSettle();
      rawKeyboardHeightRef.current = 0;
      keyboardScreenYRef.current = 0;
      const duration =
        e?.duration && e.duration > 0 ? e.duration : Platform.OS === 'ios' ? 250 : 120;
      activeAnimRef.current?.stop();
      Animated.timing(keyboardPadding, {
        toValue: 0,
        duration,
        easing: isWill ? Easing.bezier(0.2, 0.8, 0.25, 1) : Easing.out(Easing.quad),
        useNativeDriver: false,
      }).start();
      setAvoidState({ keyboardVisible: false, keyboardHeight: 0, availableHeight: 0 });
    };

    const willShowSub = Keyboard.addListener('keyboardWillShow', (e) => handleShow(e, true));
    const didShowSub = Keyboard.addListener('keyboardDidShow', (e) => handleShow(e, false));
    const willHideSub = Keyboard.addListener('keyboardWillHide', (e) => handleHide(e, true));
    const didHideSub = Keyboard.addListener('keyboardDidHide', (e) => handleHide(e, false));

    return () => {
      clearSettle();
      activeAnimRef.current?.stop();
      willShowSub.remove();
      didShowSub.remove();
      willHideSub.remove();
      didHideSub.remove();
    };
  }, [keyboardPadding, syncWithWindow]);

  return (
    <KeyboardAvoidContext.Provider value={avoidState}>
      <Animated.View
        ref={containerRef}
        collapsable={false}
        onLayout={onLayout}
        style={[styles.container, style, { paddingBottom: keyboardPadding }]}
      >
        {children}
      </Animated.View>
    </KeyboardAvoidContext.Provider>
  );
}

/** 轻量表单辅助 Hook：给 ScrollView 绑定键盘避让和滚动位置追踪 */
export function useKeyboardScrollAssist() {
  const scrollRef = React.useRef<React.ElementRef<typeof ScrollView> | null>(null);
  const scrollOffsetY = React.useRef(0);
  const onScroll = React.useCallback((e: NativeSyntheticEvent<NativeScrollEvent>): void => {
    scrollOffsetY.current = e.nativeEvent.contentOffset.y;
  }, []);
  return { scrollRef, scrollOffsetY, onScroll };
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
