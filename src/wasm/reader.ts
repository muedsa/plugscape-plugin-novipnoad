/**
 * LEB128 读取器，覆盖 Wasm 二进制所需的 u8 / u32 / s32 / s33 / 原始字节。
 *
 * 与 Kotlin 版 `Reader.kt` 语义一致。唯一的差别是越界读取会抛出可读的中文错误，
 * 而不是把越界读成 0 —— 否则后续字节会被错位解析成看似合法的指令流。
 */
export class Reader {
  private readonly data: Uint8Array;

  /** 当前读取位置（字节下标）。 */
  pos: number;

  constructor(data: Uint8Array, pos = 0) {
    this.data = data;
    this.pos = pos;
  }

  /** 读 1 个无符号字节。 */
  u8(): number {
    if (this.pos >= this.data.length) {
      throw new Error(`Wasm 二进制意外结束：偏移 ${this.pos} 处读取 u8 越界`);
    }
    return this.data[this.pos++] & 0xff;
  }

  /** 读无符号 LEB128；结果按 32 位回绕，与 Kotlin 的 Int 行为一致。 */
  u32(): number {
    let result = 0;
    let shift = 0;
    for (;;) {
      const b = this.u8();
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    return result | 0;
  }

  /** 读有符号 LEB128（32 位）。 */
  s32(): number {
    let result = 0;
    let shift = 0;
    let b = 0;
    do {
      b = this.u8();
      result |= (b & 0x7f) << shift;
      shift += 7;
    } while ((b & 0x80) !== 0);
    if (shift < 32 && (b & 0x40) !== 0) {
      result |= -1 << shift;
    }
    return result | 0;
  }

  /** 读有符号 LEB128（64 位），用于 i64.const 与 i64 全局初始值。 */
  s64(): bigint {
    let result = 0n;
    let shift = 0n;
    let b = 0;
    do {
      b = this.u8();
      result |= BigInt(b & 0x7f) << shift;
      shift += 7n;
    } while ((b & 0x80) !== 0);
    if (shift < 64n && (b & 0x40) !== 0) {
      result |= -1n << shift;
    }
    return BigInt.asIntN(64, result);
  }

  /**
   * 读有符号 LEB128，最多 33 位（blocktype 的编码）。
   *
   * 实际取值只有两类：单字节的负值（0x40 / 0x7f…）和小整数类型索引，
   * 都不会超过 4 字节，因此 shift 不会溢出。
   */
  s33(): number {
    let result = 0;
    let shift = 0;
    let b = 0;
    do {
      b = this.u8();
      result |= (b & 0x7f) << shift;
      shift += 7;
    } while ((b & 0x80) !== 0);
    if (shift < 32 && (b & 0x40) !== 0) {
      result |= -1 << shift;
    }
    return result | 0;
  }

  /** 读取 n 个原始字节（返回副本）。 */
  bytes(n: number): Uint8Array {
    const end = this.pos + n;
    if (n < 0 || end > this.data.length) {
      throw new Error(
        `Wasm 二进制意外结束：偏移 ${this.pos} 处读取 ${n} 字节越界`,
      );
    }
    const out = this.data.slice(this.pos, end);
    this.pos = end;
    return out;
  }

  /** 是否已读到末尾。 */
  eof(): boolean {
    return this.pos >= this.data.length;
  }
}
