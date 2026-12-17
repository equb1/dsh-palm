import React from 'react';
import {
  Animated,
  Modal,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { motion, useTheme } from '../theme';

export type AnimatedModalVariant = 'page' | 'dialog' | 'lightbox';

export interface AnimatedModalProps {
  visible: boolean;
  onRequestClose?: () => void;
  /**
   * - page：全屏工具页（文件/HTML/浏览器/OAuth/全屏代码/宽表），120Hz 柔顺推入 + 完整退场
   * - dialog：居中浮窗/菜单/风险确认，独立遮罩渐变 + snappy 轻缩放进退
   * - lightbox：沉浸看图模式，纯黑背景渐显 + 图片缩放进退
   */
  variant?: AnimatedModalVariant;
  /** page 变体的滑入方向：默认 'bottom' 柔和上浮，'right' 与页面栈一致横向侧滑 */
  from?: 'bottom' | 'right';
  /** 点击遮罩是否关闭（仅 dialog / lightbox 生效，默认 true） */
  dismissOnBackdropPress?: boolean;
  backdropColor?: string;
  statusBarTranslucent?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
  onDismissed?: () => void;
  children: React.ReactNode;
}

const MODAL_SPRING_REST = {
  restDisplacementThreshold: 0.003,
  restSpeedThreshold: 0.04,
};

/**
 * 全应用统一动效 Modal 容器：
 * - 底层固定 `Modal animationType="none" transparent`，彻底替代生硬的原生 slide / fade；
 * - 关闭时保留最后一帧内容快照直到退场动画完整结束再卸载，消灭 0ms 瞬闪；
 * - 全程 `useNativeDriver: true`，保持 120Hz 零过冲阻尼质感。
 */
export function AnimatedModal({
  visible,
  onRequestClose,
  variant = 'page',
  from = 'bottom',
  dismissOnBackdropPress = true,
  backdropColor,
  statusBarTranslucent = true,
  contentStyle,
  onDismissed,
  children,
}: AnimatedModalProps): React.ReactElement | null {
  const { palette } = useTheme();
  const { width, height } = useWindowDimensions();
  const [mounted, setMounted] = React.useState(visible);
  const mountedRef = React.useRef(mounted);
  mountedRef.current = mounted;
  const progress = React.useRef(new Animated.Value(visible ? 1 : 0)).current;
  const animRef = React.useRef<Animated.CompositeAnimation | null>(null);
  const onDismissedRef = React.useRef(onDismissed);
  onDismissedRef.current = onDismissed;

  // 退场期间保留最后一份非空内容，防止父组件把 payload 置 null 后退出帧变空白
  const cachedChildrenRef = React.useRef<React.ReactNode>(children);
  if (visible && children != null) {
    cachedChildrenRef.current = children;
  }

  React.useEffect(() => {
    if (visible) {
      setMounted(true);
      animRef.current?.stop();
      progress.setValue(0);
      const frame = requestAnimationFrame(() => {
        const springCfg = variant === 'page' ? motion.spring.page : motion.spring.snappy;
        animRef.current = Animated.spring(progress, {
          toValue: 1,
          ...springCfg,
          ...MODAL_SPRING_REST,
          useNativeDriver: true,
        });
        animRef.current.start();
      });
      return () => {
        cancelAnimationFrame(frame);
        animRef.current?.stop();
      };
    }

    if (!mountedRef.current) return;
    animRef.current?.stop();
    const exitDuration = variant === 'page' ? motion.duration.sheetExit : motion.duration.exit;
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      animRef.current = null;
      setMounted(false);
      if (onDismissedRef.current) {
        requestAnimationFrame(() => {
          onDismissedRef.current?.();
        });
      }
    };
    animRef.current = Animated.timing(progress, {
      toValue: 0,
      duration: exitDuration,
      easing: motion.easing.exit,
      useNativeDriver: true,
    });
    animRef.current.start(({ finished }) => {
      if (finished) finish();
    });
    const watchdog = setTimeout(finish, exitDuration + 90);
    return () => {
      clearTimeout(watchdog);
      animRef.current?.stop();
    };
  }, [visible, variant, progress]);

  if (!mounted) return null;

  const renderedChildren = visible ? children : cachedChildrenRef.current;
  const resolvedBackdrop =
    backdropColor ??
    (variant === 'lightbox'
      ? 'rgba(0,0,0,0.92)'
      : variant === 'page'
        ? 'rgba(0,0,0,0.34)'
        : palette.backdrop);

  const animatedContainerStyle: Animated.AnimatedProps<ViewStyle> =
    variant === 'page'
      ? from === 'right'
        ? {
            opacity: progress.interpolate({
              inputRange: [0, 0.25, 1],
              outputRange: [0.6, 1, 1],
            }),
            transform: [
              {
                translateX: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [Math.max(width, 320), 0],
                }),
              },
            ],
          }
        : {
            opacity: progress.interpolate({
              inputRange: [0, 0.3, 1],
              outputRange: [0, 1, 1],
            }),
            transform: [
              {
                translateY: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [Math.min(Math.max(height * 0.16, 48), 110), 0],
                }),
              },
              {
                scale: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.98, 1],
                }),
              },
            ],
          }
      : variant === 'lightbox'
        ? {
            opacity: progress,
            transform: [
              {
                scale: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.92, 1],
                }),
              },
            ],
          }
        : {
            opacity: progress,
            transform: [
              {
                scale: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.94, 1],
                }),
              },
              {
                translateY: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [10, 0],
                }),
              },
            ],
          };

  return (
    <Modal
      visible
      transparent
      animationType="none"
      statusBarTranslucent={statusBarTranslucent}
      onRequestClose={onRequestClose}
    >
      <View style={styles.root} pointerEvents={visible ? 'auto' : 'none'}>
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: resolvedBackdrop,
              opacity: progress,
            },
          ]}
        />
        {variant !== 'page' && dismissOnBackdropPress && onRequestClose ? (
          <Pressable style={StyleSheet.absoluteFill} onPress={onRequestClose} />
        ) : null}
        <Animated.View
          pointerEvents="box-none"
          style={[
            variant === 'page' ? styles.pageBody : styles.overlayBody,
            animatedContainerStyle,
            contentStyle,
          ]}
        >
          {renderedChildren}
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  pageBody: {
    flex: 1,
  },
  overlayBody: {
    flex: 1,
  },
});
