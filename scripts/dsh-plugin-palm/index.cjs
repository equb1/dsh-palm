'use strict';

const { spawn } = require('node:child_process');
const { existsSync, mkdirSync, writeFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { join, resolve } = require('node:path');

/**
 * Resolve bundled dsh-palm-bridge.cjs next to the plugin or in user cache (~/.dsh-palm).
 */
function resolveBridgePath() {
  const candidates = [
    resolve(__dirname, 'dsh-palm-bridge.cjs'),
    resolve(__dirname, '../../dist/dsh-palm-bridge.cjs'),
    join(homedir(), '.dsh-palm', 'dsh-palm-bridge.cjs'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Persists the latest dshpalm://pair URI under ~/.dsh-palm/pc-pair.json so external launchers
 * or the desktop UI can read/display the QR code without parsing stdout logs.
 */
function writePairInfo(pairUrl) {
  try {
    const dir = join(homedir(), '.dsh-palm');
    mkdirSync(dir, { recursive: true });
    const parsed = new URL(pairUrl);
    const code = parsed.searchParams.get('code') || '';
    const httpUrl = parsed.searchParams.get('url') || '';
    writeFileSync(
      join(dir, 'pc-pair.json'),
      JSON.stringify(
        {
          pairUrl,
          httpUrl,
          pairCode: code,
          updatedAt: Date.now(),
        },
        null,
        2,
      ),
      'utf8',
    );
  } catch {
    /* ignore */
  }
}

/**
 * Cordis plugin entry loaded automatically by Desktop DSH (`cordis.patch.yml`).
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ port?: number; noPair?: boolean }} [config]
 */
function apply(ctx, config = {}) {
  const logger = ctx.logger || console;
  const port = Number(config.port) > 0 ? Number(config.port) : 8787;
  const bridgePath = resolveBridgePath();

  if (!bridgePath) {
    logger.warn?.('[dsh-plugin-palm] 未找到 dsh-palm-bridge.cjs，跳过自动启动');
    return;
  }

  ctx.effect(() => {
    const args = [bridgePath, '--port', String(port)];
    if (config.noPair) args.push('--no-pair');

    const child = spawn(process.execPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        DSH_PALM_HOST_KIND: 'desktop',
      },
    });

    let stdoutBuf = '';
    child.stdout?.on('data', (chunk) => {
      stdoutBuf += String(chunk);
      const match = /dshpalm:\/\/pair\?[^\s]+/.exec(stdoutBuf);
      if (match) {
        writePairInfo(match[0]);
        logger.info?.(`[dsh-plugin-palm] 手机配对已就绪: ${match[0]}`);
        stdoutBuf = '';
      } else if (stdoutBuf.length > 8192) {
        stdoutBuf = stdoutBuf.slice(-2048);
      }
    });

    child.stderr?.on('data', (chunk) => {
      const line = String(chunk).trim();
      if (line) logger.warn?.(`[dsh-plugin-palm] ${line}`);
    });

    child.on('exit', (code) => {
      if (code && code !== 0) {
        logger.warn?.(`[dsh-plugin-palm] 桥接进程退出 (${code})`);
      }
    });

    return () => {
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    };
  });
}

module.exports = {
  name: 'dsh-palm-bridge',
  apply,
};
