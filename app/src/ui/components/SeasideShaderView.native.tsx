import React from 'react';
import { Platform, requireNativeComponent, UIManager, type StyleProp, type ViewStyle } from 'react-native';

export interface SeasideShaderViewProps {
  paused?: boolean;
  style?: StyleProp<ViewStyle>;
}

const VIEW_NAME = 'DshSeasideShaderView';

function supportsAndroidAgsl(): boolean {
  if (Platform.OS !== 'android') return false;
  const api = typeof Platform.Version === 'number' ? Platform.Version : Number(Platform.Version);
  if (!Number.isFinite(api) || api < 33) return false;
  try {
    return UIManager.getViewManagerConfig?.(VIEW_NAME) != null;
  } catch {
    return false;
  }
}

export const seasideShaderAvailable = supportsAndroidAgsl();

const NativeSeasideShaderView = seasideShaderAvailable
  ? requireNativeComponent<SeasideShaderViewProps>(VIEW_NAME)
  : null;

export function SeasideShaderView(props: SeasideShaderViewProps): React.ReactElement | null {
  if (!NativeSeasideShaderView) return null;
  return <NativeSeasideShaderView {...props} />;
}
