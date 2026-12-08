import React from 'react';
import { Image, View } from 'react-native';

import { BrandIcon, type BrandIconName } from './BrandIcon';

/**
 * 通用技能图标组件：
 * - 优先加载 SkillHub 等市场的真实远程图标（iconUrl）；
 * - 若未提供或加载失败，平滑回退到分类语义矢量图标，保证在「+ → 技能」「我的技能」「技能市场」视觉一致。
 */
export function SkillAvatar({
  uri,
  fallbackIcon,
  bg,
  fg,
  size = 40,
  borderRadius = 11,
  iconSize,
}: {
  uri?: string;
  fallbackIcon: BrandIconName;
  bg: string;
  fg: string;
  size?: number;
  borderRadius?: number;
  iconSize?: number;
}): React.ReactElement {
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    setFailed(false);
  }, [uri]);

  const cleanUri = typeof uri === 'string' && /^https?:\/\//i.test(uri.trim()) ? uri.trim() : '';

  if (cleanUri && !failed) {
    return (
      <Image
        source={{ uri: cleanUri }}
        onError={() => setFailed(true)}
        style={{
          width: size,
          height: size,
          borderRadius,
          backgroundColor: bg,
          flexShrink: 0,
        }}
        resizeMode="cover"
      />
    );
  }

  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius,
        backgroundColor: bg,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <BrandIcon
        name={fallbackIcon}
        size={iconSize ?? Math.round(size * 0.48)}
        color={fg}
        strokeWidth={1.9}
      />
    </View>
  );
}
