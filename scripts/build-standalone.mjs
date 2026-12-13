import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';

const ROOT_DIR = process.cwd();
const STANDALONE_DIR = path.join(ROOT_DIR, '.next', 'standalone');
const STATIC_DIR = path.join(ROOT_DIR, '.next', 'static');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

function logStep(title) {
  console.log(`\n=== ${title} ===`);
}

function walkFiles(dir, predicate) {
  const results = [];
  if (!fs.existsSync(dir)) return results;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, predicate));
    } else if (entry.isFile() && predicate(entry.name, fullPath)) {
      results.push(fullPath);
    }
  }
  return results;
}

function buildStandalone() {
  logStep('构建 standalone 产物');
  execFileSync('pnpm', ['run', 'build'], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    env: {
      ...process.env,
      DOCKER_BUILD: '1',
      NEXT_TELEMETRY_DISABLED: '1',
    },
  });
}

function assemblePortablePackage() {
  logStep('组装可移植包目录');

  if (!fs.existsSync(STANDALONE_DIR)) {
    throw new Error(`.next/standalone 不存在，请先确认构建是否成功`);
  }

  // 补齐 public 与静态资源（与 Dockerfile 一致）
  if (fs.existsSync(PUBLIC_DIR)) {
    fs.cpSync(PUBLIC_DIR, path.join(STANDALONE_DIR, 'public'), {
      recursive: true,
      force: true,
    });
  }

  const standaloneNextDir = path.join(STANDALONE_DIR, '.next');
  fs.mkdirSync(standaloneNextDir, { recursive: true });
  if (fs.existsSync(STATIC_DIR)) {
    fs.cpSync(STATIC_DIR, path.join(standaloneNextDir, 'static'), {
      recursive: true,
      force: true,
    });
  }

  // 剔除平台绑定的 sharp 原生依赖，保证跨架构可用
  for (const rel of ['node_modules/sharp', 'node_modules/@img']) {
    fs.rmSync(path.join(STANDALONE_DIR, rel), { recursive: true, force: true });
  }

  // 删除 standalone 根目录可能带入的 .env* 文件并兜底校验
  const rootEntries = fs.readdirSync(STANDALONE_DIR, { withFileTypes: true });
  for (const entry of rootEntries) {
    if (entry.isFile() && entry.name.startsWith('.env')) {
      fs.rmSync(path.join(STANDALONE_DIR, entry.name), { force: true });
    }
  }

  const leftoverEnvFiles = fs
    .readdirSync(STANDALONE_DIR, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.startsWith('.env'))
    .map((e) => e.name);

  if (leftoverEnvFiles.length > 0) {
    throw new Error(
      `产物里仍有 .env 文件，拒绝发布: ${leftoverEnvFiles.join(', ')}`
    );
  }

  // 兜底校验：确保不再包含任何 .node 原生模块
  const nativeModules = walkFiles(STANDALONE_DIR, (name) =>
    name.endsWith('.node')
  );
  if (nativeModules.length > 0) {
    throw new Error(
      `产物里仍有原生模块，跨架构不可用:\n${nativeModules.join('\n')}`
    );
  }
}

async function smokeTest() {
  logStep('冒烟测试');

  const serverScript = path.join(STANDALONE_DIR, 'server.js');
  if (!fs.existsSync(serverScript)) {
    throw new Error(`找不到 ${serverScript}`);
  }

  const port = 3000;
  const hostname = '127.0.0.1';
  const url = `http://${hostname}:${port}/api/status`;
  const logs = [];

  const child = spawn(process.execPath, [serverScript], {
    cwd: STANDALONE_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      HOSTNAME: hostname,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  child.stdout.on('data', (chunk) => logs.push(chunk.toString()));
  child.stderr.on('data', (chunk) => logs.push(chunk.toString()));

  const stopChild = () => {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  };

  try {
    for (let i = 1; i <= 30; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));

      if (child.exitCode !== null) {
        throw new Error(
          `standalone 服务提前退出（exitCode=${child.exitCode}）:\n${logs.join('')}`
        );
      }

      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
        if (res.ok) {
          console.log(`启动正常（${i}s）`);
          stopChild();
          return;
        }
      } catch {
        // 服务尚未就绪，继续轮询
      }
    }

    throw new Error(`standalone 包启动失败，不发布:\n${logs.join('')}`);
  } finally {
    stopChild();
  }
}

function packageArtifacts() {
  logStep('打包');

  const pkgPath = path.join(ROOT_DIR, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const ver = pkg.version;

  fs.mkdirSync(DIST_DIR, { recursive: true });

  const archiveName = `libretv-${ver}-standalone.tar.gz`;
  const archivePath = path.join(DIST_DIR, archiveName);

  execFileSync('tar', ['-czf', archivePath, '-C', STANDALONE_DIR, '.'], {
    stdio: 'inherit',
  });

  const fileBuffer = fs.readFileSync(archivePath);
  const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');
  const sumsPath = path.join(DIST_DIR, 'SHA256SUMS');
  fs.writeFileSync(sumsPath, `${sha256}  ${archiveName}\n`, 'utf8');

  const sizeMB = (fileBuffer.byteLength / (1024 * 1024)).toFixed(2);
  console.log(`已生成: ${archiveName} (${sizeMB} MB)`);
  console.log(`已生成: SHA256SUMS`);

    // 解压到 dist/standalone 以便本地直接验证或运行
  const extractDir = path.join(DIST_DIR, 'standalone');
  fs.mkdirSync(extractDir, { recursive: true });
  execFileSync('tar', ['-zxvf', archivePath, '-C', extractDir], {
    stdio: 'inherit',
  });
  console.log(`已解压至: ${extractDir}`);
}

async function main() {
  buildStandalone();
  assemblePortablePackage();
  await smokeTest();
  packageArtifacts();
}

main().catch((err) => {
  console.error(`::error::${err.message}`);
  process.exit(1);
});
