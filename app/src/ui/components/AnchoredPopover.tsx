import React from 'react';
import {
  Animated,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';

import { motion, radius, space, useTheme, useThemedStyles, type Theme } from '../theme';
import { BrandIcon } from './BrandIcon';
import type { PickerOption } from './PickerSheet';

export interface PopoverAnchorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AnchoredPopoverProps {
  visible: boolean;
  anchor: PopoverAnchorRect | null;
  title?: string;
  options: PickerOption[];
  activeId?: string | null;
  onSelect: (id: string) => void;
  onClose: () => void;
}

/**
 * 就地锚定气泡选择菜单：紧贴胶囊按钮上方轻盈展开，避免全屏黑幕与底层抽屉打断对话流。
 * 支持权限切换与预设选择等 2~6 项的紧凑开关。
 */
export function AnchoredPopover({
  visible,
  anchor,
  title,
  options,
  activeId,
  onSelect,
  onClose,
}: AnchoredPopoverProps): React.ReactElement | null {
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [render, setRender] = React.useState(visible);
  const renderRef = React.useRef(render);
  renderRef.current = render;
  const progress = React.useRef(new Animated.Value(visible ? 1 : 0)).current;
  const animRef = React.useRef<Animated.CompositeAnimation | null>(null);

  React.useEffect(() => {
    if (visible) {
      setRender(true);
      progress.setValue(0);
      const frame = requestAnimationFrame(() => {
        animRef.current?.stop();
        animRef.current = Animated.spring(progress, {
          toValue: 1,
          speed: 24,
          bounciness: 5,
          useNativeDriver: true,
        });
        animRef.current.start();
      });
      return () => cancelAnimationFrame(frame);
    }
    if (!renderRef.current) return;
    animRef.current?.stop();
    animRef.current = Animated.timing(progress, {
      toValue: 0,
      duration: 120,
      easing: motion.easing.standard,
      useNativeDriver: true,
    });
    animRef.current.start(({ finished }) => {
      if (finished) setRender(false);
    });
    return () => animRef.current?.stop();
  }, [visible, progress]);

  if (!render) return null;

  const cardWidth = Math.min(276, Math.max(220, windowWidth - 32));
  const left = anchor
    ? Math.max(12, Math.min(windowWidth - cardWidth - 12, anchor.x))
    : Math.max(12, Math.round((windowWidth - cardWidth) / 2));
  const bottom = anchor
    ? Math.max(76, Math.min(windowHeight - 120, windowHeight - anchor.y + 8))
    : 120;
  const maxCardHeight = Math.max(180, Math.min(340, windowHeight - bottom - 48));

  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose}>
      <View style={styles.fill}>
        <Pressable
          style={styles.backdrop}
          accessibilityLabel="关闭选择菜单"
          onPress={onClose}
        />
        <Animated.View
          style={[
            styles.card,
            {
              width: cardWidth,
              left,
              bottom,
              maxHeight: maxCardHeight,
              opacity: progress,
              transform: [
                {
                  translateY: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [8, 0],
                  }),
                },
                {
                  scale: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.95, 1],
                  }),
                },
              ],
            },
          ]}
        >
          {title ? <Text style={styles.title}>{title}</Text> : null}
          <ScrollView bounces={false} keyboardShouldPersistTaps="handled">
            {options.map((option) => {
              const active = option.id === activeId;
              return (
                <Pressable
                  key={option.id}
                  accessibilityRole="button"
                  accessibilityLabel={option.label}
                  onPress={() => {
                    onSelect(option.id);
                    onClose();
                  }}
                  style={({ pressed }) => [
                    styles.item,
                    active && styles.itemActive,
                    pressed && { opacity: 0.72 },
                  ]}
                >
                  {option.icon ? (
                    <BrandIcon
                      name={option.icon}
                      size={16}
                      color={active ? palette.blue : palette.textDim}
                      strokeWidth={1.8}
                    />
                  ) : option.glyph ? (
                    <Text style={styles.glyph}>{option.glyph}</Text>
                  ) : null}
                  <View style={styles.itemBody}>
                    <Text style={[styles.label, active && styles.labelActive]} numberOfLines={1}>
                      {option.label}
                    </Text>
                    {option.hint ? (
                      <Text style={styles.hint} numberOfLines={2}>
                        {option.hint}
                      </Text>
                    ) : null}
                  </View>
                  {active ? (
                    <BrandIcon name="check" size={15} color={palette.blue} strokeWidth={2.2} />
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    fill: { flex: 1 },
    backdrop: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(0, 0, 0, 0.08)',
    },
    card: {
      position: 'absolute',
      backgroundColor: c.bgElevated,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      padding: space.sm,
      gap: 2,
      shadowColor: c.shadow,
      shadowOpacity: 0.14,
      shadowRadius: 16,
      shadowOffset: { width: 0, height: 6 },
      elevation: 8,
    },
    title: {
      color: c.textFaint,
      fontSize: 11,
      fontWeight: '600',
      paddingHorizontal: space.sm,
      paddingTop: 2,
      paddingBottom: 4,
    },
    item: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 10,
      paddingVertical: 9,
      borderRadius: radius.md,
    },
    itemActive: {
      backgroundColor: c.blueSoft,
    },
    glyph: {
      fontSize: 14,
      color: c.textDim,
      width: 18,
      textAlign: 'center',
    },
    itemBody: {
      flex: 1,
      gap: 1,
    },
    label: {
      color: c.text,
      fontSize: 13.5,
      fontWeight: '500',
    },
    labelActive: {
      color: c.blue,
      fontWeight: '600',
    },
    hint: {
      color: c.textFaint,
      fontSize: 11,
      lineHeight: 15,
    },
  });
