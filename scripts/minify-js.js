const fs = require('fs').promises;
const path = require('path');
const { minify } = require('terser');

/**
 * 压缩项目根目录 dist 下的 JS 文件并覆盖原文件
 *
 * 注意：
 * 1. 默认会移除所有注释（包括 // 和 /* *\/）。
 * 2. 如果文件是 Tampermonkey / UserScript 脚本，头部 // ==UserScript== 元数据也会被移除，
 *    可能导致脚本无法被脚本管理器识别。如需保留，请把 comments 改为 /^!/ 或自定义正则。
 * 3. 压缩前建议先备份，或确保 dist 可由构建重新生成。
 *
 * @param {string} targetFileName - dist 目录下的文件名，默认 'libre tv.js'
 */
async function minifyDistJsFile(targetFileName = 'libretv.js') {
  // 防止传入带路径的参数导致越界，只取文件名
  const safeFileName = path.basename(targetFileName);
  const resolvedPath = path.join(__dirname, '..', 'dist', safeFileName);

  try {
    let rawCode = await fs.readFile(resolvedPath, 'utf8');

    // 移除 BOM（如果有）
    if (rawCode.charCodeAt(0) === 0xfeff) {
      rawCode = rawCode.slice(1);
    }

    // 简单检测是否包含 ES Module 语法（仅用于提示，不强制启用激进优化）
    const isModule = /^\s*(?:import|export)\s/m.test(rawCode);

    const result = await minify(rawCode, {
      compress: {
        passes: 2,                 // 压缩轮数，2 轮通常足够
        drop_console: false,       // 保留 console，避免改变运行时行为
        drop_debugger: true,       // 移除 debugger 语句
        dead_code: true,
        conditionals: true,
        evaluate: true,
        booleans: true,
        loops: true,
        unused: true,
        hoist_funs: true,
        hoist_vars: false,         // 保守：不提升变量声明
        if_return: true,
        join_vars: true,
        collapse_vars: true,
        reduce_vars: true,
        side_effects: true,

        // 保守配置：不按 ESM 做顶层优化，避免误伤 CommonJS 脚本
        module: false,
        toplevel: false,
      },
      mangle: {
        // 保守：不重命名顶层变量，确保外部可能依赖的顶层名称不变
        toplevel: false,

        // 保留函数名/类名，避免依赖 .name 或反射的代码出错
        keep_fnames: true,
        keep_classnames: true,
      },
      format: {
        comments: false,           // 移除所有注释
        beautify: false,           // 不美化，尽量压缩成一行
        semicolons: true,
        max_line_len: 0,           // 不因行长度限制而自动换行
      },
    });

    if (!result.code) {
      throw new Error('terser 没有返回压缩后的代码');
    }

    // 注意：模板字符串内部的真实换行无法压缩成一行，这是语法语义要求。
    // 除模板字符串等必要情况外，terser 在 beautify=false 下会输出单行。
    await fs.writeFile(resolvedPath, result.code, 'utf8');

    const originalSize = Buffer.byteLength(rawCode, 'utf8');
    const minifiedSize = Buffer.byteLength(result.code, 'utf8');
    const ratio = originalSize > 0
      ? ((1 - minifiedSize / originalSize) * 100).toFixed(1)
      : '0.0';

    console.log(`压缩成功，已覆盖原文件：${resolvedPath}`);
    console.log(`原始大小：${originalSize} 字节`);
    console.log(`压缩后大小：${minifiedSize} 字节`);
    console.log(`压缩率：${ratio}%`);

    if (isModule) {
      console.log(
        '提示：检测到可能的 ES Module 语法；当前为保守压缩（未重命名顶层变量）。'
      );
    }
  } catch (error) {
    console.error(
      `JS 压缩失败（目标：${resolvedPath}），请检查文件是否存在或语法是否正确：`,
      error
    );
    process.exitCode = 1;
  }
}

/**
 * 命令行参数说明：
 *   node scripts/minify-js.js
 *     -> 压缩 dist/libre tv.js
 *
 *   node scripts/minify-js.js "libre tv.js"
 *     -> 压缩 dist/libre tv.js（推荐加引号）
 *
 *   node scripts/minify-js.js libre tv.js
 *     -> 也会被拼接成 "libre tv.js"，兼容文件名带空格但不加引号的情况
 */
const args = process.argv.slice(2);
const inputFileName = args.length > 0 ? args.join(' ') : 'libretv.js';

minifyDistJsFile(inputFileName);