import React from 'react';
import { Image, Platform, Pressable, StatusBar, StyleSheet, Text, View } from 'react-native';

import { AnimatedModal } from './AnimatedModal';
import { BrandIcon } from './BrandIcon';
import { radius, space, typography } from '../theme';

export interface ImageLightboxModalProps {
  visible: boolean;
  uri?: string;
  title?: string;
  subtitle?: string;
  onClose: () => void;
}

/** 图片放大预览弹层：全屏黑底展示原图，点右上角或空白处关闭。 */
export function ImageLightboxModal({
  visible,
  uri,
  title,
  subtitle,
  onClose,
}: ImageLightboxModalProps): React.ReactElement | null {
  const topOffset = Platform.OS === 'android' ? StatusBar.currentHeight ?? 24 : 44;
  const open = Boolean(visible && uri);

  return (
    <AnimatedModal
      visible={open}
      variant="lightbox"
      backdropColor="rgba(8, 11, 16, 0.94)"
      onRequestClose={onClose}
    >
      {uri ? (
        <View style={styles.root}>
          <Pressable accessibilityRole="button" accessibilityLabel="关闭图片预览" onPress={onClose} style={styles.backdrop} />
          <View style={[styles.topBar, { paddingTop: topOffset + space.sm }]}>
            <View style={styles.meta}>
              {title ? (
                <Text numberOfLines={1} style={styles.title}>
                  {title}
                </Text>
              ) : null}
              {subtitle ? (
                <Text numberOfLines={1} style={styles.subtitle}>
                  {subtitle}
                </Text>
              ) : null}
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭"
              hitSlop={10}
              onPress={onClose}
              style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
            >
              <BrandIcon name="close" size={18} color="#FFFFFF" strokeWidth={2} />
            </Pressable>
          </View>
          <View pointerEvents="box-none" style={styles.imageStage}>
            <Image
              accessibilityLabel={title ?? '图片预览'}
              source={{ uri }}
              resizeMode="contain"
              style={styles.image}
            />
          </View>
        </View>
      ) : null}
    </AnimatedModal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  backdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    gap: space.md,
    zIndex: 2,
  },
  meta: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    ...typography.body,
    fontWeight: '600',
    color: '#F8FAFC',
  },
  subtitle: {
    ...typography.caption,
    color: 'rgba(248, 250, 252, 0.72)',
    marginTop: 2,
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  imageStage: {
    flex: 1,
    paddingHorizontal: space.md,
    paddingBottom: space.xl,
    justifyContent: 'center',
    alignItems: 'center',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  pressed: {
    opacity: 0.75,
  },
});
