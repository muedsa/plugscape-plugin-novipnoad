import type { WasmModule } from "./module.ts";
import { Reader } from "./reader.ts";

/** 宿主导入函数回调：参数为内存中的 (ckeyPtr, ckeyLen, vkeyPtr, vkeyLen)。 */
export type HostCallback = (
  ckeyPtr: number,
  ckeyLen: number,
  vkeyPtr: number,
  vkeyLen: number,
) => void;

/** 触发 Wasm 规范中的 trap：必须立即终止执行（除零、越界、unreachable 等）。 */
export class WasmTrapError extends Error {
  constructor(message: string) {
    super(`wasm trap: ${message}`);
    this.name = "WasmTrapError";
  }
}

/** 与 Kotlin 版一致的调用深度上限。 */
const MAX_CALL_DEPTH = 512;
/**
 * 单次顶层调用的指令步数上限（嵌套函数调用共享同一个计数）。
 *
 * 站点可能下发异常 wasm（例如死循环），宿主单次调用默认 30 秒会被卡住；
 * 线上真实脚本只需几毫秒（约数万步），50M 步远高于正常用量，不会误杀。
 */
const MAX_STEPS = 50_000_000;
/** env.auth(i32,i32,i32,i32) 的参数个数。 */
const HOST_PARAM_COUNT = 4;

const FRAME_BLOCK = 0;
const FRAME_LOOP = 1;
const FRAME_IF = 2;
const FRAME_FUNCTION = 3;

/** 运行时控制帧。三个索引均指向指令数组下标。 */
interface Frame {
  kind: number;
  startIdx: number;
  elseIdx: number;
  endIdx: number;
  /** 该块分支目标需要携带的结果个数。 */
  arity: number;
  /** 进入该块时的操作数栈高度。 */
  height: number;
}

/** 解码后的函数体：三条平行数组，避免每条指令一个对象。 */
interface DecodedBody {
  ops: number[];
  imms: number[];
  arities: number[];
}

/**
 * 覆盖 i32 子集 + 结构化控制流的迷你解释器。
 *
 * 已支持的指令：
 *  - 常量 / 局部变量：`i32.const`、`local.get`、`local.set`、`local.tee`
 *  - 栈操作：`drop`、`select`
 *  - 控制流：`block` / `loop` / `if` / `else` / `end` / `br` / `br_if` / `return` / `call`、
 *    `nop`、`unreachable`；块可带 0 或 1 个 i32 结果，`br` 会按目标块的元数搬运栈值
 *  - i32 全部数值指令：clz / ctz / popcnt / add / sub / mul / div_s / div_u / rem_s / rem_u /
 *    and / or / xor / shl / shr_s / shr_u / rotl / rotr、eqz 与全部有符号/无符号比较
 *  - i32.extend8_s、i32.extend16_s
 *  - i32.load8_u、i32.store8
 *
 * 尚未支持：i64 / f32 / f64、32 位以上访存、`br_table`、`call_indirect`、
 * `memory.size` / `memory.grow`、引用类型指令。遇到时会抛出带指令名的异常。
 *
 * 语义严格按规范实现，包括除零 / 溢出 / 越界 / unreachable 的 trap。
 */
export class MiniInterpreter {
  private readonly module: WasmModule;
  private readonly host: HostCallback;
  /** 本次顶层调用的步数上限，测试可传更小的值。 */
  private readonly maxSteps: number;
  /** 本次顶层调用已执行的指令步数（嵌套函数调用共享）。 */
  private steps = 0;

  constructor(module: WasmModule, host: HostCallback, maxSteps = MAX_STEPS) {
    this.module = module;
    this.host = host;
    this.maxSteps = maxSteps;
  }

  /** 入口：调用函数索引 funcIdx，参数为 arg0，结果由 host 回调读取内存得到。 */
  run(funcIdx: number, arg0: number): void {
    this.invoke(funcIdx, [arg0]);
  }

  /** 按函数索引调用（供测试与调试），返回 0 或 1 个 i32 结果。 */
  invoke(funcIdx: number, args: number[]): number[] {
    const bodyIdx = this.module.codeIndexOf(funcIdx);
    if (bodyIdx < 0 || bodyIdx >= this.module.bodies.length) {
      throw new Error(`函数索引越界: #${funcIdx}`);
    }
    const type = this.module.funcType(funcIdx);
    if (type !== null) {
      if (type.paramCount !== args.length) {
        throw new Error(
          `函数 #${funcIdx} 需要 ${type.paramCount} 个参数，实际传入 ${args.length} 个`,
        );
      }
      for (const param of type.params) {
        this.module.requireI32(param, `函数 #${funcIdx} 的参数类型`);
      }
      if (type.resultCount > 1) {
        throw new Error(
          `函数 #${funcIdx} 有 ${type.resultCount} 个返回值，当前仅支持 0 或 1 个`,
        );
      }
      for (const result of type.results) {
        this.module.requireI32(result, `函数 #${funcIdx} 的返回类型`);
      }
    }
    const locals = new Int32Array(
      args.length + this.module.extraLocalsCount[bodyIdx],
    );
    locals.set(args);
    // 每次顶层调用重置步数预算；嵌套调用由 invokeBody 复用同一个计数器
    this.steps = 0;
    return this.invokeBody(funcIdx, bodyIdx, locals, 0);
  }

  private invokeBody(
    funcIdx: number,
    bodyIdx: number,
    locals: Int32Array,
    callDepth: number,
  ): number[] {
    if (callDepth > MAX_CALL_DEPTH) {
      throw new WasmTrapError("call stack exhausted");
    }

    const { ops, imms, arities } = this.decodeAll(this.module.bodies[bodyIdx]);
    const matchEnd = new Array<number>(ops.length).fill(-1);
    const matchElse = new Array<number>(ops.length).fill(-1);

    // 第一遍：建立 block/loop/if <-> end / else 的配对
    const open: number[] = [];
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (op === 0x02 || op === 0x03 || op === 0x04) {
        open.push(i);
      } else if (op === 0x05) {
        if (open.length > 0) matchElse[open[open.length - 1]] = i;
      } else if (op === 0x0b) {
        if (open.length > 0) {
          const opener = open.pop() as number;
          matchEnd[opener] = i;
        }
      }
    }

    const type = this.module.funcType(funcIdx);
    const resultArity = type !== null ? type.resultCount : 0;
    const stack: number[] = [];
    const frames: Frame[] = [];
    // 函数体自身是一个隐式的块，`br` 到最外层即 return
    frames.push({
      kind: FRAME_FUNCTION,
      startIdx: -1,
      elseIdx: -1,
      endIdx: ops.length,
      arity: resultArity,
      height: 0,
    });

    const push = (value: number): void => {
      stack.push(value);
    };

    const pop = (): number => {
      if (stack.length === 0) {
        throw new Error(`函数 #${funcIdx} 的操作数栈下溢`);
      }
      return stack.pop() as number;
    };

    const truncate = (height: number): void => {
      while (stack.length > height) stack.pop();
    };

    const takeTop = (count: number): number[] => {
      const values = new Array<number>(count);
      for (let i = count - 1; i >= 0; i--) values[i] = pop();
      return values;
    };

    /** 把栈规整成「块入口高度 + 结果个数」，只保留顶部的结果值。 */
    const normalize = (height: number, arity: number): void => {
      if (stack.length === height + arity) return;
      const values = takeTop(arity);
      truncate(height);
      for (const value of values) push(value);
    };

    const binary = (op: (x: number, y: number) => number): void => {
      const y = pop();
      const x = pop();
      push(op(x, y));
    };

    const compare = (predicate: (x: number, y: number) => boolean): void => {
      const y = pop();
      const x = pop();
      push(predicate(x, y) ? 1 : 0);
    };

    const localGet = (index: number): number => {
      if (index < 0 || index >= locals.length) {
        throw new Error(`函数 #${funcIdx} 的局部变量索引越界: #${index}`);
      }
      return locals[index];
    };

    const localSet = (index: number, value: number): void => {
      if (index < 0 || index >= locals.length) {
        throw new Error(`函数 #${funcIdx} 的局部变量索引越界: #${index}`);
      }
      locals[index] = value;
    };

    /** 执行 br / br_if：搬运分支值、恢复栈高并返回下一跳 pc。 */
    const doBranch = (depth: number): number => {
      const targetIdx = frames.length - 1 - depth;
      if (targetIdx < 0) throw new WasmTrapError(`非法的分支深度 ${depth}`);
      const target = frames[targetIdx];
      const values = takeTop(target.arity);
      truncate(target.height);
      for (const value of values) push(value);
      if (target.kind === FRAME_FUNCTION) {
        // 跳到函数体标签等价于 return：保留函数帧，直接结束
        return ops.length;
      }
      if (target.kind === FRAME_LOOP) {
        // 跳回 loop 头部，保留 loop 帧
        while (frames.length > targetIdx + 1) frames.pop();
        return target.startIdx + 1;
      }
      // 跳出 block / if，丢弃目标帧
      while (frames.length > targetIdx) frames.pop();
      return target.endIdx + 1;
    };

    let pc = 0;
    mainLoop: while (pc < ops.length) {
      // 所有指令分发都计入步数（含嵌套函数内的循环），防止异常 wasm 死循环
      this.steps++;
      if (this.steps > this.maxSteps) {
        throw new WasmTrapError(
          `执行步数超过上限 ${this.maxSteps}，疑似异常 wasm 死循环`,
        );
      }
      const op = ops[pc];
      switch (op) {
        // ---------- 控制流 ----------
        case 0x00:
          throw new WasmTrapError("unreachable");
        case 0x01:
          break; // nop
        case 0x02:
          frames.push({
            kind: FRAME_BLOCK,
            startIdx: pc,
            elseIdx: -1,
            endIdx: matchEnd[pc],
            arity: arities[pc],
            height: stack.length,
          });
          break;
        case 0x03:
          // loop 的分支目标是它自己的入口，按规范只携带参数（MVP 下为 0 个）
          frames.push({
            kind: FRAME_LOOP,
            startIdx: pc,
            elseIdx: -1,
            endIdx: matchEnd[pc],
            arity: 0,
            height: stack.length,
          });
          break;
        case 0x04: {
          const cond = pop();
          const height = stack.length;
          if (cond !== 0) {
            frames.push({
              kind: FRAME_IF,
              startIdx: pc,
              elseIdx: matchElse[pc],
              endIdx: matchEnd[pc],
              arity: arities[pc],
              height,
            });
          } else if (matchElse[pc] >= 0) {
            frames.push({
              kind: FRAME_IF,
              startIdx: pc,
              elseIdx: matchElse[pc],
              endIdx: matchEnd[pc],
              arity: arities[pc],
              height,
            });
            pc = matchElse[pc];
          } else {
            pc = matchEnd[pc];
          }
          break;
        }
        case 0x05: {
          // else：then 分支执行完
          const frame = frames.pop() as Frame;
          normalize(frame.height, frame.arity);
          pc = frame.endIdx; // pc++ 时跳过 end
          break;
        }
        case 0x0b: {
          // end
          if (frames.length === 1) break mainLoop; // 函数体结束
          const frame = frames.pop() as Frame;
          normalize(frame.height, frame.arity);
          break;
        }
        case 0x0c:
          pc = doBranch(imms[pc]);
          continue;
        case 0x0d:
          if (pop() !== 0) {
            pc = doBranch(imms[pc]);
            continue;
          }
          break;
        case 0x0f:
          pc = ops.length;
          continue;

        case 0x10: {
          // call
          const callee = imms[pc];
          if (callee < this.module.numImportedFuncs) {
            const calleeType = this.module.funcType(callee);
            if (calleeType === null) {
              throw new Error(`缺少导入函数 #${callee} 的签名`);
            }
            if (
              calleeType.paramCount !== HOST_PARAM_COUNT ||
              calleeType.resultCount !== 0
            ) {
              throw new Error(
                `不支持的导入函数 #${callee}：仅支持 env.auth(i32,i32,i32,i32)`,
              );
            }
            const valueLen = pop();
            const valuePtr = pop();
            const ckeyLen = pop();
            const ckeyPtr = pop();
            this.host(ckeyPtr, ckeyLen, valuePtr, valueLen);
          } else {
            const calleeBodyIdx = this.module.codeIndexOf(callee);
            if (
              calleeBodyIdx < 0 ||
              calleeBodyIdx >= this.module.bodies.length
            ) {
              throw new Error(`函数索引越界: #${callee}`);
            }
            const calleeType = this.module.funcType(callee);
            if (calleeType === null) {
              throw new Error(`缺少函数 #${callee} 的签名`);
            }
            for (const param of calleeType.params) {
              this.module.requireI32(param, `被调用函数 #${callee} 的参数类型`);
            }
            if (calleeType.resultCount > 1) {
              throw new Error(
                `被调用函数 #${callee} 有 ${calleeType.resultCount} 个返回值`,
              );
            }
            for (const result of calleeType.results) {
              this.module.requireI32(
                result,
                `被调用函数 #${callee} 的返回类型`,
              );
            }
            const argv = new Array<number>(calleeType.paramCount);
            for (let i = argv.length - 1; i >= 0; i--) argv[i] = pop();
            const calleeLocals = new Int32Array(
              argv.length + this.module.extraLocalsCount[calleeBodyIdx],
            );
            calleeLocals.set(argv);
            const results = this.invokeBody(
              callee,
              calleeBodyIdx,
              calleeLocals,
              callDepth + 1,
            );
            for (const value of results) push(value);
          }
          break;
        }

        // ---------- 栈操作 / 变量 ----------
        case 0x1a:
          pop(); // drop
          break;
        case 0x1b: {
          // select
          const cond = pop();
          const second = pop();
          const first = pop();
          push(cond !== 0 ? first : second);
          break;
        }

        case 0x20:
          push(localGet(imms[pc]));
          break;
        case 0x21:
          localSet(imms[pc], pop());
          break;
        case 0x22: {
          const value = pop();
          localSet(imms[pc], value);
          push(value);
          break;
        }

        // ---------- 内存（8 位）----------
        case 0x2d:
          push(this.loadUnsigned8(this.effectiveAddress(pop(), imms[pc])));
          break;
        case 0x3a: {
          const value = pop();
          this.store8(this.effectiveAddress(pop(), imms[pc]), value);
          break;
        }

        case 0x41:
          push(imms[pc]); // i32.const
          break;

        // ---------- i32 比较 ----------
        case 0x45:
          push(pop() === 0 ? 1 : 0); // i32.eqz
          break;
        case 0x46:
          compare((x, y) => x === y); // i32.eq
          break;
        case 0x47:
          compare((x, y) => x !== y); // i32.ne
          break;
        case 0x48:
          compare((x, y) => x < y); // i32.lt_s
          break;
        case 0x49:
          compare((x, y) => x >>> 0 < y >>> 0); // i32.lt_u
          break;
        case 0x4a:
          compare((x, y) => x > y); // i32.gt_s
          break;
        case 0x4b:
          compare((x, y) => x >>> 0 > y >>> 0); // i32.gt_u
          break;
        case 0x4c:
          compare((x, y) => x <= y); // i32.le_s
          break;
        case 0x4d:
          compare((x, y) => x >>> 0 <= y >>> 0); // i32.le_u
          break;
        case 0x4e:
          compare((x, y) => x >= y); // i32.ge_s
          break;
        case 0x4f:
          compare((x, y) => x >>> 0 >= y >>> 0); // i32.ge_u
          break;

        // ---------- i32 位运算 ----------
        case 0x67:
          push(Math.clz32(pop())); // i32.clz
          break;
        case 0x68:
          push(countTrailingZeros32(pop())); // i32.ctz
          break;
        case 0x69:
          push(countOneBits32(pop())); // i32.popcnt
          break;
        case 0x71:
          binary((x, y) => x & y); // i32.and
          break;
        case 0x72:
          binary((x, y) => x | y); // i32.or
          break;
        case 0x73:
          binary((x, y) => x ^ y); // i32.xor
          break;
        case 0x74:
          binary((x, y) => x << (y & 31)); // i32.shl
          break;
        case 0x75:
          binary((x, y) => x >> (y & 31)); // i32.shr_s
          break;
        case 0x76:
          binary((x, y) => (x >>> (y & 31)) | 0); // i32.shr_u
          break;
        case 0x77:
          binary(rotateLeft32); // i32.rotl
          break;
        case 0x78:
          binary(rotateRight32); // i32.rotr
          break;

        // ---------- i32 算术 ----------
        case 0x6a:
          binary((x, y) => (x + y) | 0); // i32.add
          break;
        case 0x6b:
          binary((x, y) => (x - y) | 0); // i32.sub
          break;
        case 0x6c:
          binary((x, y) => Math.imul(x, y)); // i32.mul
          break;
        case 0x6d:
          binary(divideSigned); // i32.div_s
          break;
        case 0x6e:
          binary(divideUnsigned); // i32.div_u
          break;
        case 0x6f:
          binary(remainderSigned); // i32.rem_s
          break;
        case 0x70:
          binary(remainderUnsigned); // i32.rem_u
          break;

        // ---------- 符号扩展 ----------
        case 0xc0:
          push((pop() << 24) >> 24); // i32.extend8_s
          break;
        case 0xc1:
          push((pop() << 16) >> 16); // i32.extend16_s
          break;

        default:
          throw new Error(`不支持的 Wasm 指令 0x${hex(op)}`);
      }
      pc++;
    }

    const rootFrame = frames[0];
    normalize(rootFrame.height, rootFrame.arity);
    const results = new Array<number>(resultArity);
    for (let i = 0; i < resultArity; i++) {
      if (i >= stack.length) {
        throw new Error(
          `函数 #${funcIdx} 的返回值不足：需要 ${resultArity} 个`,
        );
      }
      results[i] = stack[i];
    }
    return results;
  }

  /**
   * 逐条解码函数体。
   *
   * 所有立即数的长度都必须精确，否则后续字节会被错位当成操作码 ——
   * 这也是「不支持的指令」有时是假信号的原因，因此未知指令一律立即报错。
   */
  private decodeAll(body: Uint8Array): DecodedBody {
    const reader = new Reader(body);
    const ops: number[] = [];
    const imms: number[] = [];
    const arities: number[] = [];
    while (!reader.eof()) {
      const opPos = reader.pos;
      const op = reader.u8();
      let arity = 0;
      let imm = 0;
      switch (op) {
        case 0x41:
          imm = reader.s32(); // i32.const
          break;
        case 0x20:
        case 0x21:
        case 0x22:
        case 0x10:
        case 0x0c:
        case 0x0d:
          imm = reader.u32(); // get/set/tee/call/br/br_if
          break;
        case 0x02:
        case 0x03:
        case 0x04:
          imm = reader.s33();
          arity = this.module.blockArity(imm);
          break;
        case 0x2d:
        case 0x3a:
          reader.u32(); // align
          imm = reader.u32(); // offset
          break;
        case 0x00:
        case 0x01:
        case 0x05:
        case 0x0b:
        case 0x0f:
        case 0x1a:
        case 0x1b:
        case 0xc0:
        case 0xc1:
          break;
        default:
          if ((op >= 0x45 && op <= 0x4f) || (op >= 0x67 && op <= 0x78)) {
            break;
          }
          throw this.unsupported(op, opPos);
      }
      ops.push(op);
      imms.push(imm);
      arities.push(arity);
    }
    return { ops, imms, arities };
  }

  private unsupported(op: number, offset: number): Error {
    const name = describeInstruction(op);
    const label = name.length === 0 ? "" : ` (${name})`;
    return new Error(
      `不支持的 Wasm 指令 0x${hex(op)}${label}，函数体偏移 ${offset}。` +
        "当前引擎已支持 i32 全部数值指令与控制流；" +
        "i64 / f32 / f64 / 32 位以上访存 / br_table / call_indirect / " +
        "memory.size / memory.grow 尚未实现。",
    );
  }

  /** 计算有效地址（无符号 64 位求和在 JS 里用 Number 表示，最大 2^33，安全）。 */
  private effectiveAddress(base: number, offset: number): number {
    return (base >>> 0) + (offset >>> 0);
  }

  private loadUnsigned8(address: number): number {
    if (address < 0 || address >= this.module.memory.length) {
      throw new WasmTrapError("out of bounds memory access");
    }
    return this.module.memory[address] & 0xff;
  }

  private store8(address: number, value: number): void {
    if (address < 0 || address >= this.module.memory.length) {
      throw new WasmTrapError("out of bounds memory access");
    }
    this.module.memory[address] = value & 0xff;
  }
}

/**
 * 解释器入口：调用模块的 `run(i32)` 导出；找不到 `run` 时回退到第一个定义函数
 * （即导入函数个数对应的函数索引），与 Kotlin 版 `CkeyVkeyExtractor` 一致。
 */
export function run(
  module: WasmModule,
  hash: number,
  host: HostCallback,
): void {
  const interpreter = new MiniInterpreter(module, host);
  const runIdx =
    module.runFuncIdx >= 0 ? module.runFuncIdx : module.numImportedFuncs;
  interpreter.run(runIdx, hash);
}

/** i32.rotl：与 Kotlin 的 Int.rotateLeft 一致（移位距离先与 31 取模）。 */
function rotateLeft32(x: number, y: number): number {
  const shift = y & 31;
  return (x << shift) | (x >>> (32 - shift));
}

/** i32.rotr：与 Kotlin 的 Int.rotateRight 一致。 */
function rotateRight32(x: number, y: number): number {
  const shift = y & 31;
  return (x >>> shift) | (x << (32 - shift));
}

/** i32.ctz：Kotlin 的 countTrailingZeroBits，0 返回 32。 */
function countTrailingZeros32(x: number): number {
  if (x === 0) return 32;
  return 31 - Math.clz32(x & -x);
}

/** i32.popcnt：Kotlin 的 countOneBits。 */
function countOneBits32(x: number): number {
  let value = x >>> 0;
  let count = 0;
  while (value !== 0) {
    value &= value - 1;
    count++;
  }
  return count;
}

/** i32.div_s：除零与 Int.MIN_VALUE / -1 都要 trap。 */
function divideSigned(x: number, y: number): number {
  if (y === 0) throw new WasmTrapError("integer divide by zero");
  if (x === -2147483648 && y === -1) {
    throw new WasmTrapError("integer overflow");
  }
  return (x / y) | 0;
}

/** i32.div_u。 */
function divideUnsigned(x: number, y: number): number {
  if (y === 0) throw new WasmTrapError("integer divide by zero");
  return Math.floor((x >>> 0) / (y >>> 0)) | 0;
}

/** i32.rem_s：Int.MIN_VALUE % -1 == 0，不 trap（与规范一致）。 */
function remainderSigned(x: number, y: number): number {
  if (y === 0) throw new WasmTrapError("integer divide by zero");
  return (x % y) | 0;
}

/** i32.rem_u。 */
function remainderUnsigned(x: number, y: number): number {
  if (y === 0) throw new WasmTrapError("integer divide by zero");
  return ((x >>> 0) % (y >>> 0)) | 0;
}

/** 十六进制小写补零到 2 位，与 Kotlin 的 hex() 一致。 */
function hex(value: number): string {
  return (value & 0xff).toString(16).padStart(2, "0");
}

/** 给「不支持的指令」补上人类可读的名字，便于定位。 */
function describeInstruction(op: number): string {
  switch (op) {
    case 0x0e:
      return "br_table";
    case 0x11:
      return "call_indirect";
    case 0x28:
      return "i32.load";
    case 0x2c:
      return "i32.load8_s";
    case 0x2e:
      return "i32.load16_s";
    case 0x2f:
      return "i32.load16_u";
    case 0x36:
      return "i32.store";
    case 0x3b:
      return "i32.store16";
    case 0x3c:
    case 0x3d:
    case 0x3e:
      return "i64.store8/16/32";
    case 0x3f:
      return "memory.size";
    case 0x40:
      return "memory.grow";
    case 0x42:
      return "i64.const";
    case 0x43:
      return "f32.const";
    case 0x44:
      return "f64.const";
    case 0xd0:
    case 0xd1:
    case 0xd2:
      return "引用类型指令";
    case 0xfc:
      return "0xFC 前缀扩展指令（饱和转换 / bulk memory）";
    default:
      break;
  }
  if ((op >= 0x29 && op <= 0x35) || (op >= 0x37 && op <= 0x39)) {
    return "i64 / f32 / f64 访存";
  }
  if (op >= 0x50 && op <= 0x66) return "i64 / f32 / f64 比较";
  if (op >= 0x79 && op <= 0x8a) return "i64 运算";
  if (op >= 0x8b && op <= 0xa6) return "f32 / f64 运算";
  if (op >= 0xa7 && op <= 0xbf) return "数值类型转换";
  if (op >= 0xc2 && op <= 0xc4) return "i64 符号扩展";
  return "";
}
