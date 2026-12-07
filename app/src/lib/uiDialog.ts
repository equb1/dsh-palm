/**
 * 全局主题化弹窗 / 底部操作菜单与轻 Toast 状态总线（零 RN 依赖，Node 可测）。
 *
 * 用于全面取代生硬的原生 `Alert.alert`，与当前主题（亮色 / 暗色 / 碧海晴空）融为一体。
 */

export type DialogActionStyle = 'default' | 'primary' | 'destructive' | 'cancel';

export interface AppDialogAction {
  text: string;
  style?: DialogActionStyle;
  onPress?: () => void | Promise<void>;
}

export interface AppDialogRequest {
  id: string;
  title: string;
  message?: string;
  actions: AppDialogAction[];
  cancelable: boolean;
}

export type ToastTone = 'info' | 'success' | 'warn' | 'danger';

export interface AppToastItem {
  id: string;
  title?: string;
  message: string;
  tone: ToastTone;
  durationMs: number;
}

export interface UiFeedbackSnapshot {
  dialog: AppDialogRequest | null;
  toast: AppToastItem | null;
}

type Listener = (snapshot: UiFeedbackSnapshot) => void;

const listeners = new Set<Listener>();
let seq = 1;
let snapshot: UiFeedbackSnapshot = { dialog: null, toast: null };
let toastTimer: ReturnType<typeof setTimeout> | null = null;

function emit(): void {
  const copy = { ...snapshot };
  for (const fn of listeners) {
    try {
      fn(copy);
    } catch {
      // ignore listener errors
    }
  }
}

export function getUiFeedbackSnapshot(): UiFeedbackSnapshot {
  return snapshot;
}

export function subscribeUiFeedback(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 弹出轻量顶部 Toast（自动淡出，不打断操作） */
export function showToast(
  message: string,
  options: { title?: string; tone?: ToastTone; durationMs?: number } = {},
): void {
  const clean = String(message ?? '').trim();
  if (!clean) return;
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  const durationMs = Math.max(1200, Math.min(6000, options.durationMs ?? 2400));
  const id = `toast-${Date.now()}-${seq++}`;
  snapshot = {
    ...snapshot,
    toast: {
      id,
      ...(options.title ? { title: options.title } : {}),
      message: clean,
      tone: options.tone ?? 'info',
      durationMs,
    },
  };
  emit();
  toastTimer = setTimeout(() => {
    if (snapshot.toast?.id === id) {
      snapshot = { ...snapshot, toast: null };
      emit();
    }
    toastTimer = null;
  }, durationMs);
}

export function dismissToast(): void {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  if (!snapshot.toast) return;
  snapshot = { ...snapshot, toast: null };
  emit();
}

/**
 * 弹出主题化底部 ActionSheet / 确认弹窗。
 * 若只传入单个纯提示按钮且无危险动作，仍以一致的主题浮层呈现；
 * 若为轻提示场景，建议直接调用 `showToast`。
 */
export function showAppDialog(options: {
  title: string;
  message?: string;
  actions?: AppDialogAction[];
  cancelable?: boolean;
}): void {
  const actions: AppDialogAction[] =
    options.actions && options.actions.length > 0
      ? options.actions
      : [{ text: '知道了', style: 'primary' }];
  snapshot = {
    ...snapshot,
    dialog: {
      id: `dlg-${Date.now()}-${seq++}`,
      title: options.title,
      ...(options.message ? { message: options.message } : {}),
      actions,
      cancelable: options.cancelable !== false,
    },
  };
  emit();
}

export function dismissAppDialog(): void {
  if (!snapshot.dialog) return;
  snapshot = { ...snapshot, dialog: null };
  emit();
}

/** 便捷二次确认 Promise 包装 */
export function confirmAppDialog(options: {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
}): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (v: boolean) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    showAppDialog({
      title: options.title,
      ...(options.message ? { message: options.message } : {}),
      cancelable: true,
      actions: [
        {
          text: options.confirmLabel ?? '确定',
          style: options.destructive ? 'destructive' : 'primary',
          onPress: () => finish(true),
        },
        {
          text: options.cancelLabel ?? '取消',
          style: 'cancel',
          onPress: () => finish(false),
        },
      ],
    });
  });
}

/** 测试用状态复位 */
export function resetUiFeedbackForTest(): void {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  snapshot = { dialog: null, toast: null };
  emit();
}
