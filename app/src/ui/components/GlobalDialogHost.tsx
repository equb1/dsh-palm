import React from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';

import {
  dismissAppDialog,
  dismissToast,
  getUiFeedbackSnapshot,
  subscribeUiFeedback,
  type AppDialogAction,
  type ToastTone,
  type UiFeedbackSnapshot,
} from '../../lib/uiDialog';
import { hapticConfirm, hapticTap, hapticWarn } from '../../lib/haptics';
import { BottomSheet } from './BottomSheet';
import { motion, radius, space, topInset, useTheme, useThemedStyles, type Theme } from '../theme';

function toneColor(tone: ToastTone, palette: Theme['palette']): string {
  switch (tone) {
    case 'success':
      return palette.ok;
    case 'warn':
      return palette.gold;
    case 'danger':
      return palette.danger;
    default:
      return palette.blue;
  }
}

export function GlobalDialogHost(): React.ReactElement {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [snap, setSnap] = React.useState<UiFeedbackSnapshot>(() => getUiFeedbackSnapshot());

  const toastAnim = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    const unsub = subscribeUiFeedback((next) => setSnap(next));
    return unsub;
  }, []);

  React.useEffect(() => {
    if (!snap.toast) {
      toastAnim.setValue(0);
      return;
    }
    toastAnim.setValue(0);
    Animated.spring(toastAnim, {
      toValue: 1,
      ...motion.spring.sheet,
      useNativeDriver: true,
    }).start();
  }, [snap.toast?.id, toastAnim]);

  const handleActionPress = React.useCallback((action: AppDialogAction) => {
    if (action.style === 'destructive') hapticWarn();
    else if (action.style === 'primary') hapticConfirm();
    else hapticTap();
    dismissAppDialog();
    if (action.onPress) {
      void Promise.resolve(action.onPress()).catch(() => {});
    }
  }, []);

  const handleBackdropClose = React.useCallback(() => {
    const dlg = snap.dialog;
    if (!dlg || !dlg.cancelable) return;
    const cancelAct = dlg.actions.find((a) => a.style === 'cancel');
    dismissAppDialog();
    if (cancelAct?.onPress) {
      void Promise.resolve(cancelAct.onPress()).catch(() => {});
    }
  }, [snap.dialog]);

  const dialog = snap.dialog;
  const nonCancelActions = React.useMemo(
    () => (dialog ? dialog.actions.filter((a) => a.style !== 'cancel') : []),
    [dialog],
  );
  const cancelActions = React.useMemo(
    () => (dialog ? dialog.actions.filter((a) => a.style === 'cancel') : []),
    [dialog],
  );

  const toast = snap.toast;
  const toastTranslateY = toastAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [-24, 0],
  });

  return (
    <>
      {toast ? (
        <View pointerEvents="box-none" style={styles.toastOverlay}>
          <Animated.View
            style={[
              styles.toastPill,
              {
                opacity: toastAnim,
                transform: [{ translateY: toastTranslateY }],
              },
            ]}
          >
            <Pressable
              accessibilityRole="alert"
              onPress={dismissToast}
              style={styles.toastInner}
            >
              <View
                style={[styles.toastDot, { backgroundColor: toneColor(toast.tone, palette) }]}
              />
              <View style={{ flexShrink: 1 }}>
                {toast.title ? (
                  <Text style={styles.toastTitle} numberOfLines={1}>
                    {toast.title}
                  </Text>
                ) : null}
                <Text style={styles.toastMsg} numberOfLines={3}>
                  {toast.message}
                </Text>
              </View>
            </Pressable>
          </Animated.View>
        </View>
      ) : null}

      <BottomSheet
        visible={Boolean(dialog)}
        onClose={handleBackdropClose}
        sheetStyle={styles.sheet}
      >
        {dialog ? (
          <View style={styles.dialogBody}>
            <View style={styles.headerBlock}>
              <Text style={styles.title}>{dialog.title}</Text>
              {dialog.message ? <Text style={styles.message}>{dialog.message}</Text> : null}
            </View>

            <View style={styles.actionGroup}>
              {nonCancelActions.map((act, idx) => {
                const isPrimary = act.style === 'primary';
                const isDestructive = act.style === 'destructive';
                return (
                  <Pressable
                    key={`${dialog.id}-act-${idx}`}
                    accessibilityRole="button"
                    onPress={() => handleActionPress(act)}
                    style={({ pressed }) => [
                      styles.actionRow,
                      idx > 0 && styles.actionRowBorder,
                      isPrimary && styles.actionRowPrimary,
                      isDestructive && styles.actionRowDestructive,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text
                      style={[
                        styles.actionText,
                        isPrimary && styles.actionTextPrimary,
                        isDestructive && styles.actionTextDestructive,
                      ]}
                    >
                      {act.text}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {cancelActions.map((act, idx) => (
              <Pressable
                key={`${dialog.id}-cancel-${idx}`}
                accessibilityRole="button"
                onPress={() => handleActionPress(act)}
                style={({ pressed }) => [styles.cancelRow, pressed && styles.pressed]}
              >
                <Text style={styles.cancelText}>{act.text}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </BottomSheet>
    </>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    toastOverlay: {
      position: 'absolute',
      top: topInset + 10,
      left: space.md,
      right: space.md,
      alignItems: 'center',
      zIndex: 9999,
      elevation: 30,
    },
    toastPill: {
      maxWidth: '94%',
      borderRadius: radius.lg,
      backgroundColor: c.bgElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.borderStrong,
      shadowColor: c.shadow,
      shadowOpacity: 0.16,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 8,
    },
    toastInner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    toastDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      flexShrink: 0,
    },
    toastTitle: {
      color: c.text,
      fontSize: 13,
      fontWeight: '700',
      marginBottom: 1,
    },
    toastMsg: {
      color: c.text,
      fontSize: 13,
      lineHeight: 18,
    },
    sheet: {
      backgroundColor: c.bg,
      borderTopLeftRadius: radius.xl,
      borderTopRightRadius: radius.xl,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      paddingHorizontal: space.md,
      paddingTop: space.md,
      paddingBottom: space.xl,
    },
    dialogBody: {
      gap: space.sm,
    },
    headerBlock: {
      paddingHorizontal: 6,
      paddingBottom: 6,
      gap: 6,
    },
    title: {
      color: c.text,
      fontSize: 16.5,
      fontWeight: '700',
      lineHeight: 22,
    },
    message: {
      color: c.textDim,
      fontSize: 13.5,
      lineHeight: 20,
    },
    actionGroup: {
      backgroundColor: c.bgElevated,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      overflow: 'hidden',
    },
    actionRow: {
      paddingHorizontal: space.md,
      paddingVertical: 14,
      alignItems: 'center',
      justifyContent: 'center',
    },
    actionRowBorder: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
    },
    actionRowPrimary: {
      backgroundColor: c.blueSoft,
    },
    actionRowDestructive: {
      backgroundColor: c.dangerSoft,
    },
    actionText: {
      color: c.text,
      fontSize: 15,
      fontWeight: '600',
    },
    actionTextPrimary: {
      color: c.blue,
      fontWeight: '700',
    },
    actionTextDestructive: {
      color: c.danger,
      fontWeight: '700',
    },
    cancelRow: {
      backgroundColor: c.glassStrong,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      paddingHorizontal: space.md,
      paddingVertical: 13,
      alignItems: 'center',
      justifyContent: 'center',
    },
    cancelText: {
      color: c.textDim,
      fontSize: 15,
      fontWeight: '600',
    },
    pressed: {
      opacity: 0.72,
    },
  });
