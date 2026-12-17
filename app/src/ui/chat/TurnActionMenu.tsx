import React from 'react';
import {
  Dimensions,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { BrandIcon, type BrandIconName } from '../components/BrandIcon';
import { AnimatedModal } from '../components/AnimatedModal';
import { radius, space, useTheme, useThemedStyles, type Theme } from '../theme';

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
  onDistillSkill,
}: {
  visible: boolean;
  anchor: TurnActionAnchor | null;
  onClose: () => void;
  onCopy: () => void;
  onExcerpt: () => void;
  onQuote?: () => void;
  onRegenerate?: () => void;
  onShare?: () => void;
  onDistillSkill?: () => void;
}): React.ReactElement | null {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);

  const { width, height } = Dimensions.get('window');
  const menuW = 204;
  const itemCount =
    2 +
    (onQuote ? 1 : 0) +
    (onRegenerate ? 1 : 0) +
    (onShare ? 1 : 0) +
    (onDistillSkill ? 1 : 0);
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
    ...(onDistillSkill
      ? [
          {
            key: 'distill-skill',
            icon: 'sparkles' as BrandIconName,
            label: '沉淀为技能',
            onPress: () => {
              onClose();
              onDistillSkill();
            },
          },
        ]
      : []),
  ];

  return (
    <AnimatedModal
      visible={visible}
      variant="dialog"
      backdropColor="rgba(15, 17, 21, 0.14)"
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.menuCard,
          {
            width: menuW,
            left,
            top,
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
      </View>
    </AnimatedModal>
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

