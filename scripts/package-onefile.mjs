import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const ROOT_DIR = process.cwd();
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const TARGET_FILE = 'libretv-standalone.cjs';
const TARGET_PATH = path.join(DIST_DIR, TARGET_FILE);

function packageOnefile() {
  console.log('\n=== 打包单文件产物 ===');

  if (!fs.existsSync(TARGET_PATH)) {
    throw new Error(`找不到目标文件: ${TARGET_PATH}`);
  }

  const pkgPath = path.join(ROOT_DIR, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const ver = pkg.version;

  const archiveName = `libretv-${ver}-onefile.tar.gz`;
  const archivePath = path.join(DIST_DIR, archiveName);

  // 仅将 dist/libretv-standalone.cjs 打包进 tar.gz 根目录
  execFileSync('tar', ['-czf', archivePath, '-C', DIST_DIR, TARGET_FILE], {
    stdio: 'inherit',
  });

  // 计算 SHA256 并安全追加到 dist/SHA256SUMS
  const fileBuffer = fs.readFileSync(archivePath);
  const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');
  const sumsPath = path.join(DIST_DIR, 'SHA256SUMS');

  let existingLines = [];
  if (fs.existsSync(sumsPath)) {
    existingLines = fs
      .readFileSync(sumsPath, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.endsWith(`  ${archiveName}`));
  }

  existingLines.push(`${sha256}  ${archiveName}`);
  fs.writeFileSync(sumsPath, `${existingLines.join('\n')}\n`, 'utf8');

  const sizeMB = (fileBuffer.byteLength / (1024 * 1024)).toFixed(2);
  console.log(`已生成: ${archiveName} (${sizeMB} MB)`);
  console.log(`已更新: SHA256SUMS`);
}

try {
  packageOnefile();
} catch (err) {
  console.error(`::error::${err.message}`);
  process.exit(1);
}
