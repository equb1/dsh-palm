/**
 * 合规后台保活健康体检与分厂商放行指引（零 react-native 依赖，供设置页与单测共用）。
 * 不依赖远端服务器、不使用静音音频或后台定位，仅依托官方前台服务、通知可见性与厂商白名单放行。
 */

export type OemBrand =
  | 'oppo'
  | 'xiaomi'
  | 'vivo'
  | 'huawei'
  | 'honor'
  | 'samsung'
  | 'generic';

export interface BackgroundHealthSnapshot {
  notificationsGranted: boolean;
  batteryWhitelisted: boolean;
  manufacturer: string;
  brand: string;
  model: string;
  sdkInt: number;
  hasOemRoute: boolean;
}

export interface OemKeepaliveGuide {
  brand: OemBrand;
  romLabel: string;
  buttonLabel: string;
  steps: string;
}

export interface BackgroundChecklistItem {
  id: 'notifications' | 'battery' | 'oem';
  title: string;
  detail: string;
  status: 'ok' | 'warn' | 'guide';
  actionLabel: string;
}

export interface BackgroundHealthSummary {
  level: 'disabled' | 'ready' | 'needs_action';
  badge: string;
  guide: OemKeepaliveGuide;
  items: BackgroundChecklistItem[];
}

export function detectOemBrand(manufacturer: string, brand: string): OemBrand {
  const key = `${manufacturer} ${brand}`.toLowerCase();
  if (/(oppo|oneplus|realme|oplus)/.test(key)) return 'oppo';
  if (/(xiaomi|redmi|poco)/.test(key)) return 'xiaomi';
  if (/(vivo|iqoo)/.test(key)) return 'vivo';
  if (key.includes('honor')) return 'honor';
  if (key.includes('huawei')) return 'huawei';
  if (key.includes('samsung')) return 'samsung';
  return 'generic';
}

export function getOemKeepaliveGuide(brand: OemBrand): OemKeepaliveGuide {
  switch (brand) {
    case 'oppo':
      return {
        brand,
        romLabel: 'ColorOS / 一加 / 真我',
        buttonLabel: '去放行耗电与自启动',
        steps: '在耗电管理中开启「允许完全后台行为」与「允许自启动」，并在多任务卡片下拉锁定 Crabstack。',
      };
    case 'xiaomi':
      return {
        brand,
        romLabel: 'HyperOS / MIUI',
        buttonLabel: '去设省电无限制',
        steps: '省电策略选「无限制」，开启「自启动」，并在最近任务长按卡片加锁。',
      };
    case 'vivo':
      return {
        brand,
        romLabel: 'OriginOS / vivo',
        buttonLabel: '去开后台高耗电',
        steps: '开启「允许后台高耗电」与「自启动」，并在多任务界面下拉锁定应用。',
      };
    case 'honor':
      return {
        brand,
        romLabel: 'MagicOS / 荣耀',
        buttonLabel: '去开手动后台管理',
        steps: '应用启动管理中关闭「自动管理」，手动开启「允许自启动」与「允许后台活动」。',
      };
    case 'huawei':
      return {
        brand,
        romLabel: 'HarmonyOS / 华为',
        buttonLabel: '去开手动后台管理',
        steps: '应用启动管理中关闭「自动管理」，手动开启「允许自启动」与「允许后台活动」。',
      };
    case 'samsung':
      return {
        brand,
        romLabel: 'One UI / 三星',
        buttonLabel: '去设电池不受限制',
        steps: '在电池设置中将 Crabstack 设为「不受限制」，并移出深度休眠列表。',
      };
    default:
      return {
        brand: 'generic',
        romLabel: '系统应用设置',
        buttonLabel: '打开应用后台设置',
        steps: '在应用详情 → 电池中设为「不受限制」，并允许后台数据联网。',
      };
  }
}

export function buildBackgroundHealthSummary(
  keepaliveEnabled: boolean,
  snapshot: BackgroundHealthSnapshot | null,
): BackgroundHealthSummary {
  const brand = snapshot ? detectOemBrand(snapshot.manufacturer, snapshot.brand) : 'generic';
  const guide = getOemKeepaliveGuide(brand);

  const notifOk = snapshot?.notificationsGranted === true;
  const batteryOk = snapshot?.batteryWhitelisted === true;

  const items: BackgroundChecklistItem[] = [
    {
      id: 'notifications',
      title: '1. 前台运行通知权限',
      detail: notifOk
        ? '已开启，切后台将立即挂起实时进度通知防止被系统降权'
        : '未开启：通知被隐藏后，国产系统更容易将后台生成冻结',
      status: notifOk ? 'ok' : 'warn',
      actionLabel: notifOk ? '已就绪' : '开启通知',
    },
    {
      id: 'battery',
      title: '2. 忽略电池优化白名单',
      detail: batteryOk
        ? '已放行，息屏后不会被 AOSP Doze 立即断网'
        : '受限制：建议点右侧一键加入系统电池白名单',
      status: batteryOk ? 'ok' : 'warn',
      actionLabel: batteryOk ? '已放行' : '一键放行',
    },
    {
      id: 'oem',
      title: `3. ${guide.romLabel} 后台防冻结`,
      detail: guide.steps,
      status: 'guide',
      actionLabel: guide.buttonLabel,
    },
  ];

  if (!keepaliveEnabled) {
    return {
      level: 'disabled',
      badge: '未开启',
      guide,
      items,
    };
  }

  if (snapshot && notifOk && batteryOk) {
    return {
      level: 'ready',
      badge: '基础项已就绪',
      guide,
      items,
    };
  }

  return {
    level: 'needs_action',
    badge: '建议完成放行',
    guide,
    items,
  };
}
