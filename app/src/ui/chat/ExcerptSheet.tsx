import React from 'react';
import {
  Clipboard,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { BrandIcon } from '../components/BrandIcon';
import { radius, space, useTheme, useThemedStyles, type Theme } from '../theme';

/**
 * 节选复制弹窗：在聊天 FlatList 之外提供独立的原生文本选区容器，
 * 避免列表内 <Text selectable> 引发的 Android 布局闪烁与滚动冲突。
 */
export function ExcerptSheet({
  visible,
  text,
  title = '节选复制',
  onClose,
}: {
  visible: boolean;
  text: string;
  title?: string;
  onClose: () => void;
}): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [copiedAll, setCopiedAll] = React.useState(false);

  React.useEffect(() => {
    if (!visible) setCopiedAll(false);
  }, [visible]);

  const copyAll = (): void => {
    Clipboard.setString(text);
    setCopiedAll(true);
    setTimeout(() => setCopiedAll(false), 1500);
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.title}>{title}</Text>
              <Text style={styles.sub}>长按文本可拖动滑块自由选择需要的片段</Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="复制全部"
              onPress={copyAll}
              style={({ pressed }) => [styles.copyAllBtn, pressed && { opacity: 0.7 }]}
            >
              <BrandIcon
                name={copiedAll ? 'check' : 'copy'}
                size={13}
                color={copiedAll ? palette.ok : palette.blue}
              />
              <Text style={[styles.copyAllText, copiedAll && { color: palette.ok }]}>
                {copiedAll ? '已复制' : '复制全部'}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭节选复制"
              onPress={onClose}
              style={({ pressed }) => [styles.closeBtn, pressed && { opacity: 0.7 }]}
            >
              <BrandIcon name="close" size={16} color={palette.textDim} />
            </Pressable>
          </View>

          <View style={styles.body}>
            {Platform.OS === 'web' ? (
              <Text style={styles.textInput} selectable>
                {text}
              </Text>
            ) : (
              <TextInput
                style={styles.textInput}
                value={text}
                multiline
                editable={false}
                scrollEnabled
                textAlignVertical="top"
                contextMenuHidden={false}
              />
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: c.backdrop,
      justifyContent: 'flex-end',
    },
    sheet: {
      height: '76%',
      backgroundColor: c.bg,
      borderTopLeftRadius: radius.xl,
      borderTopRightRadius: radius.xl,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      paddingTop: space.md,
      paddingHorizontal: space.lg,
      paddingBottom: space.xl,
      gap: space.md,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.sm,
      paddingBottom: space.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    headerText: {
      flex: 1,
      gap: 2,
    },
    title: {
      color: c.text,
      fontSize: 15,
      fontWeight: '700',
    },
    sub: {
      color: c.textFaint,
      fontSize: 11.5,
    },
    copyAllBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: radius.pill,
      backgroundColor: c.blueSoft,
    },
    copyAllText: {
      color: c.blue,
      fontSize: 12,
      fontWeight: '600',
    },
    closeBtn: {
      width: 32,
      height: 32,
      borderRadius: 16,
      backgroundColor: c.glassStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    body: {
      flex: 1,
      backgroundColor: c.bgElevated,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: space.md,
    },
    textInput: {
      flex: 1,
      color: c.text,
      fontSize: 14,
      lineHeight: 22,
      padding: 0,
    },
  });

