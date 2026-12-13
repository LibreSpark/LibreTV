import gulp from "gulp";
import esbuild from "esbuild";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";

const INPUT_DIR = path.resolve("dist/standalone");
const OUTPUT_FILE = path.resolve("dist/libretv-standalone.cjs");

async function bundle() {
  const serverFile = path.join(INPUT_DIR, "server.js");

  if (!fs.existsSync(serverFile)) {
    throw new Error(`找不到文件：${serverFile}`);
  }

  console.log("正在压缩 standalone 目录...");

  const archive = path.join(
    os.tmpdir(),
    `libretv-${process.pid}.tar.gz`
  );

  execFileSync("tar", [
    "-czf", archive,
    "-C", INPUT_DIR,
    "."
  ]);

  const payload = fs.readFileSync(archive).toString("base64");
  fs.rmSync(archive, { force: true });

  const bootstrap = `
    import fs from "node:fs";
    import os from "node:os";
    import path from "node:path";
    import crypto from "node:crypto";
    import { spawn } from "node:child_process";

    const payload = __STANDALONE_PAYLOAD__;

    const hash = crypto
      .createHash("sha256")
      .update(payload)
      .digest("hex")
      .slice(0, 16);

    const runtimeDir = path.join(
      os.tmpdir(),
      "libretv-standalone-" + hash
    );

    const serverFile = path.join(runtimeDir, "server.js");

    function startServer() {
      const child = spawn(
        process.execPath,
        [serverFile],
        {
          cwd: runtimeDir,
          env: {
            ...process.env,
            NODE_ENV: "production"
          },
          stdio: "inherit"
        }
      );

      child.on("error", error => {
        console.error("启动失败：", error);
        process.exit(1);
      });

      child.on("exit", (code, signal) => {
        if (signal) {
          process.kill(process.pid, signal);
        } else {
          process.exit(code ?? 0);
        }
      });
    }

    function extract() {
      if (fs.existsSync(serverFile)) {
        startServer();
        return;
      }

      fs.mkdirSync(runtimeDir, { recursive: true });

      const archive = path.join(
        os.tmpdir(),
        "libretv-" + hash + ".tar.gz"
      );

      fs.writeFileSync(
        archive,
        Buffer.from(payload, "base64")
      );

      const child = spawn(
        "tar",
        ["-xzf", archive, "-C", runtimeDir],
        { stdio: "inherit" }
      );

      child.on("error", error => {
        console.error("解压失败：", error);
        process.exit(1);
      });

      child.on("exit", code => {
        fs.rmSync(archive, { force: true });

        if (code !== 0) {
          console.error("解压失败，退出码：", code);
          process.exit(code || 1);
          return;
        }

        startServer();
      });
    }

    extract();
  `;

  fs.mkdirSync(path.dirname(OUTPUT_FILE), {
    recursive: true
  });

  await esbuild.build({
    stdin: {
      contents: bootstrap,
      resolveDir: process.cwd(),
      sourcefile: "standalone-bootstrap.js",
      loader: "js"
    },
    outfile: OUTPUT_FILE,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node18",
    minify: true,
    define: {
      __STANDALONE_PAYLOAD__: JSON.stringify(payload)
    },
    legalComments: "none"
  });

  console.log("构建成功！");
  console.log("输出文件：", OUTPUT_FILE);
}

export const standalone = gulp.series(bundle);

export default standalone;