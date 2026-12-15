import { Reader } from "./reader.ts";

/** 值类型编码（与 Wasm 规范一致）。 */
export const I32 = 0x7f;
export const I64 = 0x7e;
export const F32 = 0x7d;
export const F64 = 0x7c;

/** 固定 1 页线性内存，与 Kotlin 版一致。 */
const MEMORY_SIZE = 65536;
/** 0x40 的 s33 编码：空 blocktype。 */
const EMPTY_BLOCK = -64;
/** 函数类型定义的 form 字节。 */
const FUNC_FORM = 0x60;
/** 约定入口导出名。 */
const RUN_EXPORT = "run";

/** 函数签名。当前引擎只走通 i32 子集，因此两个数组里只应出现 {@link I32}。 */
export class FuncType {
  readonly params: number[];
  readonly results: number[];

  constructor(params: number[], results: number[]) {
    this.params = params;
    this.results = results;
  }

  get paramCount(): number {
    return this.params.length;
  }

  get resultCount(): number {
    return this.results.length;
  }
}

/** 值类型的人类可读名字，用于错误消息。 */
export function valTypeName(valType: number): string {
  if (valType === I32) return "i32";
  if (valType === I64) return "i64";
  if (valType === F32) return "f32";
  if (valType === F64) return "f64";
  return `0x${valType.toString(16)}`;
}

/**
 * 最小可用的 WebAssembly 模块解析器。
 *
 * 解析的段：
 *  - Type     (1)  函数签名，`call` 的实参个数与 `call_indirect` 的类型比较都依赖它
 *  - Import   (2)
 *  - Function (3)  每个定义函数的签名索引
 *  - Table    (4)  间接调用表（`call_indirect`）
 *  - Export   (7)
 *  - Element  (9)  给间接调用表填函数索引
 *  - Code     (10)
 *  - Data     (11)
 *
 * 其他段按长度跳过。
 */
export class WasmModule {
  /** 线性内存，初始 1 页（65536 字节）；支持 `memory.grow`。 */
  memory: Uint8Array;
  /** 每个定义函数的 body（不含 local 声明）。 */
  readonly bodies: Uint8Array[] = [];
  /** 每个函数额外声明的 local 数量。 */
  readonly extraLocalsCount: number[] = [];
  /** 每个函数体的额外局部变量类型（按声明展开，用于 i64 局部变量零初始化）。 */
  readonly extraLocalTypes: number[][] = [];
  /** Type 段。 */
  readonly types: FuncType[] = [];
  /** 导出名 -> 函数索引。 */
  readonly exports: Map<string, number> = new Map();
  /** 间接调用表；值为函数索引，-1 表示未初始化（null）。 */
  table: number[] = [];
  /** 全局变量（仅 i32），初值取自 Global 段。 */
  readonly globals: number[] = [];

  /** 函数索引（导入函数在前）-> Type 段下标。 */
  private readonly funcTypeIndices: number[] = [];

  /** 导入函数个数。 */
  numImportedFuncs = 0;
  /** 导出 `run` 的函数索引，找不到为 -1。 */
  runFuncIdx = -1;
  /** Start 段指定的初始化函数索引；没有则为 -1。v6 的 wasm 会在 start 里改写全局变量。 */
  startFuncIdx = -1;

  constructor(input: Uint8Array) {
    this.memory = new Uint8Array(MEMORY_SIZE);

    const r = new Reader(input);
    const magicOk =
      r.u8() === 0x00 && r.u8() === 0x61 && r.u8() === 0x73 && r.u8() === 0x6d;
    if (!magicOk) throw new Error("不是合法的 Wasm 魔数");
    const versionOk =
      r.u8() === 0x01 && r.u8() === 0x00 && r.u8() === 0x00 && r.u8() === 0x00;
    if (!versionOk) throw new Error("不支持的 Wasm 版本");

    while (!r.eof()) {
      const id = r.u8();
      const size = r.u32();
      const start = r.pos;
      switch (id) {
        case 1:
          this.parseTypes(r);
          break;
        case 2:
          this.parseImport(r);
          break;
        case 3:
          this.parseFunctions(r);
          break;
        case 4:
          this.parseTable(r);
          break;
        case 6:
          this.parseGlobals(r);
          break;
        case 7:
          this.parseExport(r);
          break;
        case 8:
          this.startFuncIdx = r.u32();
          break;
        case 9:
          this.parseElement(r);
          break;
        case 10:
          this.parseCode(r);
          break;
        case 11:
          this.parseData(r);
          break;
        default:
          // 其他段（memory / global / start / element / custom …）按长度跳过
          break;
      }
      r.pos = start + size;
    }
  }

  /** 函数索引 -> 函数体下标（导入函数在前，因此要减去导入个数）。 */
  codeIndexOf(funcIdx: number): number {
    return funcIdx - this.numImportedFuncs;
  }

  /** 函数索引 -> 签名；索引非法时返回 null。 */
  funcType(funcIdx: number): FuncType | null {
    const typeIdx = this.funcTypeIndices[funcIdx];
    if (typeIdx === undefined) return null;
    return this.types[typeIdx] ?? null;
  }

  /** 读取间接调用表的第 `index` 项；越界或未初始化（null）时返回 null。 */
  tableEntry(index: number): number | null {
    if (index < 0 || index >= this.table.length) return null;
    const value = this.table[index];
    return value < 0 ? null : value;
  }

  /** 导出函数索引，找不到返回 null。 */
  exportFunc(name: string): number | null {
    return this.exports.get(name) ?? null;
  }

  /**
   * 把 blocktype 解析成「分支目标需要携带的结果个数」。
   *
   * 0x40 表示无结果；valtype 表示 1 个结果；非负值是类型索引（多值提案）。
   * 当前仅支持 i32 结果，且拒绝带参数的块。
   */
  blockArity(blockType: number): number {
    if (blockType === EMPTY_BLOCK) return 0;
    if (blockType < 0) {
      // s33 解出来的负值就是 valtype 字节的补码（0x7f -> -1），还原后再比较
      this.requireI32(blockType & 0x7f, "块的返回类型");
      return 1;
    }
    const type = this.types[blockType];
    if (type === undefined) {
      throw new Error(`非法 blocktype 类型索引 #${blockType}`);
    }
    if (type.paramCount !== 0) {
      throw new Error(
        `暂不支持带参数的块（type #${blockType}，${type.paramCount} 个参数）`,
      );
    }
    if (type.resultCount > 1) {
      throw new Error(
        `暂不支持多返回值块（type #${blockType}，${type.resultCount} 个结果）`,
      );
    }
    if (type.resultCount === 1) {
      this.requireI32(type.results[0], "块的返回类型");
    }
    return type.resultCount;
  }

  /** 断言值类型是 i32，否则抛出带位置说明的错误。 */
  requireI32(valType: number, what: string): void {
    if (valType !== I32 && valType !== I64) {
      throw new Error(
        `${what} 为 ${valTypeName(valType)}，当前引擎仅支持 i32/i64`,
      );
    }
  }

  private parseTypes(r: Reader): void {
    const count = r.u32();
    for (let i = 0; i < count; i++) {
      const form = r.u8();
      if (form !== FUNC_FORM) {
        throw new Error(`不支持的类型定义 0x${form.toString(16)}`);
      }
      const params: number[] = [];
      const paramCount = r.u32();
      for (let j = 0; j < paramCount; j++) params.push(r.u8());
      const results: number[] = [];
      const resultCount = r.u32();
      for (let j = 0; j < resultCount; j++) results.push(r.u8());
      this.types.push(new FuncType(params, results));
    }
  }

  private parseImport(r: Reader): void {
    const count = r.u32();
    for (let i = 0; i < count; i++) {
      const moduleLength = r.u32();
      r.bytes(moduleLength); // module
      const nameLength = r.u32();
      r.bytes(nameLength); // name
      const kind = r.u8();
      switch (kind) {
        case 0: // func
          this.funcTypeIndices.push(r.u32());
          this.numImportedFuncs++;
          break;
        case 1: // table
          this.readTableType(r);
          break;
        case 2: // memory
          this.skipLimits(r);
          break;
        case 3: // global
          r.u8();
          r.u8();
          break;
        default:
          throw new Error(`不支持的导入种类 ${kind}`);
      }
    }
  }

  private parseFunctions(r: Reader): void {
    const count = r.u32();
    for (let i = 0; i < count; i++) this.funcTypeIndices.push(r.u32());
  }

  private parseTable(r: Reader): void {
    const count = r.u32();
    for (let i = 0; i < count; i++) this.readTableType(r);
  }

  /** 全局段：支持 i32 / i64 全局，初值为 `const; end`。 */
  private parseGlobals(r: Reader): void {
    const count = r.u32();
    for (let i = 0; i < count; i++) {
      const valueType = r.u8();
      this.requireI32(valueType, "全局变量类型");
      r.u8(); // mutability
      const op = r.u8();
      let value: number;
      if (valueType === I64) {
        if (op !== 0x42) {
          throw new Error(`不支持的全局变量初始表达式 0x${op.toString(16)}`);
        }
        value = r.s64() as unknown as number;
      } else {
        if (op !== 0x41) {
          throw new Error(`不支持的全局变量初始表达式 0x${op.toString(16)}`);
        }
        value = r.s32();
      }
      if (r.u8() !== 0x0b) throw new Error("全局变量初始表达式缺少 end");
      this.globals.push(value);
    }
  }

  /** 读取表定义（元素类型 funcref + limits），并按最小长度分配间接调用表。 */
  private readTableType(r: Reader): void {
    const elemType = r.u8();
    if (elemType !== 0x70) {
      throw new Error(`不支持的表的元素类型 0x${elemType.toString(16)}`);
    }
    const flags = r.u8();
    const min = r.u32();
    if ((flags & 1) !== 0) r.u32(); // max
    this.table = new Array<number>(min).fill(-1);
  }

  private parseElement(r: Reader): void {
    const count = r.u32();
    for (let i = 0; i < count; i++) {
      const flags = r.u32();
      switch (flags) {
        case 0: {
          const offset = this.readOffsetExpr(r);
          this.writeTable(offset, this.readFuncIndices(r));
          break;
        }
        case 2: {
          const tableIdx = r.u32();
          if (tableIdx !== 0) {
            throw new Error(`不支持的间接调用表索引 #${tableIdx}`);
          }
          const offset = this.readOffsetExpr(r);
          const elemKind = r.u8();
          if (elemKind !== 0) {
            throw new Error(`不支持的 element 种类 0x${elemKind.toString(16)}`);
          }
          this.writeTable(offset, this.readFuncIndices(r));
          break;
        }
        default:
          throw new Error(`不支持的 element 段标志 ${flags}`);
      }
    }
  }

  /** 读取 `i32.const N; end` 形式的表偏移表达式。 */
  private readOffsetExpr(r: Reader): number {
    const op = r.u8();
    if (op !== 0x41) {
      throw new Error(`不支持的 table 偏移表达式 0x${op.toString(16)}`);
    }
    const offset = r.s32();
    if (r.u8() !== 0x0b) {
      throw new Error("table 偏移表达式缺少 end");
    }
    return offset;
  }

  private readFuncIndices(r: Reader): number[] {
    const count = r.u32();
    const funcs: number[] = [];
    for (let i = 0; i < count; i++) funcs.push(r.u32());
    return funcs;
  }

  private writeTable(offset: number, funcs: number[]): void {
    if (offset < 0 || offset + funcs.length > this.table.length) {
      throw new Error(
        `element 段写入越界：偏移 ${offset}，长度 ${funcs.length}`,
      );
    }
    for (let i = 0; i < funcs.length; i++) {
      this.table[offset + i] = funcs[i];
    }
  }

  private parseExport(r: Reader): void {
    const count = r.u32();
    for (let i = 0; i < count; i++) {
      const nameLength = r.u32();
      const name = latin1(r.bytes(nameLength));
      const kind = r.u8();
      const index = r.u32();
      if (kind === 0) {
        this.exports.set(name, index);
        if (name === RUN_EXPORT) this.runFuncIdx = index;
      }
    }
  }

  private parseCode(r: Reader): void {
    const count = r.u32();
    for (let i = 0; i < count; i++) {
      const bodySize = r.u32();
      const bodyStart = r.pos;

      const localDecl = r.u32();
      let extra = 0;
      const localTypes: number[] = [];
      for (let j = 0; j < localDecl; j++) {
        const n = r.u32();
        const valType = r.u8();
        extra += n;
        for (let k = 0; k < n; k++) localTypes.push(valType);
      }

      const codeLen = bodyStart + bodySize - r.pos;
      this.bodies.push(r.bytes(codeLen));
      this.extraLocalsCount.push(extra);
      this.extraLocalTypes.push(localTypes);
    }
  }

  private parseData(r: Reader): void {
    const count = r.u32();
    for (let i = 0; i < count; i++) {
      const flags = r.u32();
      switch (flags) {
        case 0: {
          r.u8(); // 0x41
          const offset = r.s32();
          r.u8(); // 0x0B
          const length = r.u32();
          this.writeMemory(offset, r.bytes(length));
          break;
        }
        case 1: {
          // passive，本任务用不到
          const length = r.u32();
          r.bytes(length);
          break;
        }
        case 2: {
          r.u32();
          r.u8();
          const offset = r.s32();
          r.u8();
          const length = r.u32();
          this.writeMemory(offset, r.bytes(length));
          break;
        }
        default:
          // 与 Kotlin 一致：未知标志不解析，随后由外层跳到段尾
          break;
      }
    }
  }

  /** 把数据段写入线性内存，越界时抛出可读错误（对应 Kotlin 的 arraycopy 越界）。 */
  private writeMemory(offset: number, data: Uint8Array): void {
    if (offset < 0 || offset + data.length > this.memory.length) {
      throw new Error(`数据段写入越界：偏移 ${offset}，长度 ${data.length}`);
    }
    this.memory.set(data, offset);
  }

  /** limits 编码：flag 的最低位表示是否带 max。 */
  private skipLimits(r: Reader): void {
    const flags = r.u8();
    r.u32(); // min
    if ((flags & 1) !== 0) r.u32(); // max
  }
}

/** 逐字节还原 Latin-1 字符串（导出名只含 ASCII，与 Kotlin 的默认解码等价）。 */
function latin1(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i++) {
    text += String.fromCharCode(bytes[i] & 0xff);
  }
  return text;
}
