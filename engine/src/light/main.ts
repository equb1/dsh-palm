import { startLightDaemonServer } from './server';

function parseArgs(argv: string[]): {
  port: number;
  workspaceRoot: string;
  dataRoot: string;
  secret: string;
} {
  let port = Number(process.env.DSH_LIGHT_PORT || '8789') || 8789;
  let workspaceRoot = process.env.DSH_LIGHT_WORKSPACE || '/root/work';
  let dataRoot = process.env.DSH_LIGHT_DATA || '/light-data';
  let secret = process.env.DSH_LIGHT_TOKEN || '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      port = Number(argv[++i]) || port;
    } else if (arg === '--workspace' && argv[i + 1]) {
      workspaceRoot = argv[++i]!;
    } else if (arg === '--data' && argv[i + 1]) {
      dataRoot = argv[++i]!;
    } else if (arg === '--token' && argv[i + 1]) {
      secret = argv[++i]!;
    }
  }
  return { port, workspaceRoot, dataRoot, secret };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const daemon = await startLightDaemonServer({
    port: opts.port,
    workspaceRoot: opts.workspaceRoot,
    dataRoot: opts.dataRoot,
    secret: opts.secret,
  });

  const shutdown = (): void => {
    void daemon.close().finally(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

void main().catch((err) => {
  console.error('[light-daemon] fatal:', err);
  process.exit(1);
});
