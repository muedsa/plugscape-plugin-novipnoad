import type { FingerprintParams } from "./fingerprint.ts";
import { envHash, extractFingerprint } from "./fingerprint.ts";
import { run } from "./interpreter.ts";
import { WasmModule } from "./module.ts";

export type { FingerprintParams } from "./fingerprint.ts";

/** 派生结果。 */
export interface DerivedKeys {
  ckey: string;
  vkey: string;
  /**
   * 自动提取到的浏览器指纹。
   *
   * 提取失败时 {@link deriveCkeyVkey} 会直接抛错，因此正常返回时这里不为 null；
   * 保留 null 是为了让调用方能显式处理「指纹不可用」的分支。
   */
  fingerprint: FingerprintParams | null;
}

/** 提取 `atob('...')` 里的 base64 字符串。 */
const AT0B_REGEX = /atob\s*\(\s*['"]([^'"]+)['"]/s;

/** 正常 ckey 是 40 位小写十六进制。 */
const CKEY_HEX_LENGTH = 40;
const CKEY_HEX = /^[0-9a-f]+$/;

/**
 * 从完整性检查 JS 源码派生 `ckey / vkey`。
 *
 * 流程与 Kotlin 版 `CkeyVkeyExtractor.fromJs(js).deriveKeys()` 一致：
 *  1. 从 `atob('...')` 取出内嵌 Wasm 二进制；
 *  2. 从 JS 源码推导正常浏览器的指纹（失败则抛错，不猜测）；
 *  3. 用指纹算 DJB2 hash，交给解释器执行 `run(i32)`；
 *  4. 按「保留全部 extraMagics → 逐个减少」依次尝试，返回第一个格式正常的
 *     `ckey`（40 位小写十六进制）且 `vkey` 以 `{` 开头的组合；
 *  5. 全部失败时返回第一次结果，**不伪造成功**。
 */
export function deriveCkeyVkey(js: string): DerivedKeys {
  const wasmBytes = extractWasmBytes(js);
  const fingerprint = tryExtractFingerprint(js);
  if (fingerprint === null) {
    throw new Error("未能从完整性检查脚本中提取浏览器指纹，无法派生 ckey/vkey");
  }

  // 站点会不定期往指纹串末尾追加检测段（例如 location 检测），追加段的数量
  // 只能从 JS 里推断，因此这里按「多 → 少」逐个试，避免指纹对不上时静默产出乱码。
  let first: { ckey: string; vkey: string } | null = null;
  for (let count = fingerprint.extraMagics.length; count >= 0; count--) {
    const keys = deriveWithHash(
      wasmBytes,
      envHash({
        ...fingerprint,
        extraMagics: fingerprint.extraMagics.slice(0, count),
      }),
    );
    if (first === null) first = keys;
    if (looksLikeKeys(keys)) return { ...keys, fingerprint };
  }

  if (first === null) {
    throw new Error("没有可用的指纹组合，无法派生 ckey/vkey");
  }
  return { ...first, fingerprint };
}

/** 正常输出：ckey 是 40 位小写十六进制，vkey 是 JSON 对象。 */
function looksLikeKeys(keys: { ckey: string; vkey: string }): boolean {
  return (
    keys.ckey.length === CKEY_HEX_LENGTH &&
    CKEY_HEX.test(keys.ckey) &&
    keys.vkey.startsWith("{")
  );
}

/** 用给定的 32 位 hash 执行 Wasm，并从线性内存读回 ckey / vkey。 */
function deriveWithHash(
  wasmBytes: Uint8Array,
  hash: number,
): { ckey: string; vkey: string } {
  const module = new WasmModule(wasmBytes);

  let ckey = "";
  let vkey = "";
  run(module, hash, (ckeyPtr, ckeyLen, valuePtr, valueLen) => {
    ckey = readLatin1(module.memory, ckeyPtr, ckeyLen);
    vkey = readLatin1(module.memory, valuePtr, valueLen);
  });
  return { ckey, vkey };
}

/** 提取 `atob('...')` 里的 base64 字符串。 */
function extractBase64(js: string): string {
  const match = AT0B_REGEX.exec(js);
  if (match === null) {
    throw new Error("未找到 atob('...') 调用，无法提取内嵌的 Wasm 二进制");
  }
  return match[1];
}

/**
 * 提取并解码为 Wasm 字节。
 *
 * `atob` 用宿主全局实现（Node 与插件宿主都提供）；它返回 Latin-1 字符串，
 * 逐字符 `charCodeAt(i) & 0xff` 还原字节。
 */
function extractWasmBytes(js: string): Uint8Array {
  const base64 = extractBase64(js);
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    throw new Error("内嵌 base64 解码失败，无法得到 Wasm 字节");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i) & 0xff;
  }
  return bytes;
}

/** 等价于 Kotlin 的 runCatching { JsFingerprintExtractor.extract(js) }.getOrNull()。 */
function tryExtractFingerprint(js: string): FingerprintParams | null {
  try {
    return extractFingerprint(js);
  } catch {
    return null;
  }
}

/**
 * 等价于 Kotlin 的 `String(bytes, ptr, len, Charsets.ISO_8859_1)`：
 * 逐字节还原，不做 UTF-8 解码。
 */
function readLatin1(memory: Uint8Array, start: number, length: number): string {
  if (start < 0 || length < 0 || start + length > memory.length) {
    throw new Error(`宿主回调的内存范围越界：起始 ${start}，长度 ${length}`);
  }
  let text = "";
  for (let i = 0; i < length; i++) {
    text += String.fromCharCode(memory[start + i] & 0xff);
  }
  return text;
}
