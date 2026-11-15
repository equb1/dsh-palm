import { printBanner, startEngine } from './server';
import { runRealBridgeCli } from './real/launcher';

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

  await runRealBridgeCli(process.argv.slice(2));
}

main().catch((err) => {
  console.error('引擎启动异常：', err);
  process.exit(1);
});
