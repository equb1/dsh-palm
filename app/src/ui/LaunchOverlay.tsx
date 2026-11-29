import React from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';

import type { AppState } from '../state/store';
import { setHostSafeModeNext } from '../lib/host';
import { store, useStore } from './useStore';
import { font, radius, space, topInset, useTheme, useThemedStyles, type Theme } from './theme';

interface Props {
  state?: AppState;
  /** 是否正处于本机完整引擎启动中（常驻挂载、受控淡入淡出，避免切换引擎时 0ms 硬切闪屏） */
  active?: boolean;
}

/** 热切引擎通常在 100–650ms 内连上；超过该宽限期才淡入全屏启动遮罩，杜绝热切瞬间闪屏 */
const OVERLAY_GRACE_MS = 750;

/**
 * 开屏启动层（对齐 dsh-Go 的 LaunchLayer）：
 * - 常驻于 AppShell 顶层，由 `active` 受控淡入淡出，不再通过条件卸载制造 0ms 闪屏；
 * - 热切换在 300ms 内完成时直接由顶栏引擎角标平滑过渡，绝不弹全屏遮罩；
 * - 真冷启动 / 首次解压时 200ms 柔滑淡入，连上后完整播完 220ms 淡出再隐藏；
 * - 用户也可随时点击底部「先看历史对话」跳过等待。
 */
export function LaunchOverlay({ state: propState, active: propActive }: Props): React.ReactElement | null {
  const storeState = useStore();
  const state = propState ?? storeState;
  const active = propActive ?? state.engine.mode === 'starting-proot';
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [mounted, setMounted] = React.useState(false);
  const [fadingOut, setFadingOut] = React.useState(false);
  const [userDismissed, setUserDismissed] = React.useState(false);
  const [elapsedSec, setElapsedSec] = React.useState(0);
  const [smoothPct, setSmoothPct] = React.useState(12);
  const fadeAnim = React.useRef(new Animated.Value(0)).current;
  const pulseAnim = React.useRef(new Animated.Value(0)).current;
  const progressAnim = React.useRef(new Animated.Value(12)).current;
  const startTsRef = React.useRef(Date.now());
  const fadingOutRef = React.useRef(false);
  const fadeAnimRef = React.useRef<Animated.CompositeAnimation | null>(null);

  React.useEffect(() => {
    const target = Math.max(4, Math.min(100, smoothPct));
    Animated.timing(progressAnim, {
      toValue: target,
      duration: 280,
      easing: Easing.bezier(0.22, 1, 0.36, 1),
      useNativeDriver: false,
    }).start();
  }, [progressAnim, smoothPct]);

  const host = state.host ?? state.engine.host;
  const isConnected = state.engine.mode === 'full';
  const isFailed = Boolean(state.engine.error) && host?.engine === 'failed' && host?.bridge === 'failed';
  const isUnpacking = Boolean(host?.phase && host.phase.includes('解压'));

  const dismissWithFade = React.useCallback(
    (fast = false, byUser = false) => {
      if (byUser) setUserDismissed(true);
      if (!mounted || fadingOutRef.current) return;
      fadingOutRef.current = true;
      setFadingOut(true);
      fadeAnimRef.current?.stop();
      const anim = Animated.timing(fadeAnim, {
        toValue: 0,
        duration: fast ? 260 : 320,
        easing: Easing.bezier(0.22, 1, 0.36, 1),
        useNativeDriver: true,
      });
      fadeAnimRef.current = anim;
      anim.start(({ finished }) => {
        fadeAnimRef.current = null;
        if (!finished) return;
        fadingOutRef.current = false;
        setFadingOut(false);
        setMounted(false);
      });
    },
    [fadeAnim, mounted],
  );

  // 受控显隐：热切（<300ms）不弹遮罩；真冷启动/解压时柔和淡入；结束后播完淡出再卸载
  React.useEffect(() => {
    if (!active) {
      setUserDismissed(false);
      if (mounted) {
        if (isConnected) setSmoothPct(100);
        const elapsed = Date.now() - startTsRef.current;
        dismissWithFade(elapsed < 600);
      }
      return;
    }
    if (userDismissed) return;
    if (mounted) {
      if (fadingOutRef.current) {
        fadingOutRef.current = false;
        setFadingOut(false);
        fadeAnimRef.current?.stop();
        const anim = Animated.timing(fadeAnim, {
          toValue: 1,
          duration: 180,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        });
        fadeAnimRef.current = anim;
        anim.start();
      }
      return;
    }

    const delay = isUnpacking ? 0 : OVERLAY_GRACE_MS;
    const timer = setTimeout(() => {
      startTsRef.current = Date.now();
      fadingOutRef.current = false;
      setFadingOut(false);
      setElapsedSec(0);
      setSmoothPct(isUnpacking ? Math.max(5, host?.progress ?? 12) : 14);
      fadeAnim.setValue(0);
      setMounted(true);
      fadeAnimRef.current?.stop();
      const anim = Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 280,
        easing: Easing.bezier(0.22, 1, 0.36, 1),
        useNativeDriver: true,
      });
      fadeAnimRef.current = anim;
      anim.start();
    }, delay);
    return () => clearTimeout(timer);
  }, [active, dismissWithFade, fadeAnim, host?.progress, isConnected, isUnpacking, mounted, userDismissed]);

  // 徽标呼吸动效（仅遮罩真正挂载时运行，平时零动画消耗）
  React.useEffect(() => {
    if (!mounted) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 1400,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 0,
          duration: 1400,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [mounted, pulseAnim]);

  // 计时器与平滑虚拟进度（避免引擎加载的 8 秒内进度条卡在 96% 不动）
  React.useEffect(() => {
    if (!mounted) return;
    const timer = setInterval(() => {
      const elapsed = (Date.now() - startTsRef.current) / 1000;
      setElapsedSec(Math.floor(elapsed));

      if (isConnected) {
        setSmoothPct(100);
        return;
      }
      if (isUnpacking && typeof host?.progress === 'number' && host.progress >= 0) {
        setSmoothPct(Math.max(5, Math.min(95, host.progress)));
        return;
      }
      if (state.engine.progress > 0 && state.engine.progress < 100) {
        setSmoothPct(Math.max(5, Math.min(95, state.engine.progress)));
        return;
      }
      if (host?.bridge === 'ready') {
        setSmoothPct(96);
        return;
      }
      if (host?.engine === 'ready') {
        setSmoothPct(92);
        return;
      }
      // 引擎冷启动阶段：按指数趋近曲线从 15% 平滑推进到 88%
      const curve = 15 + Math.round(73 * (1 - Math.exp(-elapsed / 4.5)));
      setSmoothPct((prev) => Math.max(prev, Math.min(88, curve)));
    }, 200);
    return () => clearInterval(timer);
  }, [mounted, isConnected, isUnpacking, host?.progress, host?.engine, host?.bridge, state.engine.progress]);

  if (!mounted) return null;

  // 状态主文案与副文案
  let stageTitle = '正在唤醒本机引擎…';
  let stageSub = '正在拉起沙箱环境与 DeepSeek Harness 服务';
  if (isConnected) {
    stageTitle = '引擎已就绪';
    stageSub = '正在进入工作台…';
  } else if (isFailed) {
    stageTitle = '本机引擎启动遇到问题';
    stageSub = host?.error || '请尝试重新启动或使用安全模式';
  } else if (isUnpacking) {
    const pct = typeof host?.progress === 'number' && host.progress >= 0 ? `${host.progress}%` : '';
    stageTitle = `${host?.phase || '正在解压运行环境'} ${pct}`.trim();
    stageSub = '首次启动需要解压内置 Linux 与 Node 运行时，后续启动无需重复解压';
  } else if (host?.bridge === 'ready') {
    stageTitle = '正在同步会话…';
    stageSub = '桥接服务已就绪，正在建立本机安全连接';
  } else if (host?.engine === 'ready') {
    stageTitle = '正在启动本机桥接…';
    stageSub = '引擎核心已就绪，正在绑定本地通信端口';
  } else if (host?.phase && host.phase.length > 0 && host.phase !== '准备运行时') {
    stageTitle = `${host.phase}…`;
  }

  const badgeScale = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.05],
  });
  const haloOpacity = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.18, 0.42],
  });

  return (
    <Animated.View
      pointerEvents={fadingOut ? 'none' : 'auto'}
      style={[styles.overlay, { opacity: fadeAnim }]}
    >
      <View style={styles.topSpacer} />

      {/* 居中品牌标识 */}
      <View style={styles.centerBox}>
        <View style={styles.emblemWrap}>
          <Animated.View
            style={[
              styles.emblemHalo,
              { opacity: haloOpacity, transform: [{ scale: badgeScale }] },
            ]}
          />
          <Animated.View style={[styles.emblem, { transform: [{ scale: badgeScale }] }]}>
            <Text style={styles.emblemGlyph}>锦</Text>
          </Animated.View>
        </View>
        <Text style={styles.title}>Crabstack</Text>
        <Text style={styles.subtitle}>DeepSeek Harness · 掌上智能体工作台</Text>
      </View>

      {/* 底部加载进度与操作区 */}
      <View style={styles.bottomCard}>
        <View style={styles.statusHeader}>
          <View style={styles.statusTitleRow}>
            <View
              style={[
                styles.statusDot,
                {
                  backgroundColor: isFailed
                    ? palette.danger
                    : isConnected
                      ? palette.ok
                      : palette.gold,
                },
              ]}
            />
            <Text style={styles.stageTitle} numberOfLines={1}>
              {stageTitle}
            </Text>
          </View>
          {!isFailed ? (
            <Text style={styles.pctText}>
              {smoothPct}%{elapsedSec >= 1 ? ` · ${elapsedSec}s` : ''}
            </Text>
          ) : null}
        </View>

        {!isFailed ? (
          <View style={styles.progressTrack}>
            <Animated.View
              style={[
                styles.progressFill,
                {
                  width: progressAnim.interpolate({
                    inputRange: [0, 100],
                    outputRange: ['0%', '100%'],
                  }),
                  backgroundColor: isConnected ? palette.ok : palette.gold,
                },
              ]}
            />
          </View>
        ) : null}

        <Text style={[styles.stageSub, isFailed && { color: palette.danger }]} numberOfLines={2}>
          {stageSub}
        </Text>

        {isFailed ? (
          <View style={styles.errorActions}>
            <Pressable
              style={[styles.actionBtn, styles.actionBtnPrimary]}
              onPress={() => {
                startTsRef.current = Date.now();
                setSmoothPct(15);
                // 先取消这一轮，再重新切完整引擎；失败会自动回轻引擎
                void store.reclaimProot('manual').then(() => store.switchEngine('full'));
              }}
            >
              <Text style={styles.actionBtnPrimaryText}>重新启动</Text>
            </Pressable>
            <Pressable
              style={styles.actionBtn}
              onPress={() => {
                startTsRef.current = Date.now();
                setSmoothPct(15);
                void setHostSafeModeNext(true)
                  .then(() => store.reclaimProot('manual'))
                  .then(() => store.switchEngine('full'));
              }}
            >
              <Text style={styles.actionBtnText}>安全模式重启</Text>
            </Pressable>
            <Pressable
              style={styles.actionBtn}
              onPress={() => {
                store.openConnectModal();
                dismissWithFade(true);
              }}
            >
              <Text style={styles.actionBtnText}>诊断与日志</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.footerLinks}>
            <Pressable
              style={styles.skipBtn}
              onPress={() => dismissWithFade(true, true)}
              accessibilityRole="button"
              accessibilityLabel="先看历史对话"
            >
              <Text style={styles.skipBtnText}>先看历史对话 ›</Text>
            </Pressable>
            <View style={styles.footerDivider} />
            <Pressable
              style={styles.skipBtn}
              onPress={() => {
                store.openConnectModal();
                dismissWithFade(true);
              }}
              accessibilityRole="button"
              accessibilityLabel="连接远程或查看日志"
            >
              <Text style={styles.skipBtnText}>连接状态 / 远程宿主 ›</Text>
            </Pressable>
          </View>
        )}
      </View>
    </Animated.View>
  );
}

const createStyles = ({ palette: c }: Theme) =>
  StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: c.bg,
    justifyContent: 'space-between',
    paddingTop: topInset + space.xl,
    paddingBottom: space.xxl,
    paddingHorizontal: space.xl,
    zIndex: 999,
  },
  topSpacer: {
    height: 32,
  },
  centerBox: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  emblemWrap: {
    width: 108,
    height: 108,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.lg,
  },
  emblemHalo: {
    position: 'absolute',
    width: 104,
    height: 104,
    borderRadius: 32,
    backgroundColor: c.goldSoft,
  },
  emblem: {
    width: 76,
    height: 76,
    borderRadius: 24,
    backgroundColor: c.bgElevated,
    borderWidth: 1.5,
    borderColor: c.emblemBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emblemGlyph: {
    color: c.gold,
    fontSize: 34,
    fontWeight: '700',
  },
  title: {
    color: c.text,
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: 1,
  },
  subtitle: {
    color: c.textDim,
    fontSize: 13,
    marginTop: 6,
  },
  bottomCard: {
    backgroundColor: c.bgElevated,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: c.border,
    padding: space.lg,
    gap: 10,
  },
  statusHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
  },
  statusTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  stageTitle: {
    color: c.text,
    fontSize: 14,
    fontWeight: '600',
    flex: 1,
  },
  pctText: {
    color: c.textDim,
    fontSize: 12,
    fontFamily: font.mono,
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: c.glassStrong,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 3,
  },
  stageSub: {
    color: c.textFaint,
    fontSize: 12,
    lineHeight: 17,
  },
  errorActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 4,
  },
  actionBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: c.glassStrong,
    borderWidth: 1,
    borderColor: c.borderStrong,
  },
  actionBtnPrimary: {
    backgroundColor: c.goldSoft,
    borderColor: c.gold,
  },
  actionBtnPrimaryText: {
    color: c.gold,
    fontSize: 12,
    fontWeight: '600',
  },
  actionBtnText: {
    color: c.text,
    fontSize: 12,
    fontWeight: '500',
  },
  footerLinks: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
    gap: 12,
  },
  skipBtn: {
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  skipBtnText: {
    color: c.textDim,
    fontSize: 12,
  },
  footerDivider: {
    width: 1,
    height: 10,
    backgroundColor: c.borderStrong,
  },
});
