import React from 'react';
import {
  Animated,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
  type KeyboardEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { getBottomInsetDp } from '../../lib/host';
import { motion, radius, space, useTheme } from '../theme';

/**
 * 底部弹层：遮罩原地淡入，面板单独从底部弹簧滑出。
 *
 * 旧实现用 `<Modal animationType="slide">`，遮罩和面板一起被推上来，观感
 * 廉价，而且面板首次挂载和动画同帧。这里把两者拆开，仍然只跑原生动画。
 */
export function BottomSheet({
  visible,
  onClose,
  children,
  sheetStyle,
  showHandle = true,
}: {
  visible: boolean;
  onClose: () => void;
  children: React.ReactNode;
  sheetStyle?: StyleProp<ViewStyle>;
  showHandle?: boolean;
}): React.ReactElement | null {
  const { height } = useWindowDimensions();
  const { palette } = useTheme();
  const [render, setRender] = React.useState(visible);
  const [bottomInset, setBottomInset] = React.useState(0);
  const [keyboardHeight, setKeyboardHeight] = React.useState(0);
  const renderRef = React.useRef(render);
  renderRef.current = render;
  const progress = React.useRef(new Animated.Value(visible ? 1 : 0)).current;
  const animationRef = React.useRef<Animated.CompositeAnimation | null>(null);

  React.useEffect(() => {
    if (!visible) {
      setKeyboardHeight(0);
      return;
    }
    const onShow = (e: KeyboardEvent): void => {
      setKeyboardHeight(Math.max(0, Math.round(e.endCoordinates.height)));
    };
    const onHide = (): void => setKeyboardHeight(0);
    const showEv = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEv = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const s1 = Keyboard.addListener(showEv, onShow);
    const s2 = Keyboard.addListener(hideEv, onHide);
    return () => {
      s1.remove();
      s2.remove();
    };
  }, [visible]);

  React.useEffect(() => {
    let alive = true;
    void getBottomInsetDp().then((inset) => {
      if (alive && inset > 0) setBottomInset(inset);
    });
    return () => {
      alive = false;
    };
  }, []);

  React.useEffect(() => {
    if (visible) {
      setRender(true);
      progress.setValue(0);
      const frame = requestAnimationFrame(() => {
        animationRef.current?.stop();
        animationRef.current = Animated.spring(progress, {
          toValue: 1,
          ...motion.spring.sheet,
          useNativeDriver: true,
        });
        animationRef.current.start();
      });
      return () => cancelAnimationFrame(frame);
    }
    if (!renderRef.current) return;
    animationRef.current?.stop();
    animationRef.current = Animated.timing(progress, {
      toValue: 0,
      duration: 220,
      easing: motion.easing.fluid,
      useNativeDriver: true,
    });
    animationRef.current.start(({ finished }) => {
      if (finished) setRender(false);
    });
    return () => animationRef.current?.stop();
  }, [visible, progress]);

  if (!render) return null;

  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose}>
      <View style={styles.fill}>
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: palette.backdrop, opacity: progress },
          ]}
        >
          <Pressable
            style={{ flex: 1 }}
            accessibilityLabel="关闭弹层"
            onPress={onClose}
          />
        </Animated.View>
        <Animated.View
          style={[
            styles.sheet,
            {
              backgroundColor: palette.bg,
              borderTopLeftRadius: radius.xl,
              borderTopRightRadius: radius.xl,
              borderTopWidth: StyleSheet.hairlineWidth,
              borderColor: palette.borderStrong,
              padding: space.lg,
              paddingBottom: Math.max(space.lg + bottomInset, space.md + keyboardHeight),
              maxHeight: keyboardHeight > 0 ? Math.max(220, height - 48) : undefined,
            },
            sheetStyle,
            {
              transform: [
                {
                  translateY: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [Math.max(420, height * 0.7), 0],
                  }),
                },
              ],
            },
          ]}
        >
          {showHandle ? (
            <View style={[styles.handle, { backgroundColor: palette.borderStrong }]} />
          ) : null}
          {children}
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginTop: -4,
    marginBottom: space.sm,
  },
});
