import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// 脚本放在 scripts/ 下，统一切到仓库根目录，下面的相对路径才与调用位置无关。
process.chdir(fileURLToPath(new URL("..", import.meta.url)));

const BUNDLE = "dist/main.js";

/** 通过 esbuild 命令行构建；避免在受限环境中使用会开启管道的 JS API。 */
function runEsbuild() {
  const cli = fileURLToPath(
    new URL("../node_modules/esbuild/bin/esbuild", import.meta.url),
  );
  const args = [
    cli,
    "src/index.ts",
    "--bundle",
    "--platform=browser",
    "--format=esm",
    "--target=es2020",
    "--charset=utf8",
    "--external:@plugscape/sdk",
    "--legal-comments=none",
    `--outfile=${BUNDLE}`,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      stdio: "inherit",
      windowsHide: true,
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`esbuild 退出码 ${code}`));
    });
  });
}

await runEsbuild();
await mkdir("dist", { recursive: true });

await Promise.all([
  copyFile("plugin.json", "dist/plugin.json"),
  copyFile("LICENSE", "dist/LICENSE"),
  copyFile("THIRD_PARTY_NOTICES.md", "dist/THIRD_PARTY_NOTICES.md"),
]);

if (!existsSync(BUNDLE)) {
  throw new Error(`缺少构建产物 ${BUNDLE}`);
}

const manifest = JSON.parse(await readFile("dist/plugin.json", "utf8"));
const entry = manifest.entry ?? "main.js";
if (!existsSync(`dist/${entry}`)) {
  throw new Error(`清单入口 dist/${entry} 不存在`);
}

const size = (await readFile(BUNDLE)).byteLength;
console.log(`已构建 ${BUNDLE}（${size} 字节），插件版本 ${manifest.version}`);
