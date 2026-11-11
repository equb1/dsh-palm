import { execSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { generateDshCookie } from './dshClient';

export interface DetectedDsh {
  baseUrl: string;
  token: string;
  port: number;
}

/**
 * 获取本机操作系统当前处于 LISTEN 状态的本地 TCP 端口列表。
 * 支持 macOS (lsof/netstat)、Linux (ss/lsof)、Windows (netstat)。
 */
export function listListeningPorts(): number[] {
  const ports = new Set<number>();
  const currentPlatform = platform();

  if (currentPlatform === 'win32') {
    try {
      const stdout = execSync('netstat -ano', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      for (const line of stdout.split('\n')) {
        if (!line.includes('LISTENING')) continue;
        // 匹配 127.0.0.1:port, 0.0.0.0:port, [::1]:port
        const m = line.match(/(?:127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d+)/);
        if (m && m[1]) {
          const p = parseInt(m[1], 10);
          if (p > 1024 && p < 65536) ports.add(p);
        }
      }
    } catch {
      // ignore
    }
  } else if (currentPlatform === 'darwin') {
    // macOS: 优先使用 lsof
    try {
      const stdout = execSync('lsof -nP -iTCP -sTCP:LISTEN', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      for (const line of stdout.split('\n')) {
        // 匹配 127.0.0.1:52023, *:52023, [::1]:52023
        const m = line.match(/(?::|\.)(\d+)\s+\(LISTEN\)/);
        if (m && m[1]) {
          const p = parseInt(m[1], 10);
          if (p > 1024 && p < 65536) ports.add(p);
        }
      }
    } catch {
      // 降级使用 netstat
      try {
        const stdout = execSync('netstat -an -p tcp', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        for (const line of stdout.split('\n')) {
          if (!line.includes('LISTEN')) continue;
          const m = line.match(/(?:\.|\:)(\d+)\s+.*LISTEN/);
          if (m && m[1]) {
            const p = parseInt(m[1], 10);
            if (p > 1024 && p < 65536) ports.add(p);
          }
        }
      } catch {
        // ignore
      }
    }
  } else {
    // Linux: 优先使用 ss，降级到 lsof
    try {
      const stdout = execSync('ss -ltn', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      for (const line of stdout.split('\n')) {
        if (!line.includes('LISTEN')) continue;
        const m = line.match(/(?:127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]|\*):(\d+)/);
        if (m && m[1]) {
          const p = parseInt(m[1], 10);
          if (p > 1024 && p < 65536) ports.add(p);
        }
      }
    } catch {
      try {
        const stdout = execSync('lsof -nP -iTCP -sTCP:LISTEN', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        for (const line of stdout.split('\n')) {
          const m = line.match(/(?::|\.)(\d+)\s+\(LISTEN\)/);
          if (m && m[1]) {
            const p = parseInt(m[1], 10);
            if (p > 1024 && p < 65536) ports.add(p);
          }
        }
      } catch {
        // ignore
      }
    }
  }

  // 加入 DSH 常见固定端口作为兜底候选
  for (const fallback of [57497, 62708, 52023, 8899, 8788, 3000, 8080]) {
    ports.add(fallback);
  }

  return Array.from(ports);
}

/**
 * 自动探测本机运行的 DeepSeek Harness 实例。
 * 1. 从 ~/.dsh/.credentials.yaml 提取 client-connection secret
 * 2. 扫描本机处于 LISTEN 状态的 127.0.0.1 端口
 * 3. 快速并发验证 session/list，锁定真实 DSH
 */
export async function detectRealDsh(timeoutMs = 800): Promise<DetectedDsh | null> {
  let secretStr = process.env.DSH_TOKEN || process.env.DSH_SECRET || '';

  const credPath = join(homedir(), '.dsh', '.credentials.yaml');
  if (!secretStr && existsSync(credPath)) {
    try {
      const content = readFileSync(credPath, 'utf8');
      const match =
        content.match(/client-connection\/browser-session:[\s\S]*?secret:\s*([^\s\r\n]+)/) ||
        content.match(/secret:\s*([^\s\r\n]+)/);
      if (match && match[1]) {
        secretStr = match[1];
      }
    } catch {
      // 无法读取时继续尝试已有环境变量
    }
  }

  if (!secretStr) {
    return null;
  }

  const ports = listListeningPorts();

  // 探测单个端口
  async function probePort(port: number): Promise<DetectedDsh | null> {
    const host = `127.0.0.1:${port}`;
    const cookie = generateDshCookie(host, secretStr);
    try {
      const res = await fetch(`http://${host}/api/session/list`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          host,
          cookie,
        },
        body: JSON.stringify({
          type: 'client-request',
          rpcId: 'probe-' + port,
          method: 'session/list',
          payload: { args: { _request: {} } },
        }),
        signal: AbortSignal.timeout(timeoutMs) as never,
      });
      if (res.ok) {
        const json = (await res.json()) as { result?: { ok?: boolean } };
        if (json.result?.ok !== false) {
          return { port, baseUrl: `http://${host}`, token: secretStr };
        }
      }
    } catch {
      // 某些版本支持 GET /api/health
      try {
        const healthRes = await fetch(`http://${host}/api/health`, {
          signal: AbortSignal.timeout(timeoutMs) as never,
        });
        if (healthRes.ok) {
          const data = (await healthRes.json()) as { status?: string };
          if (data.status === 'ok') {
            return { port, baseUrl: `http://${host}`, token: secretStr };
          }
        }
      } catch {
        // ignore
      }
    }
    return null;
  }

  // 分批并发探测，每批 20 个端口，一旦命中立即返回
  const batchSize = 20;
  for (let i = 0; i < ports.length; i += batchSize) {
    const chunk = ports.slice(i, i + batchSize);
    const results = await Promise.all(chunk.map((p) => probePort(p)));
    const found = results.find((r): r is DetectedDsh => r !== null);
    if (found) {
      return found;
    }
  }

  return null;
}
