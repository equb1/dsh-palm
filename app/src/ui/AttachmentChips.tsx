import React, { useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { showToast } from '../lib/uiDialog';
import { classifyFileForViewer, openInAppFileViewer } from '../lib/fileViewerCore';

import {
  attachmentBadgeColor,
  attachmentFormatLabel,
  attachmentImageUri,
  formatByteSize,
} from '../lib/attachments/preview';
import type { AttachmentEngine, AttachmentKind } from '../lib/attachments/types';
import { openWorkspaceFile } from '../lib/fileActions';
import { BrandIcon, type BrandIconName } from './components/BrandIcon';
import { ImageLightboxModal } from './components/ImageLightboxModal';
import { radius, space, typography, useTheme, useThemedStyles, type Theme } from './theme';

export interface AttachmentChipItem {
  id: string;
  name: string;
  displayName?: string;
  kind: AttachmentKind;
  path?: string;
  relPath?: string;
  mime?: string;
  bytes?: number;
  engine?: AttachmentEngine;
  /** 仅保存路径时的简短提示 */
  hint?: string;
}

export interface AttachmentChipsProps {
  items: AttachmentChipItem[];
  onRemove?: (id: string) => void;
  /** 覆盖默认的点击预览行为 */
  onPress?: (item: AttachmentChipItem) => void;
}

const KIND_ICON: Record<AttachmentKind, BrandIconName> = {
  image: 'image',
  document: 'fileText',
  file: 'folder',
  video: 'video',
  audio: 'audio',
};

/**
 * 输入框上方待发附件条：
 * - 图片渲染 58×58 圆角缩略图 + 右上角 ×，点击全屏放大预览；
 * - 文件渲染紧凑卡片（类型徽标 + 文件名 + 格式·体积），点击调起系统预览。
 */
export function AttachmentChips({
  items,
  onRemove,
  onPress,
}: AttachmentChipsProps): React.ReactElement | null {
  const { semantic } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [previewItem, setPreviewItem] = useState<{ uri: string; title: string; subtitle?: string } | null>(
    null,
  );

  if (items.length === 0) return null;

  const handleOpen = (item: AttachmentChipItem): void => {
    if (onPress) {
      onPress(item);
      return;
    }
    const imageUri = item.kind === 'image' ? attachmentImageUri(item.path) : undefined;
    if (imageUri) {
      const sizeText = formatByteSize(item.bytes);
      setPreviewItem({
        uri: imageUri,
        title: item.displayName ?? item.name,
        ...(sizeText ? { subtitle: sizeText } : {}),
      });
      return;
    }
    if (!item.relPath) {
      showToast('该附件仅记录了引用路径，请先发送或从工作区打开', { title: '暂无法预览', tone: 'warn' });
      return;
    }
    const kind = classifyFileForViewer(item.relPath, item.mime).kind;
    if (kind !== 'external') {
      openInAppFileViewer({
        relPath: item.relPath,
        mime: item.mime,
        title: item.displayName ?? item.name,
      });
      return;
    }
    void openWorkspaceFile(item.relPath, item.mime).then((result) => {
      if (!result.ok) {
        showToast(result.message ?? '无法预览该文件', { title: '无法预览文件', tone: 'warn' });
      }
    });
  };

  return (
    <>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.row}
      >
        {items.map((item) => {
          const title = item.displayName ?? item.name;
          const imageUri = item.kind === 'image' ? attachmentImageUri(item.path) : undefined;

          if (imageUri) {
            return (
              <View key={item.id} style={styles.thumbWrap}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`放大预览图片 ${title}`}
                  onPress={() => handleOpen(item)}
                  style={({ pressed }) => [styles.thumbBtn, pressed && styles.pressed]}
                >
                  <Image source={{ uri: imageUri }} style={styles.thumbImage} resizeMode="cover" />
                </Pressable>
                {onRemove ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`移除图片 ${title}`}
                    hitSlop={6}
                    onPress={() => onRemove(item.id)}
                    style={({ pressed }) => [styles.thumbRemove, pressed && styles.pressed]}
                  >
                    <BrandIcon name="close" size={11} color="#FFFFFF" strokeWidth={2.4} />
                  </Pressable>
                ) : null}
              </View>
            );
          }

          const formatLabel = attachmentFormatLabel(title, item.mime, item.kind);
          const sizeLabel = formatByteSize(item.bytes);
          const metaParts = [formatLabel, sizeLabel].filter(Boolean);
          const badgeBg = attachmentBadgeColor(formatLabel, semantic.accent);

          return (
            <View key={item.id} style={styles.fileCard}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`预览文件 ${title}`}
                onPress={() => handleOpen(item)}
                style={({ pressed }) => [styles.fileMain, pressed && styles.pressed]}
              >
                <View style={[styles.fileBadge, { backgroundColor: badgeBg }]}>
                  <BrandIcon name={KIND_ICON[item.kind]} size={17} color="#FFFFFF" strokeWidth={2} />
                </View>
                <View style={styles.fileMeta}>
                  <Text numberOfLines={1} ellipsizeMode="middle" style={styles.fileName}>
                    {title}
                  </Text>
                  <Text numberOfLines={1} style={styles.fileSub}>
                    {metaParts.join(' · ')}
                  </Text>
                </View>
              </Pressable>
              {onRemove ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`移除附件 ${title}`}
                  hitSlop={6}
                  onPress={() => onRemove(item.id)}
                  style={({ pressed }) => [styles.fileRemove, pressed && styles.pressed]}
                >
                  <BrandIcon name="close" size={11} color={semantic.textPrimary} strokeWidth={2.3} />
                </Pressable>
              ) : null}
            </View>
          );
        })}
      </ScrollView>

      <ImageLightboxModal
        visible={Boolean(previewItem)}
        uri={previewItem?.uri}
        title={previewItem?.title}
        subtitle={previewItem?.subtitle}
        onClose={() => setPreviewItem(null)}
      />
    </>
  );
}

const createStyles = ({ semantic: s }: Theme) =>
  StyleSheet.create({
    row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 4 },
    thumbWrap: {
      position: 'relative',
      width: 58,
      height: 58,
      borderRadius: 12,
      overflow: 'hidden',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: s.border,
      backgroundColor: s.cardStrong,
    },
    thumbBtn: {
      width: '100%',
      height: '100%',
    },
    thumbImage: {
      width: '100%',
      height: '100%',
    },
    thumbRemove: {
      position: 'absolute',
      top: 4,
      right: 4,
      width: 18,
      height: 18,
      borderRadius: radius.pill,
      backgroundColor: 'rgba(15, 23, 42, 0.58)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    fileCard: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: s.card,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: s.border,
      borderRadius: 12,
      paddingLeft: 8,
      paddingRight: 6,
      paddingVertical: 7,
      minWidth: 164,
      maxWidth: 236,
      gap: 6,
    },
    fileMain: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 9,
    },
    fileBadge: {
      width: 34,
      height: 34,
      borderRadius: 9,
      alignItems: 'center',
      justifyContent: 'center',
    },
    fileMeta: {
      flex: 1,
      minWidth: 0,
    },
    fileName: {
      ...typography.caption,
      fontWeight: '600',
      color: s.textPrimary,
    },
    fileSub: {
      ...typography.micro,
      color: s.textTertiary,
      marginTop: 1,
    },
    fileRemove: {
      width: 18,
      height: 18,
      borderRadius: radius.pill,
      backgroundColor: s.cardStrong,
      alignItems: 'center',
      justifyContent: 'center',
      alignSelf: 'flex-start',
    },
    pressed: { opacity: 0.72 },
  });
