import React from 'react';
import {
  NativeModules,
  Platform,
  requireNativeComponent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

export interface SeasideShaderViewProps {
  paused?: boolean;
  style?: StyleProp<ViewStyle>;
}

const VIEW_NAME = 'DshSeasideShaderView';

/**
 * React Native 0.88 Bridgeless/Fabric 下 UIManager.getViewManagerConfig 对通过
 * Fabric Interop 挂载的 SimpleViewManager 会返回 null，不能用它门控；
 * 只要运行在 Android 13+（API 33+）且宿主模块 DshPalmHost 已挂载，即可直接挂载原生 AGSL 视图。
 */
function supportsAndroidAgsl(): boolean {
  if (Platform.OS !== 'android') return false;
  const api = typeof Platform.Version === 'number' ? Platform.Version : Number(Platform.Version);
  if (!Number.isFinite(api) || api < 33) return false;
  return Boolean(NativeModules.DshPalmHost);
}

export const seasideShaderAvailable = supportsAndroidAgsl();

const NativeSeasideShaderView = seasideShaderAvailable
  ? requireNativeComponent<SeasideShaderViewProps>(VIEW_NAME)
  : null;

export function SeasideShaderView(props: SeasideShaderViewProps): React.ReactElement | null {
  if (!NativeSeasideShaderView) return null;
  return React.createElement(NativeSeasideShaderView, props);
}
