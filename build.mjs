import { spawn } from 'node:child_process';
import process from 'node:process';

const STEPS = [
  {
    name: '构建 Standalone 产物',
    cmd: 'node',
    args: ['scripts/build-standalone.mjs'],
  },
  {
    name: '执行 Gulp Standalone 任务',
    cmd: 'gulp',
    args: ['--gulpfile', 'gulpfile.mjs', 'standalone'],
  },
  {
    name: '注入环境变量',
    cmd: 'node',
    args: ['scripts/inject-env.cjs'],
  },
  {
    name: '压缩单文件产物',
    cmd: 'node',
    args: ['scripts/minify-js.js'],
  },
  {
    name: '打包单文件产物',
    cmd: 'node',
    args: ['scripts/package-onefile.mjs'],
  },
];

const c = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  gray: '\x1b[90m',
};

function formatDuration(ms) {
  if (ms < 1000) return `${ms}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(2)}s`;
  const mins = Math.floor(seconds / 60);
  const rem = (seconds % 60).toFixed(1);
  return `${mins}m ${rem}s`;
}

function formatCmd(cmd, args) {
  return [cmd, ...args].join(' ');
}

function runCommand(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });

    child.on('error', (err) => {
      reject(err);
    });

    child.on('exit', (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        const reason = signal ? `收到信号 ${signal}` : `退出码 ${code}`;
        reject(new Error(`命令执行失败（${reason}）`));
      }
    });
  });
}

async function main() {
  const total = STEPS.length;
  const pipelineStart = Date.now();
  const records = [];

  console.log('');
  console.log(`${c.bold}${c.cyan}============================================================${c.reset}`);
  console.log(`${c.bold}${c.cyan}  构建流水线启动${c.reset} ${c.dim}(共 ${total} 个步骤)${c.reset}`);
  console.log(`${c.bold}${c.cyan}============================================================${c.reset}`);

  for (let i = 0; i < total; i++) {
    const step = STEPS[i];
    const indexLabel = `[${i + 1}/${total}]`;
    const cmdText = formatCmd(step.cmd, step.args);

    console.log('');
    console.log(
      `${c.bold}${c.cyan}${indexLabel}${c.reset} ${c.bold}${step.name}${c.reset}`
    );
    console.log(`${c.gray}  $ ${cmdText}${c.reset}`);
    console.log(`${c.dim}  ----------------------------------------------------------${c.reset}`);

    const stepStart = Date.now();
    try {
      await runCommand(step.cmd, step.args);
      const elapsed = Date.now() - stepStart;
      records.push({ name: step.name, duration: elapsed, ok: true });

      console.log(`${c.dim}  ----------------------------------------------------------${c.reset}`);
      console.log(
        `  ${c.green}${c.bold}✓ 完成${c.reset} ${c.dim}${step.name}${c.reset} ${c.yellow}(耗时 ${formatDuration(elapsed)})${c.reset}`
      );
    } catch (err) {
      const elapsed = Date.now() - stepStart;
      records.push({ name: step.name, duration: elapsed, ok: false });

      console.log(`${c.dim}  ----------------------------------------------------------${c.reset}`);
      console.log(
        `  ${c.red}${c.bold}✗ 失败${c.reset} ${c.bold}${step.name}${c.reset} ${c.yellow}(耗时 ${formatDuration(elapsed)})${c.reset}`
      );
      console.log(`  ${c.red}${err.message}${c.reset}`);

      const totalElapsed = Date.now() - pipelineStart;
      printSummary(records, totalElapsed, false);
      process.exitCode = 1;
      return;
    }
  }

  const totalElapsed = Date.now() - pipelineStart;
  printSummary(records, totalElapsed, true);
}

function printSummary(records, totalElapsed, success) {
  console.log('');
  console.log(`${c.bold}------------------------------------------------------------${c.reset}`);
  console.log(`${c.bold}构建汇总${c.reset}`);
  console.log(`${c.bold}------------------------------------------------------------${c.reset}`);

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const icon = r.ok ? `${c.green}✓${c.reset}` : `${c.red}✗${c.reset}`;
    const status = r.ok ? `${c.green}成功${c.reset}` : `${c.red}失败${c.reset}`;
    console.log(
      `  ${icon} ${i + 1}. ${r.name} — ${status} ${c.gray}(${formatDuration(r.duration)})${c.reset}`
    );
  }

  console.log(`${c.bold}------------------------------------------------------------${c.reset}`);
  if (success) {
    console.log(
      `${c.green}${c.bold}全部构建步骤已完成！${c.reset} ${c.yellow}总耗时 ${formatDuration(totalElapsed)}${c.reset}`
    );
  } else {
    console.log(
      `${c.red}${c.bold}构建已中止！${c.reset} ${c.yellow}累计耗时 ${formatDuration(totalElapsed)}${c.reset}`
    );
  }
  console.log('');
}

main().catch((err) => {
  console.error(`${c.red}${c.bold}未捕获异常:${c.reset}`, err);
  process.exitCode = 1;
});
