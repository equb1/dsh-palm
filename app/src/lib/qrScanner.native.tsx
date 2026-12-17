import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { AnimatedModal } from '../ui/components/AnimatedModal';
import type { QrScannerProps } from './qrScanner';

export type { QrScannerProps };

const hasNativeCamera = Boolean(requireOptionalNativeModule('ExpoCamera'));

export const qrScannerAvailable = hasNativeCamera;

type CameraModuleType = typeof import('expo-camera');

let cachedCameraModule: CameraModuleType | null = null;
function loadCameraModule(): CameraModuleType | null {
  if (!hasNativeCamera) return null;
  if (cachedCameraModule) return cachedCameraModule;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cachedCameraModule = require('expo-camera') as CameraModuleType;
    return cachedCameraModule;
  } catch {
    return null;
  }
}

export function QrScannerModal({ onScanned, onClose }: QrScannerProps): React.ReactElement | null {
  const cam = loadCameraModule();
  const [granted, setGranted] = React.useState<boolean | null>(null);
  const [locked, setLocked] = React.useState(false);

  React.useEffect(() => {
    if (!cam) return;
    let cancelled = false;
    void (async () => {
      try {
        const cur = await cam.Camera.getCameraPermissionsAsync();
        if (cur.granted) {
          if (!cancelled) setGranted(true);
          return;
        }
        const next = await cam.Camera.requestCameraPermissionsAsync();
        if (!cancelled) setGranted(Boolean(next.granted));
      } catch {
        if (!cancelled) setGranted(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cam]);

  if (!cam) return null;
  const { CameraView } = cam;

  return (
    <AnimatedModal visible variant="page" onRequestClose={onClose}>
      <View style={styles.root}>
        <View style={styles.topBar}>
          <Text style={styles.title}>扫描电脑配对二维码</Text>
          <Pressable onPress={onClose} style={styles.closeBtn}>
            <Text style={styles.closeText}>关闭</Text>
          </Pressable>
        </View>

        {granted === false ? (
          <View style={styles.center}>
            <Text style={styles.hint}>没有相机权限，请在系统设置中允许访问相机，或使用下方 IP/配对链接连接。</Text>
          </View>
        ) : granted === null ? (
          <View style={styles.center}>
            <Text style={styles.hint}>正在请求相机权限…</Text>
          </View>
        ) : (
          <View style={styles.cameraWrap}>
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={(event) => {
                if (locked) return;
                const value = String(event?.data ?? '').trim();
                if (!value) return;
                setLocked(true);
                onScanned(value);
              }}
            />
            <View pointerEvents="none" style={styles.frameWrap}>
              <View style={styles.frame} />
              <Text style={styles.frameHint}>将电脑控制台或桌面端输出的二维码放入框内</Text>
            </View>
          </View>
        )}
      </View>
    </AnimatedModal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 52,
    paddingHorizontal: 18,
    paddingBottom: 14,
    backgroundColor: 'rgba(15,17,21,0.9)',
  },
  title: { color: '#fff', fontSize: 16, fontWeight: '600' },
  closeBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  closeText: { color: '#fff', fontSize: 13, fontWeight: '600' },
  cameraWrap: { flex: 1, position: 'relative' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28 },
  hint: { color: '#E6E8EB', fontSize: 14, lineHeight: 20, textAlign: 'center' },
  frameWrap: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 18,
  },
  frame: {
    width: 240,
    height: 240,
    borderRadius: 18,
    borderWidth: 2,
    borderColor: '#5B8CFF',
    backgroundColor: 'transparent',
  },
  frameHint: {
    color: '#fff',
    fontSize: 13,
    backgroundColor: 'rgba(0,0,0,0.55)',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
  },
});
