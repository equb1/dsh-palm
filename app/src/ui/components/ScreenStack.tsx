import React from 'react';
import { Animated, StyleSheet, View, useWindowDimensions } from 'react-native';

import { motion } from '../theme';
import { ScreenActiveContext } from '../useStore';
import {
  computeStackPressRetentionOffset,
  resolveStackSlideRange,
  type PressRetentionInsets,
  type ResolvedPressRetentionInsets,
} from './screenStackGeometry';

/**
 * 页面栈横向转场期间向下传递的 Fabric ShadowNode 偏移补偿量（支持外层 App 栈 + 设置内层栈嵌套累加）。
 * 为 0 表示所有祖先页面栈均已静止落稳。
 */
export const ScreenTransitionOffsetContext = React.createContext(0);

/**
 * 在页面栈弹簧过渡期间为 Pressable 提供横向 pressRetentionOffset 补偿，
 * 抵消 Android Fabric 新架构下 `useNativeDriver: true` 动画期间 `dom::measure` 仍读到起始 `±width` 导致的 `LEAVE_PRESS_RECT` 首击取消。
 */
export function useStackPressRetentionOffset(
  base?: PressRetentionInsets,
): ResolvedPressRetentionInsets | undefined {
  const offset = React.useContext(ScreenTransitionOffsetContext);
  const top = base?.top;
  const bottom = base?.bottom;
  const left = base?.left;
  const right = base?.right;
  const hasBase = base !== undefined;
  return React.useMemo(
    () =>
      computeStackPressRetentionOffset(
        offset,
        hasBase ? { top, bottom, left, right } : undefined,
      ),
    [offset, hasBase, top, bottom, left, right],
  );
}

/** 仅收束原弹簧 ~480ms 之后肉眼不可见的亚像素长尾，完全保留 stiffness: 260 / damping: 32 的 120Hz 舒展曲线 */
const PAGE_SPRING_REST_DISPLACEMENT = 0.0035;
const PAGE_SPRING_REST_SPEED = 0.045;
const PAGE_SPRING_WATCHDOG_MS = 620;

/**
 * 轻量页面栈（U7 动效重做）。
 *
 * 旧实现是 ScreenFade：只有一个容器，切页时旧页瞬间卸载、新页先画一帧再
 * opacity.setValue(0)，视觉上就是“闪一下/雪花”。这里改成真正的栈：
 *  - 前进：新页从右侧 [width -> 0] 滑入，旧页同步 [0 -> -width] 滑出（等距并排推拉，永不重叠）；
 *  - 返回：当前页向右 [0 -> width] 滑出，目标页从 [-width -> 0] 回到原位；
 *  - 这样在 seaside 等透明动效背景主题下，切换任意页面都不会发生底层文字/桌宠透出重影。
 *  - 只动 translateX，全部 useNativeDriver。
 *
 * 非当前页用 ScreenActiveContext 冻结 useStore 订阅，避免详情页流式输出时
 * 底下首页/设置页跟着重渲染。
 */

interface PageEntry {
  key: string;
  depth: number;
  node: React.ReactNode;
}

interface Transition {
  targetIndex: number;
  fromIndex: number;
  direction: 'forward' | 'back';
}

export function ScreenStack({
  screenKey,
  depth,
  children,
}: {
  screenKey: string;
  depth: number;
  children: React.ReactNode;
}): React.ReactElement {
  const { width } = useWindowDimensions();
  const parentTransitionOffset = React.useContext(ScreenTransitionOffsetContext);
  const [prevKey, setPrevKey] = React.useState(screenKey);
  const [stack, setStack] = React.useState<PageEntry[]>([
    { key: screenKey, depth, node: children },
  ]);
  const [transition, setTransition] = React.useState<Transition | null>(null);
  const progress = React.useRef(new Animated.Value(1)).current;
  const animationRef = React.useRef<Animated.CompositeAnimation | null>(null);
  const widthRef = React.useRef(width);
  widthRef.current = width;

  // 当路由 key 改变时，在渲染阶段同步更新栈与转场状态，彻底杜绝首帧将新组件错挂入旧槽位的双重挂载与重复动画
  if (screenKey !== prevKey) {
    setPrevKey(screenKey);
    animationRef.current?.stop();
    let base = stack;
    if (transition) {
      base = transition.direction === 'back' ? stack.slice(0, transition.targetIndex + 1) : stack;
    }
    const existing = base.findIndex((p) => p.key === screenKey);
    if (existing >= 0 && existing < base.length - 1) {
      const outgoing = base[base.length - 1]!;
      const nextStack = [...base.slice(0, existing + 1), outgoing];
      setStack(nextStack);
      setTransition({ targetIndex: existing, fromIndex: nextStack.length - 1, direction: 'back' });
      progress.setValue(0);
    } else if (existing < 0) {
      const nextStack = [...base, { key: screenKey, depth, node: children }];
      setStack(nextStack);
      setTransition({
        targetIndex: nextStack.length - 1,
        fromIndex: Math.max(0, nextStack.length - 2),
        direction: 'forward',
      });
      progress.setValue(0);
    }
  }

  React.useEffect(() => {
    if (!transition) return;
    animationRef.current?.stop();
    let cancelled = false;
    let settled = false;
    const settle = (): void => {
      if (cancelled || settled) return;
      settled = true;
      animationRef.current = null;
      progress.setValue(1);
      if (transition.direction === 'back') {
        setStack((current) => current.slice(0, transition.targetIndex + 1));
      }
      setTransition(null);
    };

    // 完整保留原版 motion.spring.page（stiffness: 260, damping: 32）120Hz 舒展弹簧推拉手感，
    // 仅放宽亚像素静止阈值以裁掉 ~480ms 后肉眼不可见的 400ms 长尾，并加 620ms 兜底防原生回调丢失。
    const frame = requestAnimationFrame(() => {
      if (cancelled) return;
      const animation = Animated.spring(progress, {
        toValue: 1,
        ...motion.spring.page,
        restDisplacementThreshold: PAGE_SPRING_REST_DISPLACEMENT,
        restSpeedThreshold: PAGE_SPRING_REST_SPEED,
        useNativeDriver: true,
      });
      animationRef.current = animation;
      animation.start(({ finished }) => {
        if (!finished) return;
        settle();
      });
    });
    const watchdog = setTimeout(settle, PAGE_SPRING_WATCHDOG_MS);
    return () => {
      cancelled = true;
      clearTimeout(watchdog);
      cancelAnimationFrame(frame);
      animationRef.current?.stop();
    };
  }, [transition, progress]);

  // 固定四方向插值节点引用，避免设置页异步状态刷新导致转场中途重建原生插值节点
  const slideInterpolations = React.useMemo(() => {
    const w = Math.max(1, width);
    return {
      forwardEnter: progress.interpolate({ inputRange: [0, 1], outputRange: [w, 0] }),
      forwardExit: progress.interpolate({ inputRange: [0, 1], outputRange: [0, -w] }),
      backEnter: progress.interpolate({ inputRange: [0, 1], outputRange: [-w, 0] }),
      backExit: progress.interpolate({ inputRange: [0, 1], outputRange: [0, w] }),
    };
  }, [progress, width]);

  const activeIndex = transition ? transition.targetIndex : stack.length - 1;
  const selfTransitionOffset = transition ? Math.ceil(Math.max(width, 400)) + 48 : 0;
  const totalTransitionOffset = parentTransitionOffset + selfTransitionOffset;

  return (
    <ScreenTransitionOffsetContext.Provider value={totalTransitionOffset}>
      <View style={styles.fill}>
        {stack.map((page, index) => {
          const isActive = index === activeIndex;
          const isTarget = transition ? index === transition.targetIndex : index === stack.length - 1;
          const isOutgoing = transition ? index === transition.fromIndex : false;
          const visiblePage = isActive || (transition !== null && (isTarget || isOutgoing));
          // 关键修复：只有当前槽位 key 与传入的 screenKey 一致时才渲染最新的 children，旧槽位严格保留原节点，避免跨槽位双重挂载
          const isCurrentScreen = page.key === screenKey;
          if (isCurrentScreen) page.node = children;
          const node = isCurrentScreen ? children : page.node;

          const range = resolveStackSlideRange({
            width: widthRef.current,
            index,
            stackLength: stack.length,
            transition,
          });
          let translateX: Animated.AnimatedInterpolation<number> | number = range.to;
          if (transition && range.from !== range.to) {
            if (transition.direction === 'forward' && isTarget) {
              translateX = slideInterpolations.forwardEnter;
            } else if (transition.direction === 'forward' && isOutgoing) {
              translateX = slideInterpolations.forwardExit;
            } else if (transition.direction === 'back' && isTarget) {
              translateX = slideInterpolations.backEnter;
            } else if (transition.direction === 'back' && isOutgoing) {
              translateX = slideInterpolations.backExit;
            } else {
              translateX = progress.interpolate({
                inputRange: [0, 1],
                outputRange: [range.from, range.to],
              });
            }
          }

          return (
            <ScreenActiveContext.Provider key={page.key} value={isActive}>
              <Animated.View
                pointerEvents={isActive ? 'auto' : 'none'}
                style={[
                  StyleSheet.absoluteFill,
                  styles.page,
                  !visiblePage && styles.hidden,
                  { transform: [{ translateX }], zIndex: isActive ? stack.length + 2 : index + 1 },
                ]}
              >
                <View
                  style={styles.fill}
                  pointerEvents={isActive ? 'auto' : 'none'}
                  accessibilityElementsHidden={!isActive}
                  importantForAccessibility={isActive ? 'auto' : 'no-hide-descendants'}
                >
                  {node}
                </View>
              </Animated.View>
            </ScreenActiveContext.Provider>
          );
        })}
      </View>
    </ScreenTransitionOffsetContext.Provider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  page: { backgroundColor: 'transparent', overflow: 'hidden' },
  hidden: { display: 'none' },
});
