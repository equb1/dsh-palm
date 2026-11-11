import React from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';

import { store, useStore } from './useStore';
import { IconButton } from './parts';
import { BrandIcon, type BrandIconName } from './components/BrandIcon';
import { requestPinWidget } from '../lib/host';
import { radius, space, topInset, useTheme, useThemedStyles, type Palette, type Theme } from './theme';

type Tone = 'blue' | 'green' | 'violet' | 'amber' | 'slate';

function tones(c: Palette): Record<Tone, { bg: string; fg: string }> {
  return {
    blue: { bg: c.blueSoft, fg: c.blue },
    green: { bg: c.okSoft, fg: c.ok },
    violet: { bg: c.violetSoft, fg: c.violet },
    amber: { bg: c.warnSoft, fg: c.warn },
    slate: { bg: c.glassStrong, fg: c.textDim },
  };
}

interface FeatureItem {
  id: string;
  title: string;
  hint: string;
  icon: BrandIconName;
  tone: Tone;
  onPress: () => void;
}

export function FeaturesScreen(): React.ReactElement {
  const state = useStore();
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { width } = useWindowDimensions();
  const [notice, setNotice] = React.useState<string | null>(null);
  const cardWidth = (width - space.md * 2 - space.sm) / 2;

  const flash = (message: string): void => {
    setNotice(message);
    setTimeout(() => setNotice((current) => (current === message ? null : current)), 2600);
  };

  const groups: Array<{ title: string; items: FeatureItem[] }> = [
    {
      title: '工作区与项目工具',
      items: [
        {
          id: 'files',
          title: '文件管理',
          hint: '浏览与编辑 /workspace 文件',
          icon: 'folderOpen',
          tone: 'violet',
          onPress: () => store.openFiles(),
        },
        {
          id: 'workspace',
          title: '工作区总览',
          hint: '项目文件数与上下文状态',
          icon: 'grid',
          tone: 'blue',
          onPress: () => store.openWorkspace(),
        },
        {
          id: 'terminal',
          title: '终端控制台',
          hint: '命令执行历史与输出回看',
          icon: 'terminal',
          tone: 'green',
          onPress: () => store.openTerminal(),
        },
        {
          id: 'search',
          title: '会话全局搜索',
          hint: '全库消息全文检索与定位',
          icon: 'search',
          tone: 'slate',
          onPress: () => store.openSearch(),
        },
      ],
    },
    {
      title: '连接、协同与数据安全',
      items: [
        {
          id: 'connect',
          title: '连接电脑宿主',
          hint: '局域网发现 · 扫码 · SSH 直连',
          icon: 'laptop',
          tone: 'blue',
          onPress: () => store.openConnectModal(),
        },
        {
          id: 'vault',
          title: '备份与互通',
          hint: 'SAF 目录防卸载备份 · ZIP 导出',
          icon: 'box',
          tone: 'green',
          onPress: () => store.openVault(),
        },
        {
          id: 'plugins',
          title: '插件市场',
          hint: '305 个生态扩展包与能力',
          icon: 'puzzle',
          tone: 'amber',
          onPress: () => store.openPlugins(),
        },
        {
          id: 'widget',
          title: '桌面小组件',
          hint: '一键添加到手机桌面随时查看',
          icon: 'sparkles',
          tone: 'violet',
          onPress: () => {
            void requestPinWidget().then((ok) => {
              flash(ok ? '已请求添加桌面小组件，请在系统弹窗确认' : '请在手机桌面长按空白处添加「锦囊」小组件');
            });
          },
        },
        {
          id: 'official-web',
          title: 'DeepSeek 官方平台',
          hint: '直接访问网页版控制台与用量',
          icon: 'globe',
          tone: 'slate',
          onPress: () => {
            store.openInAppBrowser('https://chat.deepseek.com');
          },
        },
      ],
    },
  ];

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <IconButton icon="back" label="返回" onPress={() => store.closeFeatures()} />
        <Text style={styles.title}>全部功能</Text>
        <View style={{ width: 36 }} />
      </View>

      <ScrollView contentContainerStyle={styles.scroll}>
        {notice ? (
          <View style={styles.noticeBox}>
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        ) : null}
        {groups.map((group) => (
          <View key={group.title} style={styles.group}>
            <Text style={styles.groupTitle}>{group.title}</Text>
            <View style={styles.grid}>
              {group.items.map((item) => {
                const tone = tones(palette)[item.tone];
                return (
                  <Pressable
                    key={item.id}
                    accessibilityRole="button"
                    accessibilityLabel={item.title}
                    onPress={item.onPress}
                    style={({ pressed }) => [
                      styles.card,
                      { width: cardWidth },
                      pressed && styles.cardPressed,
                    ]}
                  >
                    <View style={[styles.iconWrap, { backgroundColor: tone.bg }]}>
                      <BrandIcon name={item.icon} size={20} color={tone.fg} />
                    </View>
                    <View style={styles.cardContent}>
                      <Text style={styles.cardTitle} numberOfLines={1}>
                        {item.title}
                      </Text>
                      <Text style={styles.cardHint} numberOfLines={2}>
                        {item.hint}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const createStyles = (t: Theme) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: t.palette.bg,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: space.md,
      paddingTop: topInset + space.sm,
      paddingBottom: space.sm,
      borderBottomWidth: 1,
      borderBottomColor: t.palette.border,
    },
    title: {
      fontSize: 17,
      fontWeight: '600',
      color: t.palette.text,
    },
    scroll: {
      padding: space.md,
      gap: space.lg,
    },
    noticeBox: {
      backgroundColor: t.palette.glassStrong,
      borderRadius: radius.md,
      padding: space.sm,
      borderWidth: 1,
      borderColor: t.palette.border,
    },
    noticeText: {
      fontSize: 13,
      color: t.palette.text,
      textAlign: 'center',
    },
    group: {
      gap: space.sm,
    },
    groupTitle: {
      fontSize: 13,
      fontWeight: '600',
      color: t.palette.textDim,
      textTransform: 'uppercase',
      letterSpacing: 0.5,
      paddingHorizontal: 2,
    },
    grid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: space.sm,
    },
    card: {
      backgroundColor: t.palette.bgElevated,
      borderRadius: radius.lg,
      padding: space.md,
      borderWidth: 1,
      borderColor: t.palette.border,
      flexDirection: 'column',
      gap: space.sm,
    },
    cardPressed: {
      opacity: 0.75,
      transform: [{ scale: 0.98 }],
    },
    iconWrap: {
      width: 40,
      height: 40,
      borderRadius: radius.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    cardContent: {
      gap: 2,
    },
    cardTitle: {
      fontSize: 15,
      fontWeight: '600',
      color: t.palette.text,
    },
    cardHint: {
      fontSize: 12,
      lineHeight: 16,
      color: t.palette.textDim,
    },
  });
