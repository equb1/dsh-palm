import { Platform, Vibration } from 'react-native';

/**
 * 克制的触觉微反馈（仅用 React Native 内置 Vibration + Manifest 已有 VIBRATE 权限，纯 T1 热更新生效）。
 * 在 Node / Web 环境或设备不支持时静默降级为空操作。
 */
function pulse(pattern: number | number[]): void {
  try {
    if (Platform.OS === 'web') return;
    if (typeof Vibration?.vibrate === 'function') {
      Vibration.vibrate(pattern);
    }
  } catch {
    // ignore unsupported environments
  }
}

/** 轻点反馈（发送消息、切换状态、快捷操作） */
export function hapticTap(): void {
  pulse(10);
}

/** 确认反馈（批准审批、语音松手发送、保存完成） */
export function hapticConfirm(): void {
  pulse(15);
}

/** 提醒反馈（停止生成、上滑取消录音、危险确认） */
export function hapticWarn(): void {
  pulse(Platform.OS === 'android' ? [0, 12, 34, 14] : 18);
}
