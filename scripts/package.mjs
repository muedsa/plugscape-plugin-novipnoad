import { readFile, stat, writeFile } from "node:fs/promises";

/** 把构建产物打成插件 ZIP。使用 ZIP 的存储（不压缩）模式，不依赖系统 zip 命令。 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const time =
    (date.getHours() << 11) |
    (date.getMinutes() << 5) |
    (date.getSeconds() >> 1);
  const day =
    ((date.getFullYear() - 1980) << 9) |
    ((date.getMonth() + 1) << 5) |
    date.getDate();
  return { time, day };
}

function u16(value) {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16LE(value, 0);
  return buffer;
}

function u32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value >>> 0, 0);
  return buffer;
}

function zip(entries) {
  const { time, day } = dosDateTime(new Date());
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const data = entry.data;
    const crc = crc32(data);
    const localHeader = Buffer.concat([
      u32(0x04034b50),
      u16(20),
      u16(0x0800),
      u16(0),
      u16(time),
      u16(day),
      u32(crc),
      u32(data.length),
      u32(data.length),
      u16(name.length),
      u16(0),
      name,
    ]);
    chunks.push(localHeader, data);

    central.push(
      Buffer.concat([
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(0x0800),
        u16(0),
        u16(time),
        u16(day),
        u32(crc),
        u32(data.length),
        u32(data.length),
        u16(name.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        name,
      ]),
    );
    offset += localHeader.length + data.length;
  }

  const centralBuffer = Buffer.concat(central);
  const end = Buffer.concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(centralBuffer.length),
    u32(offset),
    u16(0),
  ]);

  return Buffer.concat([...chunks, centralBuffer, end]);
}

const manifest = JSON.parse(await readFile("dist/plugin.json", "utf8"));
const entry = manifest.entry ?? "main.js";
const entryPath = `dist/${entry}`;

try {
  await stat(entryPath);
} catch {
  throw new Error(`缺少构建产物 ${entryPath}，请先运行 node build.mjs`);
}

const entrySize = (await stat(entryPath)).size;
if (entrySize > 8 * 1024 * 1024) {
  throw new Error(`入口文件 ${entryPath} 超过安装器单文件上限 8 MiB`);
}

const files = [
  { name: "plugin.json", data: await readFile("dist/plugin.json") },
  { name: entry, data: await readFile(entryPath) },
  { name: "LICENSE", data: await readFile("LICENSE") },
  {
    name: "THIRD_PARTY_NOTICES.md",
    data: await readFile("THIRD_PARTY_NOTICES.md"),
  },
];

const output = `dist/plugscape-plugin-novipnoad-${manifest.version}.zip`;
await writeFile(output, zip(files));
console.log(
  `已生成 ${output}（${files.length} 个文件，${(await stat(output)).size} 字节）`,
);
