/**
 * LAN 直连的 mDNS 广播与 UDP 主动探测响应（M3.2）。
 *
 * 只广播「我是谁、WS 端口、指纹」，不广播任何会话正文或凭据。
 * 手机端用 Android NsdManager 发现 `_dsh-palm._tcp`，并辅助 UDP 组播探测。
 * 过滤虚拟网卡（Clash/Docker/Tailscale/WSL 等），确保优先广播物理可达 IP。
 */
import createMdns from 'multicast-dns';
import dgram from 'node:dgram';
import { networkInterfaces } from 'node:os';

export interface BridgeAdvertiser {
  close(): void;
}

export interface AdvertiseInput {
  port: number;
  hostId: string;
  name: string;
  kind: 'phone' | 'desktop';
  fingerprint: string;
}

const SERVICE = '_dsh-palm._tcp.local';
const SERVICE_ENUM = '_services._dns-sd._udp.local';
export const DISCOVERY_UDP_PORT = 48788;
export const DISCOVERY_MULTICAST_GROUP = '239.255.77.88';

function safeLabel(value: string): string {
  const label = value.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '');
  return label.length > 0 ? label.slice(0, 63) : 'dsh-palm';
}

/**
 * 过滤虚拟网卡、VPN、代理，按物理 Wi-Fi/以太网优先级排列 LAN 地址
 */
export function rankLanAddresses(): string[] {
  const ifaces = networkInterfaces();
  const ranked: Array<{ ip: string; score: number }> = [];

  const isVirtualIface = (name: string): boolean => {
    const n = name.toLowerCase();
    return (
      n.startsWith('utun') ||
      n.startsWith('tun') ||
      n.startsWith('tap') ||
      n.startsWith('docker') ||
      n.startsWith('veth') ||
      n.startsWith('br-') ||
      n.startsWith('tailscale') ||
      n.startsWith('clash') ||
      n.startsWith('meta') ||
      n.includes('hyper-v') ||
      n.includes('wsl') ||
      n.includes('virtualbox') ||
      n.includes('vmnet')
    );
  };

  const isVirtualIp = (ip: string): boolean => {
    if (ip.startsWith('127.')) return true;
    if (ip.startsWith('169.254.')) return true; // Link-local
    if (ip.startsWith('198.18.') || ip.startsWith('198.19.')) return true; // Clash/Surge Fake-IP
    // Tailscale CGNAT 100.64.0.0/10
    if (ip.startsWith('100.')) {
      const parts = ip.split('.');
      const p1 = parseInt(parts[1] ?? '0', 10);
      if (p1 >= 64 && p1 <= 127) return true;
    }
    return false;
  };

  for (const [name, entries] of Object.entries(ifaces)) {
    const isVirt = isVirtualIface(name);
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== 'IPv4' || !entry.address) continue;
      const ip = entry.address;
      if (isVirtualIp(ip)) continue;

      let score = 0;
      if (!isVirt) score += 50;
      // 常见物理家庭局域网网段加分
      if (ip.startsWith('192.168.')) score += 30;
      else if (ip.startsWith('10.')) score += 20;
      else if (ip.startsWith('172.16.') || ip.startsWith('172.20.')) score += 10;

      // en0 / wlan0 / Wi-Fi 常见物理网卡
      const n = name.toLowerCase();
      if (n.startsWith('en') || n.startsWith('eth') || n.startsWith('wlan') || n.includes('wi-fi') || n.includes('wlan')) {
        score += 10;
      }

      ranked.push({ ip, score });
    }
  }

  // 按得分降序排序，去重
  ranked.sort((a, b) => b.score - a.score);
  const out: string[] = [];
  for (const r of ranked) {
    if (!out.includes(r.ip)) out.push(r.ip);
  }
  return out;
}

export function advertiseBridge(input: AdvertiseInput): BridgeAdvertiser | null {
  const sockets: Array<ReturnType<typeof createMdns>> = [];
  const addresses = rankLanAddresses();

  // 1. mDNS 广播绑定
  for (const address of addresses) {
    try {
      sockets.push(createMdns({ loopback: false, interface: address }));
    } catch {
      /* 单个网卡不支持组播时继续试下一张 */
    }
  }
  if (sockets.length === 0) {
    try {
      sockets.push(createMdns({ loopback: false }));
    } catch {
      // 忽略组播绑定失败
    }
  }

  const instance = `${safeLabel(input.hostId)}.${SERVICE}`;
  const target = `${safeLabel(input.hostId)}.local`;
  const txt = [
    'v=1',
    `id=${input.hostId}`,
    `name=${input.name}`,
    `kind=${input.kind}`,
    `path=/ws`,
    `fp=${input.fingerprint}`,
  ];
  const ttl = 120;

  const answers = (): Array<Record<string, unknown>> => {
    const records: Array<Record<string, unknown>> = [
      { name: SERVICE, type: 'PTR', ttl, data: instance },
      {
        name: instance,
        type: 'SRV',
        ttl,
        data: { port: input.port, weight: 0, priority: 0, target },
      },
      { name: instance, type: 'TXT', ttl, data: txt },
    ];
    for (const address of addresses) {
      records.push({ name: target, type: 'A', ttl, data: address });
    }
    return records;
  };

  const respond = (mdns: ReturnType<typeof createMdns>): void => {
    try {
      mdns.respond({ answers: answers() });
    } catch {
      /* 组播被系统拒绝时不影响桥本身 */
    }
  };

  for (const mdns of sockets) {
    mdns.on('query', (packet) => {
      const questions = packet.questions ?? [];
      const asked = questions.some(
        (q) =>
          q.name === SERVICE ||
          q.name === SERVICE_ENUM ||
          q.name.toLowerCase() === instance.toLowerCase() ||
          q.name.toLowerCase() === target
      );
      if (!asked) return;
      const records = answers();
      if (questions.some((q) => q.name === SERVICE_ENUM)) {
        records.unshift({ name: SERVICE_ENUM, type: 'PTR', ttl, data: SERVICE });
      }
      try {
        mdns.respond({ answers: records });
      } catch {
        /* ignore */
      }
    });
    mdns.on('error', () => {
      /* 网络切换/组播不可用时静默；手动地址仍然可用 */
    });
    respond(mdns);
  }

  const timer = setInterval(() => {
    for (const mdns of sockets) respond(mdns);
  }, 30_000);
  (timer as unknown as { unref?: () => void }).unref?.();

  // 2. 开启 UDP 48788 主动应答器（解决某些路由器禁用 mDNS 组播的问题）
  let udpServer: dgram.Socket | null = null;
  try {
    udpServer = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    udpServer.on('error', () => {
      /* ignore UDP error */
    });
    udpServer.on('message', (msg, rinfo) => {
      const str = msg.toString('utf8');
      if (str.includes('dsh-palm-ping') || str.includes('dsh-discover')) {
        const payload = JSON.stringify({
          type: 'dsh-palm-pong',
          id: input.hostId,
          name: input.name,
          kind: input.kind,
          port: input.port,
          path: '/ws',
          fp: input.fingerprint,
          addresses: rankLanAddresses(),
        });
        const respBuf = Buffer.from(payload, 'utf8');
        try {
          udpServer?.send(respBuf, 0, respBuf.length, rinfo.port, rinfo.address);
        } catch {
          // ignore
        }
      }
    });

    udpServer.bind(DISCOVERY_UDP_PORT, () => {
      try {
        udpServer?.addMembership(DISCOVERY_MULTICAST_GROUP);
      } catch {
        // 部分环境无法加入组播组，仅支持单播/广播响应
      }
    });
    (udpServer as unknown as { unref?: () => void }).unref?.();
  } catch {
    udpServer = null;
  }

  return {
    close: () => {
      clearInterval(timer);
      for (const mdns of sockets) {
        try {
          mdns.destroy();
        } catch {
          /* ignore */
        }
      }
      sockets.length = 0;
      if (udpServer) {
        try {
          udpServer.close();
        } catch {
          // ignore
        }
        udpServer = null;
      }
    },
  };
}
