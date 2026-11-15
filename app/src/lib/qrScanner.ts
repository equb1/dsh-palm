import React from 'react';
import { Text, View } from 'react-native';

export const qrScannerAvailable = false;

export interface QrScannerProps {
  onScanned: (data: string) => void;
  onClose: () => void;
}

export function QrScannerModal(_props: QrScannerProps): React.ReactElement | null {
  return React.createElement(
    View,
    null,
    React.createElement(Text, null, '当前运行环境不支持相机扫码'),
  );
}
