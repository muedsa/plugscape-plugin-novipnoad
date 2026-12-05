import { createWriteStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { ZipArchive } from "archiver";

/** 把构建产物打成插件 ZIP：用 archiver 生成标准 ZIP（deflate 压缩），不依赖系统 zip 命令。 */

// 脚本放在 scripts/ 下，统一切到仓库根目录，下面的相对路径才与调用位置无关。
process.chdir(fileURLToPath(new URL("..", import.meta.url)));

const MANIFEST_PATH = "dist/plugin.json";
/** 安装器对单个入口文件的上限。 */
const MAX_ENTRY_BYTES = 8 * 1024 * 1024;

async function requireFile(path, message) {
  try {
    await stat(path);
  } catch {
    throw new Error(message);
  }
}

/**
 * 写入 ZIP。`files` 里同时给出包内文件名与磁盘路径，
 * 这样 `dist/plugin.json` 在包里就是 `plugin.json`。
 */
function writeZip(outputPath, files) {
  return new Promise((resolve, reject) => {
    const output = createWriteStream(outputPath);
    const archive = new ZipArchive({ zlib: { level: 9 } });

    output.on("close", resolve);
    output.on("error", reject);
    archive.on("error", reject);
    archive.on("warning", (error) => {
      // 只忽略「文件不存在」这类警告，其余视为失败。
      if (error.code !== "ENOENT") reject(error);
    });

    archive.pipe(output);
    for (const file of files) {
      archive.file(file.path, { name: file.name });
    }
    archive.finalize();
  });
}

const manifest = JSON.parse(await readFile(MANIFEST_PATH, "utf8"));
const entry = manifest.entry ?? "main.js";
const entryPath = `dist/${entry}`;

await requireFile(
  entryPath,
  `缺少构建产物 ${entryPath}，请先运行 pnpm run build`,
);

const entrySize = (await stat(entryPath)).size;
if (entrySize > MAX_ENTRY_BYTES) {
  throw new Error(`入口文件 ${entryPath} 超过安装器单文件上限 8 MiB`);
}

const files = [
  { name: "plugin.json", path: MANIFEST_PATH },
  { name: entry, path: entryPath },
  { name: "LICENSE", path: "LICENSE" },
  { name: "THIRD_PARTY_NOTICES.md", path: "THIRD_PARTY_NOTICES.md" },
];

const output = `dist/plugscape-plugin-novipnoad-${manifest.version}.zip`;
await writeZip(output, files);

const { size } = await stat(output);
console.log(
  `已生成 ${output}（${files.length} 个文件，${size} 字节，入口 ${entrySize} 字节）`,
);
