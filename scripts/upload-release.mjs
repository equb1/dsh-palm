#!/usr/bin/env node
/**
 * 发布上传脚本：把运行时 payload / APK 传到 GitHub Release，并在上传后校验远端 digest。
 *
 * 为什么不用 `gh`：Mac 上不一定装了；这个脚本只用 Node 22 自带能力，
 * token 依次读 GITHUB_TOKEN / GH_TOKEN / `git credential fill`（macOS 钥匙串）。
 *
 * 常用：
 *   node scripts/upload-release.mjs status                     # 只读：本地/远端/文档三方对照
 *   node scripts/upload-release.mjs payload --replace          # 替换 runtime-v1 的 payload.bin
 *   node scripts/upload-release.mjs sync-setup                 # 同步 scripts/setup-android.sh 的 hash
 *   node scripts/upload-release.mjs apk                        # 创建 v0.2.8 并上传 APK
 *   node scripts/upload-release.mjs all --replace              # 以上三步
 *
 * 安全阀：
 *   - status 永远只读；--dry-run 只打印将要做的事；
 *   - 远端已有同名资产且 digest 不同，必须显式 --replace 才会删；
 *   - 上传后轮询远端 assets，digest 与本地 sha256 对不上就非 0 退出；
 *   - APK 会尽量用 apksigner 校验签名证书，和已知 v0.2.8 证书不一致时直接失败。
 *
 * 说明：本脚本不改 site/assets/release.json，也不 commit；上传成功后按
 * docs/RELEASE-RUNBOOK-0.2.8.md 跑 write-release-meta 再提交。
 */
import { execFileSync, execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);

/** 已知 release 签名证书（docs/RELEASE.md §8）；key 是 release tag */
const KNOWN_CERTS = {
  'v0.2.8':
    '5D:07:32:30:9F:7C:CC:CE:FF:5D:70:E2:76:54:BF:2F:38:C4:82:A1:A2:08:13:30:D2:0B:A5:39:7F:BB:45:8C',
};

const DEFAULTS = {
  repo: 'equb1/dsh-palm',
  tag: 'v0.2.8',
  runtimeTag: 'runtime-v1',
  apk: 'dist/dsh-palm-0.2.8-arm64.apk',
  payload: 'app/android/app/src/main/assets/payload.bin',
  notes: 'docs/RELEASE-NOTES-0.2.8.md',
  title: '锦囊 0.2.8 · Android arm64',
  // APK 是从 feat/native-baseline 构建的；GitHub 上还没有这个分支时先 push，或合并到 main 后 --target main
  target: 'feat/native-baseline',
};

const FLAG_OPTIONS = new Set(['dry-run', 'replace', 'draft']);
const VALUE_OPTIONS = new Set([
  'repo',
  'tag',
  'runtime-tag',
  'apk',
  'payload',
  'notes',
  'title',
  'target',
  'expect-apk',
  'expect-payload',
  'expect-cert',
]);

/** 解析 `--flag` / `--key value` / 位置参数（动作名）；参数顺序不敏感。 */
function parseCli() {
  const parsed = { flags: new Set(), values: new Map(), positional: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) {
      parsed.positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (FLAG_OPTIONS.has(name)) {
      parsed.flags.add(name);
      continue;
    }
    if (!VALUE_OPTIONS.has(name)) throw new Error(`未知参数 --${name}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`--${name} 需要一个值`);
    parsed.values.set(name, value);
    index += 1;
  }
  if (parsed.positional.length > 1) {
    throw new Error(`只能给一个动作，收到：${parsed.positional.join(' ')}`);
  }
  return parsed;
}

let cli;
try {
  cli = parseCli();
} catch (error) {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const action = cli.positional[0] ?? 'status';

function flag(name) {
  return cli.flags.has(name);
}

function option(name, fallback) {
  return cli.values.get(name) ?? fallback;
}

const opts = {
  repo: option('repo', DEFAULTS.repo),
  tag: option('tag', DEFAULTS.tag),
  runtimeTag: option('runtime-tag', DEFAULTS.runtimeTag),
  apkPath: path.resolve(root, option('apk', DEFAULTS.apk)),
  payloadPath: path.resolve(root, option('payload', DEFAULTS.payload)),
  notesPath: path.resolve(root, option('notes', DEFAULTS.notes)),
  title: option('title', DEFAULTS.title),
  target: option('target', DEFAULTS.target),
  expectApk: option('expect-apk', undefined),
  expectPayload: option('expect-payload', undefined),
  expectCert: option('expect-cert', undefined),
  dryRun: flag('dry-run'),
  replace: flag('replace'),
  draft: flag('draft'),
  token: resolveToken(),
};
// 没显式给 --expect-cert 时，按 release tag 查已知证书（0.2.8 是新签名）
opts.expectCert ??= KNOWN_CERTS[opts.tag];

const API = `https://api.github.com/repos/${opts.repo}`;
const UPLOADS = `https://uploads.github.com/repos/${opts.repo}`;

// ---------------------------------------------------------------- token / http

function resolveToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN.trim();
  try {
    const out = execFileSync('git', ['credential', 'fill'], {
      input: 'protocol=https\nhost=github.com\n\n',
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    });
    const line = out.split('\n').find((item) => item.startsWith('password='));
    return line?.slice('password='.length).trim() || undefined;
  } catch {
    return undefined;
  }
}

function requireToken() {
  if (!opts.token) {
    throw new Error(
      '没有 GitHub token。先 `export GITHUB_TOKEN=…`（需要 repo 权限），或让 git credential 记住 github.com 凭据。',
    );
  }
}

function authHeaders(extra = {}) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'dsh-palm-release',
    ...extra,
  };
  if (opts.token) headers.Authorization = `token ${opts.token}`;
  return headers;
}

async function requestJson(method, endpoint, body) {
  const url = endpoint.startsWith('http') ? endpoint : `${API}${endpoint}`;
  const res = await fetch(url, {
    method,
    headers: authHeaders(body ? { 'Content-Type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(90_000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${method} ${endpoint} -> HTTP ${res.status}\n${text.slice(0, 600)}`);
  }
  return text ? JSON.parse(text) : null;
}

async function fetchRelease(tag) {
  // 不用 `/releases/tags/:tag`：draft release 没有 tag ref，该接口会 404；
  // 列表接口带 assets，且对 draft 可见（只要有写权限）。
  for (let page = 1; page <= 5; page += 1) {
    const res = await fetch(`${API}/releases?per_page=100&page=${page}`, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      throw new Error(`读取 releases 失败：HTTP ${res.status}\n${(await res.text()).slice(0, 400)}`);
    }
    const list = await res.json();
    const hit = list.find((item) => item.tag_name === tag);
    if (hit) return hit;
    if (list.length < 100) return null;
  }
  return null;
}

/**
 * 流式上传一个资产；Node 的 fetch 对流式 body 支持不稳（需要 duplex: 'half'），
 * 这里直接用 https.request，顺便统计进度。
 */
function uploadAsset(releaseId, file, name) {
  const size = statSync(file).size;
  const url = new URL(`${UPLOADS}/releases/${releaseId}/assets`);
  url.searchParams.set('name', name);

  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: 'POST',
        headers: authHeaders({
          'Content-Type': 'application/octet-stream',
          'Content-Length': size,
        }),
        timeout: 30 * 60_000,
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
        });
        res.on('end', () => {
          if (res.statusCode !== 201) {
            reject(new Error(`上传 ${name} 失败：HTTP ${res.statusCode}\n${text.slice(0, 600)}`));
            return;
          }
          try {
            resolve(JSON.parse(text));
          } catch (error) {
            reject(error);
          }
        });
      },
    );

    req.on('timeout', () => req.destroy(new Error(`上传 ${name} 超时`)));
    req.on('error', reject);

    let sent = 0;
    let lastStep = -1;
    const stream = createReadStream(file);
    stream.on('data', (chunk) => {
      sent += chunk.length;
      const step = Math.floor((sent / size) * 10);
      if (step > lastStep) {
        lastStep = step;
        console.log(`  ${String(step * 10).padStart(3)}%  ${humanSize(sent)} / ${humanSize(size)}`);
      }
    });
    stream.on('error', reject);
    stream.pipe(req);
  });
}

// ---------------------------------------------------------------- helpers

function humanSize(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

async function fileInfo(file) {
  if (!existsSync(file)) return null;
  return { file, size: statSync(file).size, sha: await sha256File(file) };
}

function formatLocal(label, info, fallbackPath) {
  if (!info) {
    console.log(`  ${label.padEnd(8)} 缺失  ${toDisplayPath(fallbackPath)}`);
    return;
  }
  console.log(
    `  ${label.padEnd(8)} ${humanSize(info.size).padStart(9)}  sha256 ${info.sha}  ${toDisplayPath(info.file)}`,
  );
}

function toDisplayPath(file) {
  return path.relative(root, file).split(path.sep).join('/');
}

function compareVersions(a, b) {
  const pa = a.split(/[.-]/).map((item) => Number.parseInt(item, 10) || 0);
  const pb = b.split(/[.-]/).map((item) => Number.parseInt(item, 10) || 0);
  for (let index = 0; index < Math.max(pa.length, pb.length); index += 1) {
    const diff = (pa[index] ?? 0) - (pb[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

function findApksigner() {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!sdk) return null;
  const buildTools = path.join(sdk, 'build-tools');
  if (!existsSync(buildTools)) return null;
  const versions = readdirSync(buildTools)
    .filter((item) => /^\d+\./.test(item))
    .sort(compareVersions)
    .reverse();
  for (const version of versions) {
    const candidate = path.join(
      buildTools,
      version,
      process.platform === 'win32' ? 'apksigner.bat' : 'apksigner',
    );
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function normalizeCert(value) {
  return value.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
}

function readApkCert(apkPath) {
  const apksigner = findApksigner();
  if (!apksigner) return { ok: false, reason: '没找到 apksigner（ANDROID_HOME/build-tools）' };
  const args = ['verify', '--print-certs', apkPath];
  try {
    // Windows 的 apksigner 是 .bat：execFileSync 会把引号转义成 \" 传给 cmd，必须拼字符串走 shell
    const out =
      process.platform === 'win32'
        ? execSync([apksigner, ...args].map((part) => `"${part}"`).join(' '), {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          })
        : execFileSync(apksigner, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    // 老版本：`Signer #1 certificate SHA-256 digest:`；build-tools 35+：`V2 Signer: certificate SHA-256 digest:`
    const match = out.match(
      /^(?:V\d+\s+)?Signer(?:\s*#1)?:?\s+certificate SHA-256 digest:\s*([0-9a-fA-F:]+)/m,
    );
    return { ok: true, digest: match ? normalizeCert(match[1]) : null, raw: out };
  } catch (error) {
    return {
      ok: false,
      reason: `apksigner 校验失败：${String(error.stderr ?? error.stdout ?? error.message).slice(0, 300)}`,
    };
  }
}

function setupPayloadHash() {
  const file = path.join(root, 'scripts/setup-android.sh');
  if (!existsSync(file)) return null;
  const text = readFileSync(file, 'utf8');
  return text.match(/^fetch payload\.bin\s+([0-9a-f]{64})/m)?.[1] ?? null;
}

function releaseMeta() {
  const file = path.join(root, 'site/assets/release.json');
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function assetDigest(asset) {
  return asset?.digest?.replace(/^sha256:/, '') ?? null;
}

async function waitForAsset(tag, name, sha, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const release = await fetchRelease(tag);
    const asset = release?.assets.find((item) => item.name === name);
    if (asset && assetDigest(asset) === sha) return asset;
    if (Date.now() > deadline) {
      throw new Error(
        `上传后 ${Math.round(timeoutMs / 1000)}s 内远端 ${tag}/${name} digest 未变成 ${sha}` +
          (asset ? `（当前 ${asset.digest ?? '无 digest'}）` : '（资产不存在）'),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

function readNotes() {
  if (!existsSync(opts.notesPath)) {
    throw new Error(`release notes 不存在：${toDisplayPath(opts.notesPath)}`);
  }
  return readFileSync(opts.notesPath, 'utf8');
}

// ---------------------------------------------------------------- actions

async function cmdStatus() {
  const apk = await fileInfo(opts.apkPath);
  const payload = await fileInfo(opts.payloadPath);

  console.log('本地');
  formatLocal('APK', apk, opts.apkPath);
  formatLocal('payload', payload, opts.payloadPath);
  if (opts.expectApk) console.log(`  期望 APK      ${opts.expectApk}`);
  if (opts.expectPayload) console.log(`  期望 payload  ${opts.expectPayload}`);

  console.log('\nAPK 签名');
  let certMatches = null; // null=没法判断（没工具/解析失败），true/false=已判断
  if (!apk) {
    console.log('  - APK 缺失，跳过');
  } else {
    const cert = readApkCert(opts.apkPath);
    const expected = opts.expectCert ? normalizeCert(opts.expectCert) : null;
    if (!cert.ok) {
      console.log(`  ! ${cert.reason}（无法自动核对，发布前请人工确认）`);
    } else if (!cert.digest) {
      console.log('  ! apksigner 没解析出证书 SHA-256，请人工确认');
    } else {
      certMatches = expected ? cert.digest === expected : null;
      const pretty = cert.digest.match(/.{2}/g)?.join(':') ?? cert.digest;
      console.log(`  ${certMatches === false ? '✗' : '✓'} ${pretty}`);
      if (expected) console.log(`    期望 ${opts.expectCert}`);
    }
  }

  console.log('\n远端');
  try {
    const runtime = await fetchRelease(opts.runtimeTag);
    const remote = runtime?.assets.find((item) => item.name === 'payload.bin');
    console.log(
      remote
        ? `  ${opts.runtimeTag}/payload.bin  ${humanSize(remote.size)}  sha256 ${assetDigest(remote) ?? '无 digest'}`
        : `  ${opts.runtimeTag}/payload.bin  不存在`,
    );
    const release = await fetchRelease(opts.tag);
    if (!release) {
      console.log(`  ${opts.tag}  不存在（等待创建）`);
    } else {
      console.log(`  ${opts.tag}  ${release.draft ? 'draft' : 'published'}  ${release.html_url}`);
      for (const asset of release.assets) {
        console.log(`    ${asset.name}  ${humanSize(asset.size)}  sha256 ${assetDigest(asset) ?? '无 digest'}`);
      }
    }
  } catch (error) {
    console.log(`  ! ${error.message}`);
  }

  console.log('\n发布目标');
  try {
    await ensureTargetBranch();
  } catch (error) {
    console.log(`  ! ${error.message}`);
  }

  console.log('\n文档/脚本一致性');
  const setupHash = setupPayloadHash();
  if (setupHash && payload) {
    const same = setupHash === payload.sha;
    console.log(
      `  setup-android.sh payload hash  ${setupHash}  ${same ? '✓ 已是本地 payload' : '→ 上传后执行 sync-setup'}`,
    );
  } else {
    console.log(`  setup-android.sh payload hash  ${setupHash ?? '未找到'}`);
  }
  const meta = releaseMeta();
  if (meta && apk) {
    const same = meta.version === opts.tag.replace(/^v/, '') && meta.sha256 === apk.sha;
    console.log(
      `  site/assets/release.json  ${meta.version} / ${meta.sha256}  ${same ? '✓ 与本地 APK 一致' : '→ 上传后跑 write-release-meta'}`,
    );
  } else {
    console.log(`  site/assets/release.json  ${meta ? `${meta.version} / ${meta.sha256}` : '未找到'}`);
  }

  const problems = [];
  if (!apk) problems.push('APK 缺失');
  if (!payload) problems.push('payload 缺失');
  if (opts.expectApk && apk && apk.sha !== opts.expectApk.toLowerCase()) problems.push('APK sha256 不符');
  if (opts.expectPayload && payload && payload.sha !== opts.expectPayload.toLowerCase()) {
    problems.push('payload sha256 不符');
  }
  if (certMatches === false) problems.push('APK 签名证书不是期望值');

  if (problems.length > 0) {
    console.log(`\n✗ ${problems.join('；')}，先别上传。`);
    process.exitCode = 1;
  } else if (opts.expectApk || opts.expectPayload) {
    console.log('\n✓ 期望 hash 全部通过；可以按 runbook 上传。');
  } else {
    console.log('\n（未提供 --expect-apk/--expect-payload；上传前按 runbook 核对上面的 hash）');
  }
}

async function replaceExisting(release, name, localSha) {
  const existing = release.assets.find((item) => item.name === name);
  if (!existing) return false;
  if (assetDigest(existing) === localSha) {
    console.log(`远端 ${release.tag_name}/${name} 已是同一份（sha256 ${localSha}），跳过上传。`);
    return true;
  }
  if (opts.dryRun) {
    console.log(
      `would delete ${release.tag_name}/${name} (asset ${existing.id})` +
        (opts.replace ? ' and re-upload' : '（实际执行需要 --replace）'),
    );
    return false;
  }
  if (!opts.replace) {
    throw new Error(
      `远端已有 ${release.tag_name}/${name}（sha256 ${assetDigest(existing) ?? '未知'}），` +
        '与本地不同。确认要替换请加 --replace。',
    );
  }
  await requestJson('DELETE', `/releases/assets/${existing.id}`);
  console.log(`已删除旧资产 ${name}（asset ${existing.id}）`);
  return false;
}

async function cmdPayload() {
  const local = await fileInfo(opts.payloadPath);
  if (!local) throw new Error(`payload 不存在：${toDisplayPath(opts.payloadPath)}`);
  console.log(`本地 payload  ${humanSize(local.size)}  sha256 ${local.sha}`);
  if (opts.expectPayload && local.sha !== opts.expectPayload.toLowerCase()) {
    throw new Error(`payload sha256 不是期望值 ${opts.expectPayload}，拒绝上传`);
  }

  const release = await fetchRelease(opts.runtimeTag);
  if (!release) throw new Error(`release ${opts.runtimeTag} 不存在；先确认仓库/tag`);
  const skipped = await replaceExisting(release, 'payload.bin', local.sha);
  if (skipped) return;

  if (opts.dryRun) {
    console.log(`would upload ${toDisplayPath(opts.payloadPath)} to ${opts.runtimeTag}/payload.bin`);
    return;
  }
  requireToken();
  console.log(`上传 ${humanSize(local.size)} 到 ${opts.runtimeTag}/payload.bin …`);
  await uploadAsset(release.id, opts.payloadPath, 'payload.bin');
  const asset = await waitForAsset(opts.runtimeTag, 'payload.bin', local.sha);
  console.log(`✓ ${asset.browser_download_url}`);
  console.log(`  digest ${asset.digest}`);
}

async function cmdSyncSetup() {
  const payload = await fileInfo(opts.payloadPath);
  if (!payload) throw new Error(`payload 不存在：${toDisplayPath(opts.payloadPath)}`);
  const remote = await fetchRelease(opts.runtimeTag);
  const asset = remote?.assets.find((item) => item.name === 'payload.bin');
  const remoteSha = assetDigest(asset);
  if (remoteSha !== payload.sha) {
    throw new Error(
      `远端 ${opts.runtimeTag}/payload.bin 的 sha256 是 ${remoteSha ?? '未知'}，不是本地 ${payload.sha}；` +
        '先执行 `payload --replace` 再同步 setup hash。',
    );
  }

  const file = path.join(root, 'scripts/setup-android.sh');
  const text = readFileSync(file, 'utf8');
  const current = text.match(/^fetch payload\.bin\s+([0-9a-f]{64})/m)?.[1];
  if (current === payload.sha) {
    console.log(`✓ setup-android.sh 已是 ${payload.sha}，无需修改`);
    return;
  }
  if (opts.dryRun) {
    console.log(`would replace setup-android.sh payload hash：${current ?? '未找到'} → ${payload.sha}`);
    return;
  }
  const next = text.replace(/^fetch payload\.bin\s+[0-9a-f]{64}/m, `fetch payload.bin ${payload.sha}`);
  if (next === text) throw new Error('setup-android.sh 里没找到 `fetch payload.bin <sha256>` 行');
  writeFileSync(file, next, 'utf8');
  console.log(`✓ setup-android.sh payload hash：${current ?? '未找到'} → ${payload.sha}`);
  if (next.includes('还没上传这份资产')) {
    console.log('! 注释里“远端 runtime-v1 release 还没上传这份资产”已过期，提交前顺手删掉。');
  }
}

async function ensureTargetBranch() {
  const res = await fetch(`${API}/branches/${encodeURIComponent(opts.target)}`, {
    headers: authHeaders(),
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 404) {
    throw new Error(
      `发布目标 ${opts.target} 不在 GitHub。先 \`git push github ${opts.target}\`，` +
        '或者合并到 main 后加 --target main。',
    );
  }
  if (!res.ok) throw new Error(`检查发布目标 ${opts.target} 失败：HTTP ${res.status}`);
  const branch = await res.json();
  console.log(`发布目标 ${opts.target} → ${branch.commit.sha.slice(0, 7)}`);
}

async function ensureApkRelease() {
  const notes = readNotes();
  const existing = await fetchRelease(opts.tag);
  if (existing) {
    if (existing.body?.trim() !== notes.trim()) {
      if (opts.dryRun) {
        console.log(`would update ${opts.tag} release notes`);
      } else {
        requireToken();
        await requestJson('PATCH', `/releases/${existing.id}`, { name: opts.title, body: notes });
        console.log(`已更新 ${opts.tag} 的 release notes`);
      }
    }
    return existing;
  }
  if (opts.dryRun) {
    await ensureTargetBranch();
    console.log(`would create draft release ${opts.tag} (target ${opts.target})`);
    return null;
  }
  requireToken();
  await ensureTargetBranch();
  const created = await requestJson('POST', '/releases', {
    tag_name: opts.tag,
    target_commitish: opts.target,
    name: opts.title,
    body: notes,
    // 先建 draft：上传失败时不会留下一个没有 APK 的公开 release
    draft: true,
    prerelease: false,
  });
  console.log(
    `✓ 已创建 draft release ${opts.tag}（APK 上传完成后${opts.draft ? '保持 draft' : '自动发布'}）`,
  );
  return created;
}

async function publishRelease(release) {
  if (!release.draft) {
    console.log(`release ${opts.tag} 已是发布状态`);
    return release;
  }
  if (opts.draft) {
    console.log(`release ${opts.tag} 保持 draft（--draft）`);
    return release;
  }
  if (opts.dryRun) {
    console.log(`would publish ${opts.tag}`);
    return release;
  }
  requireToken();
  const updated = await requestJson('PATCH', `/releases/${release.id}`, { draft: false });
  console.log(`✓ release 已发布：${updated.html_url}`);
  return updated;
}

async function cmdApk() {
  const local = await fileInfo(opts.apkPath);
  if (!local) throw new Error(`APK 不存在：${toDisplayPath(opts.apkPath)}`);
  console.log(`本地 APK  ${humanSize(local.size)}  sha256 ${local.sha}`);
  if (opts.expectApk && local.sha !== opts.expectApk.toLowerCase()) {
    throw new Error(`APK sha256 不是期望值 ${opts.expectApk}，拒绝上传`);
  }

  const cert = readApkCert(opts.apkPath);
  const expectedCert = opts.expectCert ? normalizeCert(opts.expectCert) : null;
  if (!cert.ok) {
    console.log(`! ${cert.reason}；跳过签名自动校验（发布前请人工确认）`);
  } else if (expectedCert && cert.digest !== expectedCert) {
    throw new Error(
      `APK 签名证书不匹配：得到 ${cert.digest ?? '未知'}，期望 ${opts.expectCert}。` +
        '新签名不可覆盖旧包，传错签名会直接影响所有用户。',
    );
  } else if (cert.digest) {
    console.log(`✓ APK 签名证书 ${cert.digest.match(/.{2}/g)?.join(':')}`);
  }

  const release = await ensureApkRelease();
  const name = path.basename(opts.apkPath);
  if (!release) {
    console.log(`would upload ${toDisplayPath(opts.apkPath)} to ${opts.tag}/${name}`);
    console.log(`would ${opts.draft ? 'keep draft' : 'publish after upload'}`);
    return;
  }

  const skipped = await replaceExisting(release, name, local.sha);
  if (opts.dryRun) {
    if (!skipped) console.log(`would upload ${toDisplayPath(opts.apkPath)} to ${opts.tag}/${name}`);
    if (release.draft) console.log(`would ${opts.draft ? 'keep draft' : 'publish after upload'}`);
    return;
  }

  if (!skipped) {
    console.log(`上传 ${humanSize(local.size)} 到 ${opts.tag}/${name} …`);
    await uploadAsset(release.id, opts.apkPath, name);
    const asset = await waitForAsset(opts.tag, name, local.sha);
    console.log(`✓ ${asset.browser_download_url}`);
    console.log(`  digest ${asset.digest}`);
  }

  // 上传完重新取一次，拿到最新 draft 状态和 assets
  const refreshed = (await fetchRelease(opts.tag)) ?? release;
  const published = await publishRelease(refreshed);
  console.log(`\nrelease：${published.html_url}`);
  console.log('下一步：node scripts/write-release-meta.mjs 0.2.8 ' + toDisplayPath(opts.apkPath));
}

async function main() {
  switch (action) {
    case 'status':
      await cmdStatus();
      break;
    case 'payload':
      await cmdPayload();
      break;
    case 'sync-setup':
      await cmdSyncSetup();
      break;
    case 'apk':
      await cmdApk();
      break;
    case 'all':
      await cmdPayload();
      await cmdSyncSetup();
      await cmdApk();
      break;
    default:
      throw new Error(`未知动作：${action}（可用 status / payload / sync-setup / apk / all）`);
  }
}

try {
  await main();
} catch (error) {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
