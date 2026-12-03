import type { FingerprintParams } from "./fingerprint.ts";
import {
  envHash,
  extractFingerprint,
  extractFingerprintValues,
  fnv1a32,
  isFingerprintArrayScript,
} from "./fingerprint.ts";
import { run, type StepCallback } from "./interpreter.ts";
import { WasmModule } from "./module.ts";

export type { FingerprintParams } from "./fingerprint.ts";

/** 完整性检查脚本版本：v4 用指纹字符串 + DJB2，v5 用指纹数组 + FNV + env.step。 */
export type IntegrityVariant = "v4" | "v5";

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
  variant: IntegrityVariant;
}

/** 提取 `atob('...')` 里的 base64 字符串。 */
const AT0B_REGEX = /atob\s*\(\s*['"]([^'"]+)['"]/s;

/** 正常 ckey 是 40 位小写十六进制。 */
const CKEY_HEX_LENGTH = 40;
const CKEY_HEX = /^[0-9a-f]+$/;

/**
 * 从完整性检查 JS 源码派生 `ckey / vkey`。
 *
 * 站点目前会下发两种脚本：
 *  - v4：指纹拼成字符串 → DJB2 作为种子，wasm 只导入 `env.auth`；
 *  - v5：指纹收集成数组 → FNV-1a 作为种子，wasm 导入 `env.auth` 与 `env.step`。
 *
 * 两种版本的提取失败时都直接抛错，不猜测指纹。
 */
export function deriveCkeyVkey(js: string): DerivedKeys {
  const wasmBytes = extractWasmBytes(js);
  return isFingerprintArrayScript(js)
    ? deriveV5(wasmBytes, js)
    : deriveV4(wasmBytes, js);
}

/** v4：字符串指纹 + DJB2，并按追加检测段「多 → 少」回退。 */
function deriveV4(wasmBytes: Uint8Array, js: string): DerivedKeys {
  const fingerprint = tryExtractFingerprint(js);
  if (fingerprint === null) {
    throw new Error("未能从完整性检查脚本中提取浏览器指纹，无法派生 ckey/vkey");
  }

  // 站点会不定期往指纹串末尾追加检测段（例如 location 检测），追加段的数量
  // 只能从 JS 里推断，因此这里按「多 → 少」逐个试，避免指纹对不上时静默产出乱码。
  let first: { ckey: string; vkey: string } | null = null;
  for (let count = fingerprint.extraMagics.length; count >= 0; count--) {
    const keys = deriveWithSeed(
      wasmBytes,
      envHash({
        ...fingerprint,
        extraMagics: fingerprint.extraMagics.slice(0, count),
      }),
    );
    if (first === null) first = keys;
    if (looksLikeKeys(keys)) return { ...keys, fingerprint, variant: "v4" };
  }

  if (first === null) {
    throw new Error("没有可用的指纹组合，无法派生 ckey/vkey");
  }
  return { ...first, fingerprint, variant: "v4" };
}

/**
 * v5：指纹数组 `M` → FNV-1a 种子，wasm 通过 `env.step` 逐项混入 `M`。
 *
 * `step` 与线上 JS 完全一致：
 * ```js
 * var m=M[i%M.length];
 * var s=(Math.imul(state,16777619)^m^Math.imul(i,1013904223));
 * s=(s<<7)|(s>>>25);
 * ```
 */
function deriveV5(wasmBytes: Uint8Array, js: string): DerivedKeys {
  const values = extractFingerprintValues(js);
  const fingerprint: FingerprintParams = {
    gridWidth: values[0],
    canvasOk: true,
    domOk: true,
    cssWidth: values[3],
    extraMagics: values.slice(4),
  };
  const keys = deriveWithSeed(wasmBytes, fnv1a32(values), (index, state) =>
    stepValue(values, index, state),
  );
  if (!looksLikeKeys(keys)) {
    throw new Error("完整性检查脚本（v5）派生出的 ckey/vkey 格式异常");
  }
  return { ...keys, fingerprint, variant: "v5" };
}

/** v5 的 `env.step` 实现：按 `M[i % M.length]` 混入指纹。 */
export function stepValue(
  values: readonly number[],
  index: number,
  state: number,
): number {
  const m = values[index % values.length];
  const mixed = Math.imul(state, 16777619) ^ m ^ Math.imul(index, 1013904223);
  return (mixed << 7) | (mixed >>> 25) | 0;
}

/** 正常输出：ckey 是 40 位小写十六进制，vkey 是 JSON 对象。 */
function looksLikeKeys(keys: { ckey: string; vkey: string }): boolean {
  return (
    keys.ckey.length === CKEY_HEX_LENGTH &&
    CKEY_HEX.test(keys.ckey) &&
    keys.vkey.startsWith("{")
  );
}

/** 用给定的 32 位种子执行 Wasm，并从线性内存读回 ckey / vkey。 */
function deriveWithSeed(
  wasmBytes: Uint8Array,
  seed: number,
  step?: StepCallback,
): { ckey: string; vkey: string } {
  const module = new WasmModule(wasmBytes);

  let ckey = "";
  let vkey = "";
  run(
    module,
    seed,
    (ckeyPtr, ckeyLen, valuePtr, valueLen) => {
      ckey = readLatin1(module.memory, ckeyPtr, ckeyLen);
      vkey = readLatin1(module.memory, valuePtr, valueLen);
    },
    step,
  );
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
