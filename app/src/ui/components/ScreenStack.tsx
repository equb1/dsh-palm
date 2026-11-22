import React from 'react';
import { Animated, StyleSheet, View, useWindowDimensions } from 'react-native';

import { motion } from '../theme';
import { ScreenActiveContext } from '../useStore';
import { resolveStackSlideRange } from './screenStackGeometry';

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
    // 延后 1 帧启动原生位移弹簧，让新页面首帧挂载完成后再起滑，避免前两帧被 JS 布局吃掉产生跳帧感
    const frame = requestAnimationFrame(() => {
      if (cancelled) return;
      const animation = Animated.spring(progress, {
        toValue: 1,
        ...motion.spring.page,
        useNativeDriver: true,
      });
      animationRef.current = animation;
      animation.start(({ finished }) => {
        if (!finished) return;
        animationRef.current = null;
        if (transition.direction === 'back') {
          setStack((current) => current.slice(0, transition.targetIndex + 1));
        }
        setTransition(null);
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      animationRef.current?.stop();
    };
  }, [transition, progress]);

  const activeIndex = transition ? transition.targetIndex : stack.length - 1;

  return (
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
        const translateX: Animated.AnimatedInterpolation<number> | number =
          transition && range.from !== range.to
            ? progress.interpolate({
                inputRange: [0, 1],
                outputRange: [range.from, range.to],
              })
            : range.to;

        return (
          <ScreenActiveContext.Provider key={page.key} value={isActive}>
            <Animated.View
              style={[
                StyleSheet.absoluteFill,
                styles.page,
                !visiblePage && styles.hidden,
                { transform: [{ translateX }], zIndex: index + 1 },
              ]}
            >
              <View
                style={styles.fill}
                pointerEvents={isActive ? 'auto' : 'none'}
                accessibilityElementsHidden={!isActive}
                importantForAccessibility={isActive ? 'auto' : 'no-hide-descendants'}
                accessible={isActive}
              >
                {node}
              </View>
            </Animated.View>
          </ScreenActiveContext.Provider>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  page: { backgroundColor: 'transparent', overflow: 'hidden' },
  hidden: { display: 'none' },
});
