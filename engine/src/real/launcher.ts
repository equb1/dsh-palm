import { mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { detectRealDsh } from './detector';
import { startRealBridge } from './server';
import { loadBridgeIdentity } from './identity';
import { rankLanAddresses } from './discovery';
import { generateTerminalQr } from './qr';

export interface ParsedRealBridgeArgs {
  help: boolean;
  noPair: boolean;
  waitForDsh: boolean;
  port: number;
  baseUrl?: string;
  token?: string;
}

export const DEFAULT_BRIDGE_PORT = 8787;

export function parseRealBridgeArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): ParsedRealBridgeArgs {
  let help = false;
  let noPair = env.DSH_PALM_NO_PAIR === '1';
  let waitForDsh = true;
  let port = Number(env.PORT ?? DEFAULT_BRIDGE_PORT);
  if (!Number.isFinite(port) || port <= 0) port = DEFAULT_BRIDGE_PORT;

  const positional: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--no-pair') {
      noPair = true;
    } else if (arg === '--no-wait') {
      waitForDsh = false;
    } else if (arg === '--wait') {
      waitForDsh = true;
    } else if (arg === '--port' || arg === '-p') {
      const next = Number(argv[i + 1]);
      if (Number.isFinite(next) && next > 0) {
        port = next;
        i += 1;
      }
    } else if (arg.startsWith('--port=')) {
      const next = Number(arg.slice('--port='.length));
      if (Number.isFinite(next) && next > 0) port = next;
    } else if (!arg.startsWith('-')) {
      positional.push(arg);
    }
  }

  let baseUrl: string | undefined;
  let token: string | undefined;
  const p0 = positional[0];
  const p1 = positional[1];
  const p2 = positional[2];
  if (positional.length === 1 && p0 && /^\d+$/.test(p0)) {
    const parsedPort = Number(p0);
    if (parsedPort > 0) port = parsedPort;
  } else if (p0 && p1) {
    baseUrl = p0;
    token = p1;
    if (p2 && /^\d+$/.test(p2)) {
      const parsedPort = Number(p2);
      if (parsedPort > 0) port = parsedPort;
    }
  }

  return { help, noPair, waitForDsh, port, baseUrl, token };
}

export function resolveDefaultDevicesFile(env: Record<string, string | undefined> = process.env): string {
  if (env.DSH_PALM_DEVICES) return env.DSH_PALM_DEVICES;
  const legacyLocal = '.dsh-palm-devices.json';
  if (existsSync(legacyLocal)) return legacyLocal;
  const dir = join(homedir(), '.dsh-palm');
  try {
    mkdirSync(dir, { recursive: true });
    return join(dir, 'devices.json');
  } catch {
    return legacyLocal;
  }
}

export function printRealBridgeHelp(): void {
  console.log('');
  console.log('  dsh-palm 电脑宿主服务 (DeepSeek Desktop Bridge)');
  console.log('');
  console.log('  用法（推荐免参自动探测）：');
  console.log('    dsh-palm-bridge [--port 8787] [--no-pair] [--no-wait]');
  console.log('');
  console.log('  用法（手动指定上游）：');
  console.log('    dsh-palm-bridge <baseUrl> <token> [port]');
  console.log('');
  console.log('  选项：');
  console.log('    -p, --port <port>  监听端口（默认 8787）');
  console.log('    --no-pair          关闭首次 6 位配对码（仅限可信局域网/调试）');
  console.log('    --no-wait          未检测到电脑版 DeepSeek 时立即退出，不等待启动');
  console.log('    -h, --help         显示帮助');
  console.log('');
  console.log('  环境变量：');
  console.log('    PORT=8787                  同 --port');
  console.log('    DSH_PALM_NO_PAIR=1         同 --no-pair');
  console.log('    DSH_PALM_DEVICES=<path>    已信任手机设备密钥存储路径');
  console.log('');
}

async function detectWithWait(waitForDsh: boolean): Promise<{ baseUrl: string; token: string } | null> {
  let printedWaiting = false;
  let stopped = false;
  const onStop = (): void => {
    stopped = true;
  };
  process.once('SIGINT', onStop);
  process.once('SIGTERM', onStop);

  try {
    while (!stopped) {
      const detected = await detectRealDsh();
      if (detected) return detected;
      if (!waitForDsh) return null;
      if (!printedWaiting) {
        printedWaiting = true;
        console.log('⏳ 尚未检测到运行中的 DeepSeek 电脑客户端，正在等待它启动并登录...');
        console.log('   （请打开电脑上的 DeepSeek 并完成登录，检测到后将自动放行；按 Ctrl+C 取消）');
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    return null;
  } finally {
    process.off('SIGINT', onStop);
    process.off('SIGTERM', onStop);
  }
}

export async function runRealBridgeCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  const parsed = parseRealBridgeArgs(argv);
  if (parsed.help) {
    printRealBridgeHelp();
    return;
  }

  let baseUrl = parsed.baseUrl;
  let token = parsed.token;

  if (!baseUrl || !token) {
    console.log('🔍 正在探测本机 DeepSeek 电脑客户端 (Windows / macOS / Linux)...');
    const detected = await detectWithWait(parsed.waitForDsh);
    if (!detected) {
      console.log('');
      console.log('❌ 未检测到本机正在运行的 DeepSeek 桌面客户端！');
      console.log('   请先打开电脑版 DeepSeek 并确认处于已登录状态，然后重试。');
      process.exit(1);
    }
    baseUrl = detected.baseUrl;
    token = detected.token;
    console.log(`✅ 已连接本机 DeepSeek 桌面端 (${baseUrl})`);
  }

  const pairCode = parsed.noPair ? '' : String(Math.floor(100000 + Math.random() * 900000));
  const devicesFile = resolveDefaultDevicesFile();
  try {
    mkdirSync(dirname(devicesFile), { recursive: true });
  } catch {
    // ignore if relative or already exists
  }

  const bridge = await startRealBridge({
    baseUrl,
    token,
    port: parsed.port,
    pairCode,
    devicesFile,
  });

  const identity = loadBridgeIdentity(undefined, process.env.DSH_PALM_HOST_NAME);
  const lan = rankLanAddresses();
  const primaryIp = lan[0] || '127.0.0.1';
  const pairParams = new URLSearchParams({
    url: `http://${primaryIp}:${bridge.port}`,
    id: identity.hostId,
    name: identity.name,
    fp: identity.fingerprint,
    ...(pairCode ? { code: pairCode } : {}),
  });
  const pairUrl = `dshpalm://pair?${pairParams.toString()}`;

  console.log('');
  console.log('  ======================================================');
  console.log('  🚀 dsh-palm 电脑宿主服务已就绪！');
  console.log(`  宿主名称: ${identity.name} (${identity.hostId})`);
  console.log(`  本机地址: ws://localhost:${bridge.port}/ws`);
  for (const address of lan) {
    console.log(`  局域网  : ws://${address}:${bridge.port}/ws`);
  }
  console.log(`  局域网发现: mDNS (_dsh-palm._tcp) + UDP 48788`);
  console.log(`  上游宿主: ${baseUrl}`);
  if (pairCode) {
    console.log(`  配对码  : ${pairCode}   (首次局域网扫描/手动输入需填写，扫码自动带入)`);
  } else {
    console.log('  配对码  : 已关闭鉴权（仅限可信网络/调试）');
  }
  console.log('  ======================================================');
  console.log('  📱 打开手机 App「连接电脑宿主 → 扫码 / 局域网自动发现」：');
  try {
    console.log(generateTerminalQr(pairUrl));
  } catch {
    // ignore qr error
  }
  console.log(`  配对链接: ${pairUrl}`);
  console.log(`  设备密钥: ${devicesFile}`);
  console.log('  ------------------------------------------------------');
  console.log('  🌐 异地/调试连接提示：');
  console.log(`     • Tailscale   : App 连接页切「异地穿透」填 ws://<Tailscale-IP>:${bridge.port}/ws`);
  console.log(`     • Cloudflare  : cloudflared tunnel --url http://127.0.0.1:${bridge.port}`);
  console.log(`     • Termux SSH  : ssh -N -L 1${bridge.port}:127.0.0.1:${bridge.port} <user>@<host>`);
  console.log(`     • USB 调试    : adb reverse tcp:${bridge.port} tcp:${bridge.port}`);
  console.log('  按 Ctrl+C 停止服务');
  console.log('');

  const stop = async (): Promise<void> => {
    await bridge.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());
}
