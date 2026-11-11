import { printBanner, startEngine } from './server';
import { detectRealDsh } from './real/detector';
import { startRealBridge } from './real/server';
import { loadBridgeIdentity } from './real/identity';
import { rankLanAddresses } from './real/discovery';
import { generateTerminalQr } from './real/qr';

async function main(): Promise<void> {
  const isMockExplicit = process.argv.includes('--mock');
  const port = Number(process.env.PORT ?? 8787);
  const targetPort = Number.isFinite(port) ? port : 8787;

  if (isMockExplicit) {
    console.log('🧪 正在启动独立 Mock 引擎（供离线测试或自动化单测使用）...');
    const engine = await startEngine(targetPort);
    printBanner(engine.port);
    console.log('  注意：Mock 引擎仅用于离线仿真，不会连接电脑真实 DeepSeek。');
    console.log('  按 Ctrl+C 停止\n');

    const shutdown = async (): Promise<void> => {
      await engine.close();
      process.exit(0);
    };
    process.on('SIGINT', () => void shutdown());
    process.on('SIGTERM', () => void shutdown());
    return;
  }

  console.log('🔍 正在探测本机运行中的 DeepSeek 电脑宿主 (macOS / Windows / Linux)...');
  const detected = await detectRealDsh();

  if (detected) {
    console.log(`✅ 成功接入本机 DeepSeek 宿主！(上游地址: ${detected.baseUrl})`);
    const bridge = await startRealBridge({
      baseUrl: detected.baseUrl,
      token: detected.token,
      port: targetPort,
      pairCode: '', // 局域网配对
      devicesFile: '.dsh-palm-devices.json',
    });

    const identity = loadBridgeIdentity(undefined, process.env.DSH_PALM_HOST_NAME);
    const lan = rankLanAddresses();
    const primaryIp = lan[0] || '127.0.0.1';
    const pairUrl = `dshpalm://pair?url=http://${primaryIp}:${bridge.port}&id=${identity.hostId}&name=${encodeURIComponent(identity.name)}&fp=${identity.fingerprint}`;

    console.log('');
    console.log('  ======================================================');
    console.log('  🚀 dsh-palm 真实电脑宿主服务已启动！');
    console.log(`  宿主设备: ${identity.name} (${identity.hostId})`);
    console.log(`  本地地址: ws://localhost:${bridge.port}/ws`);
    for (const addr of lan) {
      console.log(`  局域网  : ws://${addr}:${bridge.port}/ws`);
    }
    console.log('  广播协议: mDNS (_dsh-palm._tcp) + UDP 48788 主动应答 (已排除虚拟代理网卡)');
    console.log('  执行能力: 手机端指令将真正投递到电脑 DeepSeek 执行并实时回传');
    console.log('  ======================================================');
    console.log('  📱 手机扫码或打开 App 连接（免去手动输入 IP 繁琐流程）：');
    try {
      console.log(generateTerminalQr(pairUrl));
    } catch {
      // ignore qr error
    }
    console.log(`  配对链接: ${pairUrl}`);
    console.log('  ======================================================');
    console.log('  按 Ctrl+C 停止\n');

    const shutdown = async (): Promise<void> => {
      await bridge.close();
      process.exit(0);
    };
    process.on('SIGINT', () => void shutdown());
    process.on('SIGTERM', () => void shutdown());
    return;
  }

  console.log('\n❌ 未检测到本机正在运行的 DeepSeek 桌面客户端！');
  console.log('   请确保：');
  console.log('   1. 已启动电脑上的 DeepSeek 客户端。');
  console.log('   2. 客户端处于正常登录状态。');
  console.log('   3. 然后重新运行: npm run engine');
  console.log('\n💡 提示：如果只需进行离线单元测试或无需真实 DSH 的脱机调试，请运行：');
  console.log('   npm run engine -- --mock\n');
  process.exit(1);
}

main().catch((err) => {
  console.error('引擎启动异常：', err);
  process.exit(1);
});
