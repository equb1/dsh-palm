import React from 'react';
import {
  Animated,
  BackHandler,
  Keyboard,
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
import { usePopoverOverlay } from './PopoverOverlayContext';
import { computePopoverPlacement, type PopoverAnchorRect } from './popoverPlacement';

export type { PopoverAnchorRect } from './popoverPlacement';

export type MeasureableAnchorRef = React.RefObject<
  | (React.ElementRef<typeof View> & {
      measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void;
    })
  | null
>;

export interface AnchoredPopoverProps {
  visible: boolean;
  anchor: PopoverAnchorRect | null;
  /** 传按钮 ref 时会在键盘尺寸变化/弹窗展示帧实时重测位置，彻底避免键盘遮挡或窜位 */
  anchorRef?: MeasureableAnchorRef;
  title?: string;
  options: PickerOption[];
  activeId?: string | null;
  onSelect: (id: string) => void;
  onClose: () => void;
}

let portalSeq = 0;

/**
 * 就地锚定气泡选择菜单：紧贴胶囊按钮上方轻盈展开。
 * 在 PopoverOverlayProvider 内走同窗口根层渲染（避免原生 Modal 抢焦点导致软键盘收起/弹窗窜位），
 * 未包裹 provider 时自动降级为 Modal。
 */
export function AnchoredPopover({
  visible,
  anchor,
  anchorRef,
  title,
  options,
  activeId,
  onSelect,
  onClose,
}: AnchoredPopoverProps): React.ReactElement | null {
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const overlay = usePopoverOverlay();
  const portalKey = React.useMemo(() => `anchored-popover-${++portalSeq}`, []);

  const [render, setRender] = React.useState(visible);
  const [liveAnchor, setLiveAnchor] = React.useState<PopoverAnchorRect | null>(anchor);
  const renderRef = React.useRef(render);
  renderRef.current = render;
  const progress = React.useRef(new Animated.Value(visible ? 1 : 0)).current;
  const animRef = React.useRef<Animated.CompositeAnimation | null>(null);

  React.useEffect(() => {
    setLiveAnchor(anchor);
  }, [anchor]);

  const remeasureAnchor = React.useCallback(() => {
    const node = anchorRef?.current;
    if (!node?.measureInWindow) return;
    node.measureInWindow((x, y, width, height) => {
      if (Number.isFinite(x) && Number.isFinite(y) && height > 0) {
        setLiveAnchor({ x, y, width, height });
      }
    });
  }, [anchorRef]);

  React.useEffect(() => {
    if (!visible) return;
    remeasureAnchor();
    const frame = requestAnimationFrame(remeasureAnchor);
    const showSub = Keyboard.addListener('keyboardDidShow', remeasureAnchor);
    const hideSub = Keyboard.addListener('keyboardDidHide', remeasureAnchor);
    return () => {
      cancelAnimationFrame(frame);
      showSub.remove();
      hideSub.remove();
    };
  }, [visible, windowHeight, windowWidth, remeasureAnchor]);

  React.useEffect(() => {
    if (visible) {
      setRender(true);
      progress.setValue(0);
      const frame = requestAnimationFrame(() => {
        animRef.current?.stop();
        animRef.current = Animated.spring(progress, {
          toValue: 1,
          ...motion.spring.snappy,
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
      duration: motion.duration.exit,
      easing: motion.easing.exit,
      useNativeDriver: true,
    });
    animRef.current.start(({ finished }) => {
      if (finished) setRender(false);
    });
    return () => animRef.current?.stop();
  }, [visible, progress]);

  React.useEffect(() => {
    if (!visible || !overlay.hasProvider) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [visible, overlay.hasProvider, onClose]);

  const hostW = overlay.hasProvider && overlay.hostMetrics.width > 0 ? overlay.hostMetrics.width : windowWidth;
  const hostH = overlay.hasProvider && overlay.hostMetrics.height > 0 ? overlay.hostMetrics.height : windowHeight;
  const hostLeft = overlay.hasProvider ? overlay.hostMetrics.left : 0;
  const hostTop = overlay.hasProvider ? overlay.hostMetrics.top : 0;

  const { cardWidth, left, bottom, maxCardHeight } = computePopoverPlacement({
    anchor: liveAnchor ?? anchor,
    hostWidth: hostW,
    hostHeight: hostH,
    hostLeft,
    hostTop,
  });

  const content = render ? (
    <View style={overlay.hasProvider ? styles.portalFill : styles.fill} pointerEvents="box-none">
      <Animated.View
        pointerEvents="none"
        style={[styles.backdrop, { opacity: progress }]}
      />
      <Pressable
        style={StyleSheet.absoluteFill}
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
  ) : null;

  React.useEffect(() => {
    if (!overlay.hasProvider) return;
    overlay.setPortal(portalKey, content);
    return () => {
      overlay.setPortal(portalKey, null);
    };
  }, [overlay, portalKey, content]);

  if (overlay.hasProvider) return null;
  if (!content) return null;

  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose}>
      {content}
    </Modal>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
    fill: { flex: 1 },
    portalFill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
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
