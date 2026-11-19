import { runRealBridgeCli } from './launcher';

/**
 * dsh-palm 电脑宿主统一入口（打包产物 `dist/dsh-palm-bridge.cjs` 的入口点）：
 * - 免参运行：自动探测 ~/.dsh/app_server.json（若未启动则每 2s 轮询等待）
 * - 带参运行：<baseUrl> <token> [port]（兼容手动上游模式）
 * - 支持 --port <8787> / --no-pair / --no-wait / --help
 */
void runRealBridgeCli().catch((err) => {
  console.error('电脑宿主服务启动失败：', err);
  process.exit(1);
});
