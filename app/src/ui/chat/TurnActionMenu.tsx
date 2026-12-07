import React from 'react';
import {
  Animated,
  Dimensions,
  Modal,
  Pressable,
  StyleSheet,
  Text,
} from 'react-native';

import { BrandIcon, type BrandIconName } from '../components/BrandIcon';
import { motion, radius, space, useTheme, useThemedStyles, type Theme } from '../theme';

export interface TurnActionAnchor {
  x: number;
  y: number;
}

/**
 * WorkBuddy 风格长按浮动操作菜单：
 * 复制内容 / 节选复制 / 重新生成 / 分享。
 */
export function TurnActionMenu({
  visible,
  anchor,
  onClose,
  onCopy,
  onExcerpt,
  onQuote,
  onRegenerate,
  onShare,
}: {
  visible: boolean;
  anchor: TurnActionAnchor | null;
  onClose: () => void;
  onCopy: () => void;
  onExcerpt: () => void;
  onQuote?: () => void;
  onRegenerate?: () => void;
  onShare?: () => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const progress = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    if (!visible) {
      progress.setValue(0);
      return;
    }
    progress.setValue(0);
    const frame = requestAnimationFrame(() => {
      Animated.timing(progress, {
        toValue: 1,
        duration: 165,
        easing: motion.easing.decelerate,
        useNativeDriver: true,
      }).start();
    });
    return () => cancelAnimationFrame(frame);
  }, [visible, progress]);

  if (!visible) return <></>;

  const { width, height } = Dimensions.get('window');
  const menuW = 204;
  const itemCount = 2 + (onQuote ? 1 : 0) + (onRegenerate ? 1 : 0) + (onShare ? 1 : 0);
  const menuH = itemCount * 46 + 12;
  const openUpward = Boolean(anchor && anchor.y > height * 0.58);
  const rawX = anchor ? anchor.x - menuW * 0.5 : (width - menuW) * 0.5;
  const rawY = anchor
    ? openUpward
      ? anchor.y - menuH - 12
      : anchor.y - 24
    : (height - menuH) * 0.45;
  const left = Math.max(16, Math.min(width - menuW - 16, rawX));
  const top = Math.max(64, Math.min(height - menuH - 96, rawY));

  const items: Array<{ key: string; icon: BrandIconName; label: string; onPress: () => void }> = [
    {
      key: 'copy',
      icon: 'copy',
      label: '复制内容',
      onPress: () => {
        onClose();
        onCopy();
      },
    },
    {
      key: 'excerpt',
      icon: 'fileText',
      label: '节选复制',
      onPress: () => {
        onClose();
        onExcerpt();
      },
    },
    ...(onQuote
      ? [
          {
            key: 'quote',
            icon: 'cornerDownLeft' as BrandIconName,
            label: '引用此条追问',
            onPress: () => {
              onClose();
              onQuote();
            },
          },
        ]
      : []),
    ...(onRegenerate
      ? [
          {
            key: 'regen',
            icon: 'refresh' as BrandIconName,
            label: '重新生成',
            onPress: () => {
              onClose();
              onRegenerate();
            },
          },
        ]
      : []),
    ...(onShare
      ? [
          {
            key: 'share',
            icon: 'share' as BrandIconName,
            label: '分享',
            onPress: () => {
              onClose();
              onShare();
            },
          },
        ]
      : []),
  ];

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      <Animated.View style={[styles.backdrop, { opacity: progress }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <Animated.View
          style={[
            styles.menuCard,
            {
              width: menuW,
              left,
              top,
              opacity: progress,
              transform: [
                {
                  translateY: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [openUpward ? 8 : -8, 0],
                  }),
                },
                {
                  scale: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.92, 1],
                  }),
                },
              ],
            },
          ]}
        >
          {items.map((item, idx) => (
            <Pressable
              key={item.key}
              accessibilityRole="button"
              accessibilityLabel={item.label}
              onPress={item.onPress}
              style={({ pressed }) => [
                styles.menuRow,
                idx > 0 && styles.menuRowDivider,
                pressed && styles.menuRowPressed,
              ]}
            >
              <BrandIcon name={item.icon} size={16} color={palette.text} strokeWidth={1.8} />
              <Text style={styles.menuLabel}>{item.label}</Text>
            </Pressable>
          ))}
        </Animated.View>
      </Animated.View>
    </Modal>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(15, 17, 21, 0.14)',
    },
    menuCard: {
      position: 'absolute',
      backgroundColor: c.bg,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      paddingVertical: 6,
      shadowColor: c.shadow,
      shadowOpacity: 0.16,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 6 },
      elevation: 10,
    },
    menuRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.md,
      paddingHorizontal: 16,
      height: 46,
    },
    menuRowDivider: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    menuRowPressed: {
      backgroundColor: c.glassStrong,
    },
    menuLabel: {
      color: c.text,
      fontSize: 14.5,
      fontWeight: '500',
    },
  });

