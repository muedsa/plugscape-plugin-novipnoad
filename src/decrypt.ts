/**
 * `JsonDecrypt` 的 TypeScript 移植：播放器把 `JSON.decrypt()` 的结果用 RC4 加密，
 * 密钥由访问页面的 host 派生。
 *
 * 常量数组必须与 Kotlin 原文件逐项一致，不要凭记忆重写；
 * 32 位溢出用 `Math.imul` / `| 0`，16 位运算按 Kotlin 的 `and 0xffff` 处理。
 */

const PREFIX = "player.novipnoad.";

const K9 = [
  0xfaf3, 0xc56d, 0x16a2, 0x9dd5, 0xbbd9, 0x2e02, 0xbefb, 0x6f03, 0x7ee1,
] as const;

const K16 = [
  0x9e37, 0x79b9, 0x1234, 0x5678, 0x9abc, 0xdef0, 0x2468, 0x1357, 0xa5a5,
  0x5a5a, 0xf00f, 0x0ff0, 0xface, 0xcafe, 0xbeef, 0xdead,
] as const;

const PERM = [
  7, 2, 15, 4, 11, 0, 13, 6, 9, 14, 1, 8, 3, 10, 5, 12, 23, 18, 31, 20, 27, 16,
  29, 22, 25, 30, 17, 24, 19, 26, 21, 28,
] as const;

const SEED = [
  0x11, 0x6c, 0xf5, 0x47, 0xc4, 0x96, 0x15, 0x5b, 0x70, 0x61, 0xdc, 0x7e, 0xeb,
  0x69, 0x0b, 0x3b, 0x9b, 0x3d, 0xc7, 0x68, 0x63, 0x70, 0xec, 0x97, 0xc0, 0xb8,
  0x40, 0x55, 0x58, 0xba, 0xd9, 0x9e, 0xc0, 0x9d, 0x77, 0x96, 0x76, 0x1b, 0x89,
  0x7a, 0xd8, 0xb4, 0x8b, 0xa5, 0x72, 0x1a, 0x6e, 0x11, 0x72, 0x65, 0xa5, 0x48,
  0xae, 0x86, 0x3d, 0x0a, 0x2f, 0xec, 0x5b, 0x7c, 0xce, 0x09, 0xba, 0x83,
] as const;

/** 等价 JS 的 `charCodeAt(i) & 0xff`。 */
function latin1Bytes(value: string): Uint8Array {
  const out = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i += 1) {
    out[i] = value.charCodeAt(i) & 0xff;
  }
  return out;
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i) & 0xff;
  }
  return bytes;
}

/** 由 host 计算 16 位密钥哈希，与 Kotlin `JsonDecrypt.keyHash` 一致。 */
export function keyHash(key: Uint8Array): number {
  if (key.length < 17) return 999;

  let sum = 0;
  for (let i = 0; i < 17; i += 1) {
    const diff = (key[i] as number) - PREFIX.charCodeAt(i);
    sum += diff < 0 ? -diff : diff;
  }

  // FNV-1a 变体：Int 溢出回绕，与 wasm i32.mul 一致。
  let h = -2128831035 | 0;
  for (let i = 17; i < key.length; i += 1) {
    h = Math.imul(h ^ (key[i] as number), 16777619) | 0;
  }

  const hu = (h >>> 0) % 65521;
  let p = 1;
  for (let j = 0; j < 9; j += 1) {
    const t = (hu - (K9[j] as number) + 65521) % 65521;
    // p 与 t 都小于 65521，乘积小于 2^32，Number 精确。
    p = (p * t) % 65521;
  }
  return (sum + p) & 0xffff;
}

function rotl16(x: number, n: number): number {
  return ((x << n) | (x >>> (16 - n))) & 0xffff;
}

/** 用 16 轮 K16/PERM 变换把 hash 扩散成 8 字节 RC4 密钥。 */
export function deriveRc4Key(hash: number): Uint8Array {
  const s = new Array<number>(32);
  for (let i = 0; i < 32; i += 1) {
    s[i] =
      ((SEED[2 * i] as number) & 0xff) |
      (((SEED[2 * i + 1] as number) & 0xff) << 8);
  }
  const t = new Array<number>(32).fill(0);
  for (let round = 0; round < 16; round += 1) {
    const k = K16[round] as number;
    for (let j = 0; j < 16; j += 1) {
      const a = s[j] as number;
      const b = s[j + 16] as number;
      const y = (a + rotl16((b ^ k) & 0xffff, 7)) & 0xffff;
      const z = (b ^ rotl16(y, 11) ^ hash) & 0xffff;
      t[j] = y;
      t[j + 16] = z;
    }
    for (let j = 0; j < 32; j += 1) {
      s[PERM[j] as number] = t[j] as number;
    }
  }

  const out = new Uint8Array(8);
  for (let i = 0; i < 8; i += 1) {
    const mix = ((s[(i + 7) % 32] as number) >>> 8) & 0xff;
    out[i] = ((s[i] as number) ^ mix) & 0xff;
  }
  return out;
}

/** 标准 RC4，原地修改 `data`。 */
export function rc4(key: Uint8Array, data: Uint8Array): void {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) s[i] = i;

  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + (s[i] as number) + (key[i % key.length] as number)) & 0xff;
    const tmp = s[i] as number;
    s[i] = s[j] as number;
    s[j] = tmp;
  }

  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k += 1) {
    i = (i + 1) & 0xff;
    const si = s[i] as number;
    j = (j + si) & 0xff;
    const sj = s[j] as number;
    s[i] = sj;
    s[j] = si;
    data[k] = (data[k] as number) ^ (s[(si + sj) & 0xff] as number);
  }
}

/**
 * 解密播放器返回的密文：Base64 → RC4 → UTF-8。
 * `host` 传播放器页面的 `location.host`（本插件固定为 `PLAY_HOST`）。
 */
export function decryptJsonText(ciphertext: string, host: string): string {
  if (!ciphertext) throw new Error("播放地址密文为空");
  const data = decodeBase64(ciphertext);
  const key = deriveRc4Key(keyHash(latin1Bytes(host)));
  try {
    rc4(key, data);
  } finally {
    key.fill(0);
  }
  return new TextDecoder("utf-8").decode(data);
}
