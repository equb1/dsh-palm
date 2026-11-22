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

import { computeKeyboardAvoidPadding } from './keyboardAvoidMath';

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
 * 通用键盘避让容器（兼容 Android adjustResize、Android 15/16 edgeToEdge、iOS 及 Modal 内嵌场景）：
 * 1. 用 syncEpochRef 严格隔离每次弹起/收起周期，彻底消灭长会话里异步 measureInWindow
 *    在键盘收起后晚到从而把输入框永久顶卡在半空的竞态；
 * 2. Android 键盘收起时立即同步归零 paddingBottom 并做 160ms 二次可见性复核，不被长列表
 *    Markdown 重排阻塞；
 * 3. KeyboardAvoidContext 仅在数值变化时触发更新，避免长会话流式渲染期间冗余广播。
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

  const syncEpochRef = React.useRef(0);
  const rawKeyboardHeightRef = React.useRef(0);
  const keyboardScreenYRef = React.useRef(0);
  const closedBottomRef = React.useRef(0);
  const layoutHeightRef = React.useRef(0);
  const lastPaddingRef = React.useRef(0);
  const settleTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideVerifyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const [avoidState, setAvoidState] = React.useState<KeyboardAvoidState>({
    keyboardVisible: false,
    keyboardHeight: 0,
    availableHeight: 0,
  });

  const updateAvoidState = React.useCallback((next: KeyboardAvoidState): void => {
    setAvoidState((prev) =>
      prev.keyboardVisible === next.keyboardVisible &&
      prev.keyboardHeight === next.keyboardHeight &&
      prev.availableHeight === next.availableHeight
        ? prev
        : next,
    );
  }, []);

  const animatePadding = React.useCallback(
    (target: number, duration: number, isWill: boolean): void => {
      activeAnimRef.current?.stop();
      activeAnimRef.current = null;
      const clamped = Math.max(0, Math.round(target));
      if (clamped === lastPaddingRef.current) return;
      lastPaddingRef.current = clamped;

      // 收起归零或 Android 上直接同步到位，杜绝长会话下 JS paddingBottom 补间动画卡在半途
      if (clamped <= 0 || (Platform.OS === 'android' && duration <= 120)) {
        keyboardPadding.setValue(clamped);
        return;
      }
      const anim = Animated.timing(keyboardPadding, {
        toValue: clamped,
        duration,
        easing: isWill ? Easing.bezier(0.22, 1, 0.36, 1) : Easing.out(Easing.cubic),
        useNativeDriver: false,
      });
      activeAnimRef.current = anim;
      anim.start(({ finished }) => {
        if (finished && activeAnimRef.current === anim) {
          activeAnimRef.current = null;
        }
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
        if (rawKeyboardHeightRef.current <= 0) return;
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
    (duration: number, isWill: boolean, requestEpoch: number): void => {
      const rawHeight = rawKeyboardHeightRef.current;
      if (rawHeight <= 0 || requestEpoch !== syncEpochRef.current) {
        animatePadding(0, 0, false);
        updateAvoidState({ keyboardVisible: false, keyboardHeight: 0, availableHeight: 0 });
        return;
      }

      const apply = (measuredBottom: number | null, measuredHeight: number | null): void => {
        const result = computeKeyboardAvoidPadding({
          requestEpoch,
          currentEpoch: syncEpochRef.current,
          rawKeyboardHeight: rawKeyboardHeightRef.current,
          offset,
          closedBottom: closedBottomRef.current,
          measuredBottom,
          measuredHeight,
          layoutHeight: layoutHeightRef.current,
          windowHeight,
        });
        if (result.stale) return;

        animatePadding(result.paddingBottom, duration, isWill);
        updateAvoidState({
          keyboardVisible: true,
          keyboardHeight: rawKeyboardHeightRef.current,
          availableHeight: result.availableHeight,
        });

        const screenY = keyboardScreenYRef.current;
        const keyboardTopY =
          screenY > 0 && screenY < windowHeight
            ? screenY
            : Math.max(0, windowHeight - rawKeyboardHeightRef.current);
        ensureFocusedVisible(keyboardTopY);
      };

      const node = containerRef.current as AvoidContainerRef | null;
      if (node?.measureInWindow) {
        node.measureInWindow((_x, y, _w, h) => {
          apply(
            Number.isFinite(y) && Number.isFinite(h) ? y + h : null,
            Number.isFinite(h) ? h : null,
          );
        });
      } else {
        apply(null, null);
      }
    },
    [animatePadding, ensureFocusedVisible, offset, updateAvoidState, windowHeight],
  );

  const onLayout = React.useCallback(
    (e: LayoutChangeEvent): void => {
      const { height } = e.nativeEvent.layout;
      layoutHeightRef.current = height;

      if (rawKeyboardHeightRef.current <= 0) {
        // 键盘未弹出时，确保 padding 恒为 0 并校准闭合态底边
        if (lastPaddingRef.current !== 0) {
          animatePadding(0, 0, false);
        }
        const epochAtLayout = syncEpochRef.current;
        const node = containerRef.current as AvoidContainerRef | null;
        if (node?.measureInWindow) {
          node.measureInWindow((_x, y, _w, h) => {
            if (
              syncEpochRef.current === epochAtLayout &&
              rawKeyboardHeightRef.current <= 0 &&
              Number.isFinite(y) &&
              Number.isFinite(h) &&
              h > 0
            ) {
              closedBottomRef.current = Math.max(closedBottomRef.current, y + h);
            }
          });
        }
        return;
      }

      // Android adjustResize 常在 keyboardDidShow 后补发一次 onLayout，这里按当前 epoch 重对齐消除多余 padding
      syncWithWindow(80, false, syncEpochRef.current);
    },
    [animatePadding, syncWithWindow],
  );

  React.useEffect(() => {
    const clearTimers = (): void => {
      if (settleTimerRef.current) {
        clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
      if (hideVerifyTimerRef.current) {
        clearTimeout(hideVerifyTimerRef.current);
        hideVerifyTimerRef.current = null;
      }
    };

    const handleShow = (e: KeyboardEvent, isWill: boolean): void => {
      clearTimers();
      syncEpochRef.current += 1;
      const epoch = syncEpochRef.current;
      const rawHeight = e.endCoordinates.height;
      rawKeyboardHeightRef.current = rawHeight;
      keyboardScreenYRef.current = e.endCoordinates.screenY ?? 0;
      const duration =
        e.duration && e.duration > 0 ? e.duration : Platform.OS === 'ios' ? 240 : 100;

      syncWithWindow(duration, isWill, epoch);
      if (!isWill) {
        // Android 上部分机型键盘弹出与窗口缩放分两帧到位，延迟校验一次即可
        settleTimerRef.current = setTimeout(() => {
          settleTimerRef.current = null;
          if (syncEpochRef.current === epoch && rawKeyboardHeightRef.current > 0) {
            syncWithWindow(80, false, epoch);
          }
        }, 90);
      }
    };

    const handleHide = (e: KeyboardEvent | undefined, isWill: boolean): void => {
      clearTimers();
      syncEpochRef.current += 1;
      const hideEpoch = syncEpochRef.current;
      rawKeyboardHeightRef.current = 0;
      keyboardScreenYRef.current = 0;
      activeAnimRef.current?.stop();
      activeAnimRef.current = null;
      if (Platform.OS === 'ios' && isWill) {
        const duration = e?.duration && e.duration > 0 ? e.duration : 240;
        lastPaddingRef.current = 0;
        const anim = Animated.timing(keyboardPadding, {
          toValue: 0,
          duration,
          easing: Easing.bezier(0.22, 1, 0.36, 1),
          useNativeDriver: false,
        });
        activeAnimRef.current = anim;
        anim.start(({ finished }) => {
          if (finished && activeAnimRef.current === anim) activeAnimRef.current = null;
        });
      } else {
        lastPaddingRef.current = 0;
        keyboardPadding.setValue(0);
      }
      updateAvoidState({ keyboardVisible: false, keyboardHeight: 0, availableHeight: 0 });
      // 160ms 复核：防止部分 Android 机型键盘关闭瞬间重排导致残留非零 padding
      hideVerifyTimerRef.current = setTimeout(() => {
        hideVerifyTimerRef.current = null;
        if (syncEpochRef.current !== hideEpoch) return;
        const visible =
          typeof (Keyboard as unknown as { isVisible?: () => boolean }).isVisible === 'function'
            ? (Keyboard as unknown as { isVisible: () => boolean }).isVisible()
            : false;
        if (!visible) {
          rawKeyboardHeightRef.current = 0;
          lastPaddingRef.current = 0;
          keyboardPadding.setValue(0);
          updateAvoidState({ keyboardVisible: false, keyboardHeight: 0, availableHeight: 0 });
        }
      }, 160);
    };

    const willShowSub = Keyboard.addListener('keyboardWillShow', (e) => handleShow(e, true));
    const didShowSub = Keyboard.addListener('keyboardDidShow', (e) => handleShow(e, false));
    const willHideSub = Keyboard.addListener('keyboardWillHide', (e) => handleHide(e, true));
    const didHideSub = Keyboard.addListener('keyboardDidHide', (e) => handleHide(e, false));

    return () => {
      clearTimers();
      activeAnimRef.current?.stop();
      activeAnimRef.current = null;
      willShowSub.remove();
      didShowSub.remove();
      willHideSub.remove();
      didHideSub.remove();
    };
  }, [keyboardPadding, syncWithWindow, updateAvoidState]);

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
