#!/usr/bin/env node
/* eslint-disable no-console */
'use strict';

/**
 * 将 .env 加载逻辑注入到 dist/libretv-standalone.cjs，
 * 使该 standalone 脚本启动时自动读取同目录（dist/）下的 .env 文件。
 *
 * 用法:
 *   node scripts/inject-env.cjs
 *   node scripts/inject-env.cjs <path-to-libretv-standalone.cjs>
 */

const fs = require('node:fs');
const path = require('node:path');

const START_MARKER = '/*__LIBRETV_ENV_INJECTED_START__*/';
const END_MARKER = '/*__LIBRETV_ENV_INJECTED_END__*/';

const defaultTarget = path.resolve(
  __dirname,
  '..',
  'dist',
  'libretv-standalone.cjs'
);

const target = path.resolve(process.argv[2] || defaultTarget);

if (!fs.existsSync(target)) {
  console.error(`[inject-env] 目标文件不存在: ${target}`);
  process.exit(1);
}

function buildInjection() {
  return `${START_MARKER}
(function () {
  try {
    var __fs = require("node:fs");
    var __path = require("node:path");
    var __debug = !!process.env.LIBRETV_ENV_DEBUG;
    var __dirs = [];
    try { if (typeof __dirname === "string" && __dirname) __dirs.push(__dirname); } catch (e) {}
    if (process.pkg && process.execPath) __dirs.push(__path.dirname(process.execPath));
    if (process.argv && process.argv[1]) __dirs.push(__path.dirname(process.argv[1]));
    try { __dirs.push(process.cwd()); } catch (e) {}
    var __loadedFrom = null;
    for (var __i = 0; __i < __dirs.length; __i++) {
      var __envPath = __path.join(__dirs[__i], ".env");
      if (__fs.existsSync(__envPath)) {
        __loadedFrom = __envPath;
        var __lines = __fs.readFileSync(__envPath, "utf8").split("\\n");
        for (var __j = 0; __j < __lines.length; __j++) {
          var __line = __lines[__j].replace(/^\\uFEFF/, "").trim();
          if (!__line || __line.charAt(0) === "#") continue;
          var __eq = __line.indexOf("=");
          if (__eq === -1) continue;
          var __key = __line.slice(0, __eq).trim();
          var __val = __line.slice(__eq + 1).trim();
          if (__key.indexOf("export ") === 0) __key = __key.slice(7).trim();

          // 处理引号包裹的值
          if (__val.length >= 2) {
            var __q = __val.charAt(0);
            if ((__q === '"' || __q === "'") && __val.charAt(__val.length - 1) === __q) {
              __val = __val.slice(1, -1);
              if (__q === '"') {
                // 双引号值：反转义 \\" 和 \\\\ （JSON 值必需）
                var __out = "";
                for (var __k = 0; __k < __val.length; __k++) {
                  var __c = __val.charAt(__k);
                  if (__c === "\\\\" && __k + 1 < __val.length) {
                    var __n = __val.charAt(__k + 1);
                    if (__n === '"') { __out += '"'; __k++; continue; }
                    if (__n === "\\\\") { __out += "\\\\"; __k++; continue; }
                  }
                  __out += __c;
                }
                __val = __out;
              }
            }
          } else if (__val.charAt(0) !== "{" && __val.charAt(0) !== "[") {
            // 未加引号且非 JSON：剥离行尾 # 注释
            var __h = __val.indexOf(" #");
            if (__h === -1) __h = __val.indexOf("\\t#");
            if (__h !== -1) __val = __val.slice(0, __h).trim();
          }

          if (__key && !Object.prototype.hasOwnProperty.call(process.env, __key)) {
            process.env[__key] = __val;
            if (__debug) console.error("[inject-env] set " + __key + " from " + __envPath);
          }
        }
        break;
      }
    }
    if (__debug) {
      if (__loadedFrom) console.error("[inject-env] .env loaded: " + __loadedFrom);
      else console.error("[inject-env] no .env found in: " + __dirs.join(", "));
      ["DEFAULT_SOURCES", "DEFAULT_LIVE_SOURCES"].forEach(function (k) {
        if (!process.env[k]) return;
        try { JSON.parse(process.env[k]); }
        catch (e) {
          console.error("[inject-env] WARN: " + k + " 不是合法 JSON -> " + e.message);
          console.error("           值预览: " + String(process.env[k]).slice(0, 160));
        }
      });
    }
  } catch (e) {
    if (process.env.LIBRETV_ENV_DEBUG) console.error("[inject-env] error:", e);
  }
})();
${END_MARKER}
`;
}

let content = fs.readFileSync(target, 'utf8');

// 幂等：先移除旧注入块
const prevStart = content.indexOf(START_MARKER);
const prevEnd = content.indexOf(END_MARKER);
if (prevStart !== -1 && prevEnd !== -1 && prevEnd > prevStart) {
  content = content.slice(0, prevStart) + content.slice(prevEnd + END_MARKER.length);
}

// 保留 shebang
let shebang = '';
if (content.startsWith('#!')) {
  const nl = content.indexOf('\n');
  if (nl === -1) { shebang = content; content = ''; }
  else { shebang = content.slice(0, nl + 1); content = content.slice(nl + 1); }
}

// 保留 "use strict"
let strictDirective = '';
const strictMatch = content.match(/^\s*(['"])use strict\1\s*;?/);
if (strictMatch) { strictDirective = strictMatch[0]; content = content.slice(strictDirective.length); }

const output = shebang + strictDirective + buildInjection() + content;
fs.writeFileSync(target, output, 'utf8');
console.log(`[inject-env] 已注入 .env 加载逻辑 -> ${target}`);