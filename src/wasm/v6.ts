/**
 * 现代完整性检查脚本（v6 起）的结构化解析。
 *
 * 站点每次响应都会重新随机：
 *  - 所有标识符（解码函数名、字符串表名、k25 数组名、各局部变量名）；
 *  - 字符串表/分片的 XOR 参数、画布颜色与几何、CSS 宽度、哈希与导入函数常量；
 *  - k25 五条检查的赋值顺序，以及每条公式的具体运算组合。
 *
 * 因此不能按 v6 的变量名或固定公式去匹配，这里改为：
 *  - 按结构定位字符串表、k25 赋值段、种子哈希、导入函数与 wasm 分片；
 *  - 用一个小型表达式求值器（只含算术/位运算与 Math.imul）执行脚本里的公式；
 *  - 对 Canvas 和 CSS 布局的 DOM 调用做最小仿真，重建正常浏览器会得到的 k25。
 *
 * 不执行页面 JS：只解析数据并计算数值。
 */

/** 解码后的 k25 与 wasm。 */
export interface V6Script {
  /** 解码后的字符串表。 */
  strings: string[];
  /** 指纹数组 k25，按脚本里的下标排列。 */
  values: number[];
  /** XOR 还原后的 wasm 字节。 */
  wasmBytes: Uint8Array;
  /** 导出函数名（随机名，脚本里通过 `exports[解码(n)](...)` 调用）。 */
  runExport: string;
  /** ckey 字节数（脚本里的读取循环上界）。 */
  ckeyLength: number;
  /** vkey 字节数（随 JSON 长度变化，不能写死）。 */
  vkeyLength: number;
  /** vkey 在结果指针处的偏移。 */
  vkeyOffset: number;
}

export interface V6Imports {
  /** 3 参导入函数：`(index, state, value) -> i32`。 */
  hulj(index: number, state: number, value: number): number;
  /** 2 参导入函数：`(query, index) -> i32`。 */
  xugo(query: number, index: number): number;
}

/* ========================================================================== */
/* 一个小型表达式求值器：数字、字符串、算术、位运算、下标、成员、函数调用      */
/* ========================================================================== */

type EvalEnv = Record<string, unknown>;

interface Token {
  kind: "num" | "id" | "str" | "op";
  value: string;
}

const BINARY_PREC: Record<string, number> = {
  "||": 1,
  "&&": 2,
  "|": 3,
  "^": 4,
  "&": 5,
  "==": 6,
  "!=": 6,
  "===": 6,
  "!==": 6,
  "<": 7,
  ">": 7,
  "<=": 7,
  ">=": 7,
  "<<": 8,
  ">>": 8,
  ">>>": 8,
  "+": 9,
  "-": 9,
  "*": 10,
  "/": 10,
  "%": 10,
};

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i] as string;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let value = "";
      i += 1;
      while (i < source.length && source[i] !== ch) {
        if (source[i] === "\\") {
          i += 1;
          value += source[i] ?? "";
        } else {
          value += source[i];
        }
        i += 1;
      }
      i += 1;
      tokens.push({ kind: "str", value });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let end = i;
      if (source.startsWith("0x", i) || source.startsWith("0X", i)) {
        end = i + 2;
        while (/[0-9a-fA-F]/.test(source[end] ?? "")) end += 1;
      } else {
        while (/[0-9.]/.test(source[end] ?? "")) end += 1;
      }
      tokens.push({ kind: "num", value: source.slice(i, end) });
      i = end;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (/[\w$]/.test(source[end] ?? "")) end += 1;
      tokens.push({ kind: "id", value: source.slice(i, end) });
      i = end;
      continue;
    }
    let matched = false;
    for (const op of [
      "===",
      "!==",
      ">>>",
      "==",
      "!=",
      "<=",
      ">=",
      "&&",
      "||",
      "<<",
      ">>",
    ]) {
      if (source.startsWith(op, i)) {
        tokens.push({ kind: "op", value: op });
        i += op.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    tokens.push({ kind: "op", value: ch });
    i += 1;
  }
  return tokens;
}

function applyBinary(operator: string, left: unknown, right: unknown): unknown {
  const x = left as number;
  const y = right as number;
  switch (operator) {
    case "+":
      return (left as string) + (right as string);
    case "-":
      return x - y;
    case "*":
      return x * y;
    case "/":
      return x / y;
    case "%":
      return x % y;
    case "<<":
      return x << y;
    case ">>":
      return x >> y;
    case ">>>":
      return x >>> y;
    case "&":
      return x & y;
    case "|":
      return x | y;
    case "^":
      return x ^ y;
    case "<":
      return x < y;
    case ">":
      return x > y;
    case "<=":
      return x <= y;
    case ">=":
      return x >= y;
    case "==":
      // biome-ignore lint/suspicious/noDoubleEquals: 还原脚本里的 JS 宽松相等语义
      return left == right;
    case "!=":
      // biome-ignore lint/suspicious/noDoubleEquals: 还原脚本里的 JS 宽松相等语义
      return left != right;
    case "===":
      return left === right;
    case "!==":
      return left !== right;
    case "&&":
      return left && right;
    case "||":
      return left || right;
    default:
      throw new Error(`不支持的运算符 ${operator}`);
  }
}

class ExprEvaluator {
  private pos = 0;
  private readonly tokens: readonly Token[];
  private readonly env: EvalEnv;

  constructor(tokens: readonly Token[], env: EvalEnv) {
    this.tokens = tokens;
    this.env = env;
  }

  evaluate(): unknown {
    const value = this.expression(1);
    if (this.pos !== this.tokens.length) {
      throw new Error("表达式未完全解析");
    }
    return value;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private isOp(value: string): boolean {
    const token = this.peek();
    return token?.kind === "op" && token.value === value;
  }

  private take(): Token {
    const token = this.tokens[this.pos];
    if (token === undefined) throw new Error("表达式意外结束");
    this.pos += 1;
    return token;
  }

  private expression(minPrec: number): unknown {
    let left = this.unary();
    for (;;) {
      const token = this.peek();
      if (token === undefined || token.kind !== "op") break;
      const prec = BINARY_PREC[token.value];
      if (prec === undefined || prec < minPrec) break;
      this.pos += 1;
      const right = this.expression(prec + 1);
      left = applyBinary(token.value, left, right);
    }
    return left;
  }

  private unary(): unknown {
    const token = this.peek();
    if (
      token?.kind === "op" &&
      (token.value === "!" ||
        token.value === "~" ||
        token.value === "-" ||
        token.value === "+")
    ) {
      this.pos += 1;
      const value = this.unary();
      if (token.value === "!") return !value;
      if (token.value === "~") return ~Number(value);
      if (token.value === "-") return -Number(value);
      return +Number(value);
    }
    return this.postfix();
  }

  private postfix(): unknown {
    let value = this.primary();
    for (;;) {
      const token = this.peek();
      if (token?.kind !== "op") break;
      if (token.value === "(") {
        this.pos += 1;
        const args: unknown[] = [];
        if (!this.isOp(")")) {
          for (;;) {
            args.push(this.expression(1));
            if (this.isOp(",")) {
              this.pos += 1;
              continue;
            }
            break;
          }
        }
        if (!this.isOp(")")) throw new Error("函数调用缺少右括号");
        this.pos += 1;
        if (typeof value !== "function") throw new Error("调用了非函数值");
        value = (value as (...params: unknown[]) => unknown)(...args);
        continue;
      }
      if (token.value === "[") {
        this.pos += 1;
        const index = Number(this.expression(1));
        if (!this.isOp("]")) throw new Error("下标缺少右括号");
        this.pos += 1;
        if (value === null || value === undefined) {
          throw new Error("对 undefined 取下标");
        }
        value = (value as Record<number, unknown>)[index];
        continue;
      }
      if (token.value === ".") {
        this.pos += 1;
        const name = this.take();
        if (name.kind !== "id") throw new Error("成员访问缺少属性名");
        if (value === null || value === undefined) {
          throw new Error(`对 undefined 读取属性 ${name.value}`);
        }
        value = (value as Record<string, unknown>)[name.value];
        continue;
      }
      break;
    }
    return value;
  }

  private primary(): unknown {
    const token = this.take();
    if (token.kind === "num") return Number(token.value);
    if (token.kind === "str") return token.value;
    if (token.kind === "id") {
      if (!(token.value in this.env)) {
        throw new Error(`未知标识符 ${token.value}`);
      }
      return this.env[token.value];
    }
    if (token.value === "(") {
      const value = this.expression(1);
      if (!this.isOp(")")) throw new Error("括号未闭合");
      this.pos += 1;
      return value;
    }
    throw new Error(`不支持的表达式记号 ${token.value}`);
  }
}

function evaluateExpression(source: string, env: EvalEnv): unknown {
  return new ExprEvaluator(tokenize(source.trim()), env).evaluate();
}

/* ========================================================================== */
/* 语句级求值：var 声明 / 赋值 / return                                        */
/* ========================================================================== */

class ReturnSignal {
  readonly value: unknown;
  constructor(value: unknown) {
    this.value = value;
  }
}

function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (quote !== null) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
    else if (ch === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** 找到顶层赋值号（跳过 ==、!=、<=、>=、=>）。找不到返回 -1。 */
function topLevelAssignment(text: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (quote !== null) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
    else if (ch === "=" && depth === 0) {
      const prev = text[i - 1] ?? "";
      const next = text[i + 1] ?? "";
      if (
        next === "=" ||
        next === ">" ||
        prev === "=" ||
        prev === "!" ||
        prev === "<" ||
        prev === ">"
      ) {
        continue;
      }
      return i;
    }
  }
  return -1;
}

/** 读取一个 `{...}` 块的内部（返回最外层花括号之间的文本）。 */
function readBlock(source: string, openBrace: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openBrace; i < source.length; i += 1) {
    const ch = source[i] as string;
    if (quote !== null) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(openBrace + 1, i);
    }
  }
  throw new Error("花括号未闭合");
}

function runStatements(body: string, env: EvalEnv): void {
  for (const raw of splitTopLevel(body, ";")) {
    const statement = raw.trim();
    if (statement.length === 0) continue;
    if (statement.startsWith("var ")) {
      for (const declarator of splitTopLevel(statement.slice(4), ",")) {
        const part = declarator.trim();
        if (part.length === 0) continue;
        const eq = topLevelAssignment(part);
        if (eq < 0) {
          env[part] = undefined;
          continue;
        }
        const name = part.slice(0, eq).trim();
        env[name] = evaluateExpression(part.slice(eq + 1), env);
      }
      continue;
    }
    if (statement.startsWith("return")) {
      throw new ReturnSignal(
        evaluateExpression(statement.slice(6).replace(/^\s+/, ""), env),
      );
    }
    const eq = topLevelAssignment(statement);
    if (eq >= 0) {
      const target = statement.slice(0, eq).trim();
      if (!/^[A-Za-z_$][\w$]*$/.test(target)) {
        throw new Error(`不支持的赋值目标：${target}`);
      }
      env[target] = evaluateExpression(statement.slice(eq + 1), env);
      continue;
    }
    evaluateExpression(statement, env);
  }
}

/* ========================================================================== */
/* 结构与字符串表                                                             */
/* ========================================================================== */

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface DecoderInfo {
  name: string;
  param: string;
  strings: string[];
  body: string;
}

const DECODER_HEAD =
  /function\s+([A-Za-z_$][\w$]*)\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\{\s*if\s*\(\s*([A-Za-z_$][\w$]*)\s*\[\s*\2\s*\]\s*!==\s*undefined\s*\)\s*return\s*\3\s*\[\s*\2\s*\]\s*;\s*var\s+[A-Za-z_$][\w$]*\s*=\s*[A-Za-z_$][\w$]*\.atob\(/;

function findDecoder(js: string): DecoderInfo {
  const head = DECODER_HEAD.exec(js);
  if (head === null) throw new Error("未找到结构化的字符串解码函数");
  const name = head[1] as string;
  const param = head[2] as string;
  const cacheName = head[3] as string;
  const openBrace = js.indexOf("{", head.index);
  const body = readBlock(js, openBrace);
  const decoder: DecoderInfo = { name, param, strings: [], body };

  const tableMatch = new RegExp(
    `\\.atob\\(\\s*([A-Za-z_$][\\w$]*)\\s*\\[\\s*${escapeRegExp(param)}\\s*\\]`,
  ).exec(body);
  if (tableMatch === null) throw new Error("未找到字符串表的变量名");
  const tableName = tableMatch[1] as string;

  const maskMatch = new RegExp(
    `\\(\\s*(\\d+)\\s*\\+\\s*${escapeRegExp(param)}\\s*\\*\\s*(\\d+)\\s*\\)\\s*&\\s*255`,
  ).exec(body);
  const stepMatch = /[\w$]+\s*=\s*\(\s*[\w$]+\s*\+\s*(\d+)\s*\)\s*&\s*255/.exec(
    body,
  );
  if (maskMatch === null || stepMatch === null) {
    throw new Error("未解析到字符串表的 XOR 参数");
  }
  const base = Number(maskMatch[1]);
  const indexStep = Number(maskMatch[2]);
  const byteStep = Number(stepMatch[1]);

  const literal = new RegExp(
    `var\\s+${escapeRegExp(tableName)}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*,\\s*${escapeRegExp(cacheName)}\\s*=\\s*\\[\\s*\\]`,
  ).exec(js);
  if (literal === null) throw new Error("未找到字符串表字面量");
  const encoded = [...(literal[1] as string).matchAll(/'([^']*)'/g)].map(
    (item) => item[1] as string,
  );
  if (encoded.length === 0) throw new Error("字符串表为空");

  decoder.strings = encoded.map((value, index) => {
    const raw = atob(value);
    let mask = (base + index * indexStep) & 0xff;
    let out = "";
    for (let i = 0; i < raw.length; i += 1) {
      out += String.fromCharCode((raw.charCodeAt(i) ^ mask) & 0xff);
      mask = (mask + byteStep) & 0xff;
    }
    return out;
  });
  return decoder;
}

/** v6 起的脚本：有 XOR 字符串表解码函数。 */
export function isV6Script(js: string): boolean {
  return DECODER_HEAD.test(js);
}

function findKArray(js: string): string {
  const match = /\bvar\s+([A-Za-z_$][\w$]*)\s*=\s*new Array\(\s*5\s*\)/.exec(
    js,
  );
  if (match === null) throw new Error("未找到长度 5 的指纹数组");
  return match[1] as string;
}

/* ========================================================================== */
/* Canvas 检测                                                                */
/* ========================================================================== */

type Rgba = [number, number, number, number];

function parseColor(css: string): Rgba {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(css.trim());
  if (hex === null) throw new Error(`画布颜色格式不支持：${css}`);
  const digits = hex[1] as string;
  if (digits.length === 3) {
    return [
      Number.parseInt(`${digits[0]}${digits[0]}`, 16),
      Number.parseInt(`${digits[1]}${digits[1]}`, 16),
      Number.parseInt(`${digits[2]}${digits[2]}`, 16),
      255,
    ];
  }
  const value = Number.parseInt(digits, 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff, 255];
}

function paintRect(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  matrix: readonly [number, number, number, number, number, number],
  color: Rgba,
  [x, y, w, h]: readonly number[],
): void {
  const [a, b, c, d, e, f] = matrix;
  const det = a * d - b * c;
  if (det === 0) return;
  for (let py = 0; py < height; py += 1) {
    for (let px = 0; px < width; px += 1) {
      const dx = px + 0.5;
      const dy = py + 0.5;
      const ux = (d * (dx - e) - c * (dy - f)) / det;
      const uy = (-b * (dx - e) + a * (dy - f)) / det;
      if (ux < x || ux >= x + w || uy < y || uy >= y + h) continue;
      const offset = (py * width + px) * 4;
      pixels[offset] = color[0];
      pixels[offset + 1] = color[1];
      pixels[offset + 2] = color[2];
      pixels[offset + 3] = color[3];
    }
  }
}

interface CanvasResult {
  value: number;
  red: number;
  /** 脚本保存画布红色通道的变量名（v6 的 T849 / v7 的 _rI）。 */
  redVar: string;
}

function canvasValue(
  segment: string,
  decoderName: string,
  strings: readonly string[],
): CanvasResult {
  const dec = escapeRegExp(decoderName);
  const ctxMatch = new RegExp(
    `var\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*[A-Za-z_$][\\w$]*\\s*\\[\\s*${dec}\\s*\\(\\s*(\\d+)\\s*\\)\\s*\\]\\s*\\(\\s*${dec}\\s*\\(\\s*(\\d+)\\s*\\)\\s*\\)`,
  ).exec(segment);
  if (ctxMatch === null) throw new Error("未找到 v6+ 的画布上下文");
  const ctx = ctxMatch[1] as string;
  if (strings[Number(ctxMatch[2])] !== "getContext") {
    throw new Error("画布上下文调用不是 getContext");
  }
  const ctxEsc = escapeRegExp(ctx);

  const size = /\.width=(\d+);[\s\S]*?\.height=(\d+)/.exec(segment);
  const width = size === null ? 64 : Number(size[1]);
  const height = size === null ? 64 : Number(size[2]);

  const pixels = new Uint8ClampedArray(width * height * 4);
  let fill: Rgba = [0, 0, 0, 255];
  let matrix: [number, number, number, number, number, number] = [
    1, 0, 0, 1, 0, 0,
  ];
  const samples: Rgba[] = [];

  const opRe = new RegExp(
    `${ctxEsc}\\s*\\[\\s*${dec}\\s*\\(\\s*(\\d+)\\s*\\)\\s*\\]\\s*(?:=\\s*${dec}\\s*\\(\\s*(\\d+)\\s*\\)|\\s*\\(([^)]*)\\))`,
    "g",
  );
  for (const match of segment.matchAll(opRe)) {
    const op = strings[Number(match[1])];
    if (match[2] !== undefined) {
      if (op === "fillStyle") fill = parseColor(strings[Number(match[2])]);
      continue;
    }
    const args = (match[3] as string)
      .split(",")
      .map((value) => Number(value.trim()));
    if (args.some((value) => !Number.isFinite(value))) continue;
    if (op === "fillRect") {
      paintRect(pixels, width, height, matrix, fill, args);
    } else if (op === "setTransform") {
      matrix = args as [number, number, number, number, number, number];
    } else if (op === "getImageData") {
      const [x, y] = args as [number, number];
      const offset = (y * width + x) * 4;
      samples.push([
        pixels[offset] as number,
        pixels[offset + 1] as number,
        pixels[offset + 2] as number,
        pixels[offset + 3] as number,
      ]);
    }
  }

  const sampleVars = [
    ...segment.matchAll(
      new RegExp(
        `([A-Za-z_$][\\w$]*)\\s*=\\s*${ctxEsc}\\s*\\[\\s*${dec}\\s*\\(\\s*(\\d+)\\s*\\)\\s*\\]\\s*\\(([^)]*)\\)\\s*\\.data`,
        "g",
      ),
    ),
  ].filter((match) => strings[Number(match[2])] === "getImageData");

  const redVarMatch =
    /([A-Za-z_$][\w$]*)\s*=\s*[A-Za-z_$][\w$]*\s*\[\s*0\s*\]\s*;/.exec(segment);
  const redVar = redVarMatch === null ? "" : (redVarMatch[1] as string);

  if (samples[0] === undefined || samples[1] === undefined) {
    throw new Error("画布检测缺少 getImageData 取样");
  }
  if ((samples[0][3] as number) < 250 || (samples[1][3] as number) < 250) {
    return { value: 0, red: 0, redVar };
  }

  const env: EvalEnv = {
    Math: { imul: Math.imul },
    [decoderName]: (index: number) => strings[index],
  };
  sampleVars.forEach((match, index) => {
    env[match[1] as string] = samples[index];
  });
  const returns = [...segment.matchAll(/return\s+([^;]+);/g)]
    .map((match) => (match[1] as string).trim())
    .filter((expression) => expression !== "0");
  const formula = returns.at(-1);
  if (formula === undefined) throw new Error("画布检测缺少 return");
  const value = Number(evaluateExpression(formula, env)) | 0;
  return { value, red: samples[0][0], redVar };
}

/* ========================================================================== */
/* location / 原型链公式                                                      */
/* ========================================================================== */

const NODE_CONSTANTS: Record<string, number> = {
  ELEMENT_NODE: 1,
  ATTRIBUTE_NODE: 2,
  TEXT_NODE: 3,
  CDATA_SECTION_NODE: 4,
  ENTITY_REFERENCE_NODE: 5,
  ENTITY_NODE: 6,
  PROCESSING_INSTRUCTION_NODE: 7,
  COMMENT_NODE: 8,
  DOCUMENT_NODE: 9,
  DOCUMENT_TYPE_NODE: 10,
  DOCUMENT_FRAGMENT_NODE: 11,
  NOTATION_NODE: 12,
};

function topLevelQuestion(text: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (quote !== null) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
    else if (ch === "?" && depth === 0) return i;
  }
  return -1;
}

function ternaryMiddle(expression: string): string | null {
  const question = topLevelQuestion(expression);
  if (question < 0) return null;
  let depth = 0;
  let quote: string | null = null;
  for (let i = question + 1; i < expression.length; i += 1) {
    const ch = expression[i] as string;
    if (quote !== null) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
    else if (ch === "?" && depth === 0) {
    } else if (ch === ":" && depth === 0) {
      return expression.slice(question + 1, i);
    }
  }
  return null;
}

/** v6+ 的 location / 原型链检测：在正常浏览器下条件恒真，取三元式的中支。 */
function formulaValue(
  segment: string,
  decoderName: string,
  strings: readonly string[],
): number {
  const env: EvalEnv = {
    Math: { imul: Math.imul },
    [decoderName]: (index: number) => strings[index],
  };
  let expression: string | undefined;
  for (const match of segment.matchAll(/return\s+([^;]+);/g)) {
    const candidate = (match[1] as string).trim();
    if (candidate.includes("?")) expression = candidate;
  }
  if (expression === undefined) throw new Error("未找到条件表达式");
  const branch = ternaryMiddle(expression) ?? expression;
  const substituted = branch.replace(
    /[A-Za-z_$][\w$]*\s*\.\s*([A-Z][A-Z0-9_]*_NODE)\b/g,
    (_whole, name: string) => {
      const value = NODE_CONSTANTS[name];
      if (value === undefined) throw new Error(`未知的 Node 常量 ${name}`);
      return String(value);
    },
  );
  return Number(evaluateExpression(substituted, env)) | 0;
}

/* ========================================================================== */
/* CSS / 布局仿真                                                             */
/* ========================================================================== */

interface CssDeclaration {
  prop: string;
  value: string;
  important: boolean;
}

function parseDeclarations(text: string): CssDeclaration[] {
  const declarations: CssDeclaration[] = [];
  for (const chunk of text.split(";")) {
    const index = chunk.indexOf(":");
    if (index < 0) continue;
    const prop = chunk.slice(0, index).trim().toLowerCase();
    let value = chunk.slice(index + 1).trim();
    let important = false;
    if (/!important\s*$/i.test(value)) {
      important = true;
      value = value.replace(/!important\s*$/i, "").trim();
    }
    if (prop.length > 0 && value.length > 0) {
      declarations.push({ prop, value, important });
    }
  }
  return declarations;
}

interface CssRule {
  selector: string;
  declarations: CssDeclaration[];
  order: number;
}

interface MiniElement {
  tag: string;
  id: string;
  className: string;
  classes: string[];
  attrs: Record<string, string>;
  inline: CssDeclaration[];
  children: MiniElement[];
  parent: MiniElement | null;
  text: string;
}

function createElement(tag: string): MiniElement {
  return {
    tag,
    id: "",
    className: "",
    classes: [],
    attrs: {},
    inline: [],
    children: [],
    parent: null,
    text: "",
  };
}

function parseStyleSheet(text: string): CssRule[] {
  const rules: CssRule[] = [];
  let order = 0;
  for (const chunk of text.split("}")) {
    const match = /^([^{]+)\{([^}]*)$/.exec(chunk.trim());
    if (match === null) continue;
    for (const selector of (match[1] as string).split(",")) {
      rules.push({
        selector: selector.trim(),
        declarations: parseDeclarations(match[2] as string),
        order: order++,
      });
    }
  }
  return rules;
}

/** 匹配简单选择器（tag、#id、.class、:not()、:nth-child()、相邻兄弟 `+`）；返回特异性。 */
function previousSibling(element: MiniElement): MiniElement | null {
  const parent = element.parent;
  if (parent === null) return null;
  const index = parent.children.indexOf(element);
  return index > 0 ? (parent.children[index - 1] as MiniElement) : null;
}

interface CompoundSelector {
  tag: string | null;
  id: string | null;
  classes: string[];
  attributes: Array<{ name: string; value: string | null }>;
  notSelectors: string[];
  nth: Array<{ a: number; b: number }>;
  firstChild: boolean;
  lastChild: boolean;
}

interface SelectorPart {
  combinator: "" | " " | ">" | "+" | "~";
  compound: CompoundSelector;
}

function parseNth(text: string): { a: number; b: number } | null {
  const value = text.replace(/\s+/g, "").toLowerCase();
  if (value === "odd") return { a: 2, b: 1 };
  if (value === "even") return { a: 2, b: 0 };
  if (/^\d+$/.test(value)) return { a: 0, b: Number(value) };
  const match = /^([+-]?\d*)n([+-]\d+)?$/.exec(value);
  if (match === null) return null;
  const aText = match[1] as string;
  const a =
    aText === "" || aText === "+" ? 1 : aText === "-" ? -1 : Number(aText);
  const b = match[2] === undefined ? 0 : Number(match[2]);
  return { a, b };
}

function parseCompoundSelector(text: string): CompoundSelector | null {
  let rest = text.trim();
  let tag: string | null = null;
  let id: string | null = null;
  const classes: string[] = [];
  const attributes: Array<{ name: string; value: string | null }> = [];
  const notSelectors: string[] = [];
  const nth: Array<{ a: number; b: number }> = [];
  let firstChild = false;
  let lastChild = false;

  const tagMatch = /^([a-zA-Z][\w-]*)/.exec(rest);
  if (tagMatch !== null) {
    tag = tagMatch[1] as string;
    rest = rest.slice(tagMatch[0].length);
  }

  const readParens = (
    source: string,
    start: number,
  ): { inner: string; end: number } | null => {
    let depth = 0;
    for (let i = start; i < source.length; i += 1) {
      if (source[i] === "(") depth += 1;
      else if (source[i] === ")") {
        depth -= 1;
        if (depth === 0) {
          return { inner: source.slice(start + 1, i), end: i + 1 };
        }
      }
    }
    return null;
  };

  while (rest.length > 0) {
    if (rest.startsWith("#")) {
      const match = /^#([\w-]+)/.exec(rest);
      if (match === null) return null;
      id = match[1] as string;
      rest = rest.slice(match[0].length);
      continue;
    }
    if (rest.startsWith(".")) {
      const match = /^\.([\w-]+)/.exec(rest);
      if (match === null) return null;
      classes.push(match[1] as string);
      rest = rest.slice(match[0].length);
      continue;
    }
    if (rest.startsWith("[")) {
      const close = rest.indexOf("]");
      if (close < 0) return null;
      const inner = rest.slice(1, close).trim();
      const match =
        /^([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([\w-]+)))?$/.exec(inner);
      if (match === null) return null;
      attributes.push({
        name: match[1] as string,
        value: (match[2] ?? match[3] ?? match[4] ?? null) as string | null,
      });
      rest = rest.slice(close + 1);
      continue;
    }
    if (rest.startsWith(":not(")) {
      const parens = readParens(rest, 4);
      if (parens === null) return null;
      notSelectors.push(parens.inner);
      rest = rest.slice(parens.end);
      continue;
    }
    if (rest.startsWith(":nth-child(")) {
      const parens = readParens(rest, 10);
      if (parens === null) return null;
      const parsed = parseNth(parens.inner);
      if (parsed === null) return null;
      nth.push(parsed);
      rest = rest.slice(parens.end);
      continue;
    }
    if (rest.startsWith(":first-child")) {
      firstChild = true;
      rest = rest.slice(12);
      continue;
    }
    if (rest.startsWith(":last-child")) {
      lastChild = true;
      rest = rest.slice(11);
      continue;
    }
    return null;
  }

  return {
    tag,
    id,
    classes,
    attributes,
    notSelectors,
    nth,
    firstChild,
    lastChild,
  };
}

function compoundSpecificity(compound: CompoundSelector): number {
  const ids = compound.id === null ? 0 : 1;
  const classes =
    compound.classes.length +
    compound.attributes.length +
    compound.notSelectors.length +
    compound.nth.length +
    (compound.firstChild ? 1 : 0) +
    (compound.lastChild ? 1 : 0);
  const elements = compound.tag === null ? 0 : 1;
  return ids * 1_000_000 + classes * 1000 + elements;
}

function parentPosition(element: MiniElement): number {
  const parent = element.parent;
  if (parent === null) return 1;
  return parent.children.indexOf(element) + 1;
}

function matchesNth(rule: { a: number; b: number }, position: number): boolean {
  if (rule.a === 0) return position === rule.b;
  const diff = position - rule.b;
  return diff % rule.a === 0 && diff / rule.a >= 0;
}

function compoundMatches(
  element: MiniElement,
  compound: CompoundSelector,
): boolean {
  if (compound.tag !== null && compound.tag !== element.tag) return false;
  if (compound.id !== null && compound.id !== element.id) return false;
  for (const cls of compound.classes) {
    if (!element.classes.includes(cls)) return false;
  }
  for (const attribute of compound.attributes) {
    const actual = element.attrs[attribute.name];
    if (actual === undefined) return false;
    if (attribute.value !== null && actual !== attribute.value) return false;
  }
  for (const inner of compound.notSelectors) {
    const parsed = parseCompoundSelector(inner);
    if (parsed !== null && compoundMatches(element, parsed)) return false;
  }
  if (compound.firstChild && parentPosition(element) !== 1) return false;
  if (compound.lastChild) {
    const parent = element.parent;
    if (
      parent === null ||
      parent.children[parent.children.length - 1] !== element
    ) {
      return false;
    }
  }
  for (const rule of compound.nth) {
    if (!matchesNth(rule, parentPosition(element))) return false;
  }
  return true;
}

function parseSelectorChain(selector: string): SelectorPart[] | null {
  const text = selector.trim();
  const parts: SelectorPart[] = [];
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i] as string)) i += 1;
    if (i >= text.length) break;
    let combinator: SelectorPart["combinator"];
    const ch = text[i] as string;
    if (ch === ">" || ch === "+" || ch === "~") {
      combinator = ch;
      i += 1;
      while (i < text.length && /\s/.test(text[i] as string)) i += 1;
    } else {
      combinator = parts.length === 0 ? "" : " ";
    }
    const start = i;
    let depth = 0;
    while (i < text.length) {
      const c = text[i] as string;
      if (c === "(" || c === "[") depth += 1;
      else if (c === ")" || c === "]") depth -= 1;
      else if (
        depth === 0 &&
        (/\s/.test(c) || c === ">" || c === "+" || c === "~")
      ) {
        break;
      }
      i += 1;
    }
    const chunk = text.slice(start, i);
    if (chunk.length === 0) return null;
    const compound = parseCompoundSelector(chunk);
    if (compound === null) return null;
    parts.push({ combinator, compound });
  }
  return parts.length === 0 ? null : parts;
}

function matchSelectorChain(
  element: MiniElement,
  parts: readonly SelectorPart[],
  index: number,
): boolean {
  if (!compoundMatches(element, (parts[index] as SelectorPart).compound)) {
    return false;
  }
  if (index === 0) return true;
  const combinator = (parts[index] as SelectorPart).combinator;
  const previousIndex = index - 1;
  if (combinator === ">") {
    return (
      element.parent !== null &&
      matchSelectorChain(element.parent, parts, previousIndex)
    );
  }
  if (combinator === "+") {
    const previous = previousSibling(element);
    return (
      previous !== null && matchSelectorChain(previous, parts, previousIndex)
    );
  }
  if (combinator === "~") {
    let previous = previousSibling(element);
    while (previous !== null) {
      if (matchSelectorChain(previous, parts, previousIndex)) return true;
      previous = previousSibling(previous);
    }
    return false;
  }
  if (combinator === " ") {
    let ancestor = element.parent;
    while (ancestor !== null) {
      if (matchSelectorChain(ancestor, parts, previousIndex)) return true;
      ancestor = ancestor.parent;
    }
    return false;
  }
  return false;
}

function matchSelector(element: MiniElement, selector: string): number {
  const parts = parseSelectorChain(selector);
  if (parts === null) return -1;
  if (!matchSelectorChain(element, parts, parts.length - 1)) return -1;
  let specificity = 0;
  for (const part of parts) specificity += compoundSpecificity(part.compound);
  return specificity;
}

interface StyleCandidate {
  value: string;
  important: boolean;
  specificity: number;
  order: number;
}

type ComputedStyle = Record<string, string>;

function computeStyle(
  element: MiniElement,
  rules: readonly CssRule[],
  cache: Map<MiniElement, ComputedStyle>,
): ComputedStyle {
  const cached = cache.get(element);
  if (cached !== undefined) return cached;
  const best = new Map<string, StyleCandidate>();
  const consider = (prop: string, candidate: StyleCandidate): void => {
    const current = best.get(prop);
    const better =
      current === undefined
        ? true
        : candidate.important !== current.important
          ? candidate.important
          : candidate.specificity > current.specificity ||
            (candidate.specificity === current.specificity &&
              candidate.order >= current.order);
    if (better) best.set(prop, candidate);
  };
  for (const rule of rules) {
    const specificity = matchSelector(element, rule.selector);
    if (specificity < 0) continue;
    for (const declaration of rule.declarations) {
      consider(declaration.prop, {
        value: declaration.value,
        important: declaration.important,
        specificity,
        order: rule.order,
      });
    }
  }
  element.inline.forEach((declaration, index) => {
    consider(declaration.prop, {
      value: declaration.value,
      important: declaration.important,
      specificity: 1_000_000,
      order: 10_000_000 + index,
    });
  });
  const computed: ComputedStyle = {};
  for (const [prop, candidate] of best) computed[prop] = candidate.value;
  cache.set(element, computed);
  return computed;
}

function toPx(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const match = /^(-?\d+(?:\.\d+)?)(?:px)?$/.exec(value.trim());
  return match === null ? undefined : Number(match[1]);
}

/** 只在顶层空白处分隔（`calc(… - …)` 里的空格不切）。 */
function splitTopLevelSpaces(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") depth -= 1;
    else if (depth === 0 && /\s/.test(ch)) {
      if (i > start) parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}

/** 解析 px 长度，支持 `var(--x)` 自定义属性与纯数字的 `calc()`。 */
function resolveCssLength(
  value: string | undefined,
  style: ComputedStyle,
  depth = 0,
): number | undefined {
  if (value === undefined || depth > 8) return undefined;
  const text = value.trim();
  if (text.length === 0) return undefined;
  const custom = /^var\(\s*(--[\w-]+)\s*\)$/.exec(text);
  if (custom !== null) {
    return resolveCssLength(style[custom[1] as string], style, depth + 1);
  }
  const calc = /^calc\(([\s\S]*)\)$/.exec(text);
  if (calc !== null) {
    let expression = calc[1] as string;
    const variables = [...expression.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)];
    for (const variable of variables) {
      const resolved = resolveCssLength(
        style[variable[1] as string],
        style,
        depth + 1,
      );
      if (resolved === undefined) return undefined;
      expression = expression.replace(variable[0], String(resolved));
    }
    if (!/^[\d\s.+\-*/()]+$/.test(expression)) return undefined;
    try {
      const result = Number(evaluateExpression(expression, {}));
      return Number.isFinite(result) ? result : undefined;
    } catch {
      return undefined;
    }
  }
  return toPx(text);
}

function edgeWidths(style: ComputedStyle): {
  padL: number;
  padR: number;
  borL: number;
  borR: number;
} {
  let padL = 0;
  let padR = 0;
  let borL = 0;
  let borR = 0;
  const padding = toPx(style.padding);
  if (padding !== undefined) {
    padL = padding;
    padR = padding;
  }
  const paddingLeft = toPx(style["padding-left"]);
  if (paddingLeft !== undefined) padL = paddingLeft;
  const paddingRight = toPx(style["padding-right"]);
  if (paddingRight !== undefined) padR = paddingRight;

  const border = toPx(style.border);
  if (border !== undefined) {
    borL = border;
    borR = border;
  }
  const borderLeft = /^(\d+(?:\.\d+)?)px/.exec(style["border-left"] ?? "");
  if (borderLeft !== null) borL = Number(borderLeft[1]);
  const borderRight = /^(\d+(?:\.\d+)?)px/.exec(style["border-right"] ?? "");
  if (borderRight !== null) borR = Number(borderRight[1]);
  const borderLeftWidth = toPx(style["border-left-width"]);
  if (borderLeftWidth !== undefined) borL = borderLeftWidth;
  const borderRightWidth = toPx(style["border-right-width"]);
  if (borderRightWidth !== undefined) borR = borderRightWidth;
  return { padL, padR, borL, borR };
}

interface LayoutContext {
  rules: CssRule[];
  styles: Map<MiniElement, ComputedStyle>;
  widths: Map<MiniElement, number | undefined>;
}

function contentWidth(
  element: MiniElement,
  ctx: LayoutContext,
): number | undefined {
  if (ctx.widths.has(element)) return ctx.widths.get(element);
  // 先占位，避免异常宿主数据造成环
  ctx.widths.set(element, undefined);
  const style = computeStyle(element, ctx.rules, ctx.styles);
  const edges = edgeWidths(style);
  const explicit = resolveCssLength(style.width, style);
  let width: number | undefined;
  if (explicit !== undefined) {
    width =
      style["box-sizing"] === "border-box"
        ? Math.max(
            0,
            explicit - edges.padL - edges.padR - edges.borL - edges.borR,
          )
        : explicit;
  } else if (element.parent !== null) {
    const parent = element.parent;
    const parentStyle = computeStyle(parent, ctx.rules, ctx.styles);
    if (parentStyle.display === "flex") {
      width = flexItemWidth(element, ctx);
    } else if (parentStyle.display === "grid") {
      width = gridItemWidth(element, ctx);
    } else {
      const parentWidth = contentWidth(parent, ctx);
      if (parentWidth !== undefined) {
        width = Math.max(
          0,
          parentWidth - edges.padL - edges.padR - edges.borL - edges.borR,
        );
      }
    }
  }
  ctx.widths.set(element, width);
  return width;
}

function flexBasisAndGrow(style: ComputedStyle): {
  basis: number;
  grow: number;
} {
  let grow = 0;
  let basis: number | undefined;
  const flex = style.flex;
  if (flex !== undefined && flex !== "none") {
    const parts = flex.trim().split(/\s+/);
    if (parts.length === 1) {
      const first = parts[0] as string;
      grow = Number(first) || 0;
      basis = 0;
    } else {
      grow = Number(parts[0]) || 0;
      const token = parts[2];
      if (token === undefined || token === "auto") {
        basis = resolveCssLength(style.width, style) ?? 0;
      } else {
        basis = resolveCssLength(token, style) ?? 0;
      }
    }
  } else {
    grow = Number(style["flex-grow"] ?? 0) || 0;
    const flexBasis = style["flex-basis"];
    if (flexBasis === undefined || flexBasis === "auto") {
      basis = resolveCssLength(style.width, style) ?? 0;
    } else {
      basis = resolveCssLength(flexBasis, style) ?? 0;
    }
  }
  return { basis: basis ?? 0, grow };
}

/** grid 子项：按 `grid-template-columns` 的第 N 条轨道取内容宽度。 */
function gridItemWidth(
  element: MiniElement,
  ctx: LayoutContext,
): number | undefined {
  const parent = element.parent;
  if (parent === null) return undefined;
  const parentStyle = computeStyle(parent, ctx.rules, ctx.styles);
  const template = parentStyle["grid-template-columns"];
  if (template === undefined) return undefined;
  const tracks = splitTopLevelSpaces(template).map((token) =>
    resolveCssLength(token, parentStyle),
  );
  if (tracks.some((track) => track === undefined)) return undefined;
  const index = parent.children.indexOf(element);
  if (index < 0 || index >= tracks.length) return undefined;
  const style = computeStyle(element, ctx.rules, ctx.styles);
  const edges = edgeWidths(style);
  return Math.max(
    0,
    (tracks[index] as number) -
      edges.padL -
      edges.padR -
      edges.borL -
      edges.borR,
  );
}

function flexItemWidth(
  element: MiniElement,
  ctx: LayoutContext,
): number | undefined {
  const parent = element.parent;
  if (parent === null) return undefined;
  const parentWidth = contentWidth(parent, ctx);
  if (parentWidth === undefined) return undefined;
  const bases: number[] = [];
  const grows: number[] = [];
  let totalBasis = 0;
  let growSum = 0;
  for (const child of parent.children) {
    const style = computeStyle(child, ctx.rules, ctx.styles);
    const { basis, grow } = flexBasisAndGrow(style);
    bases.push(basis);
    grows.push(grow);
    totalBasis += basis;
    growSum += grow;
  }
  const index = parent.children.indexOf(element);
  if (index < 0) return undefined;
  const base = bases[index] as number;
  const free = parentWidth - totalBasis;
  if (free > 0 && growSum > 0) {
    return base + (free * (grows[index] as number)) / growSum;
  }
  return base;
}

function measureBox(
  element: MiniElement,
  prop: string,
  ctx: LayoutContext,
): number {
  const style = computeStyle(element, ctx.rules, ctx.styles);
  const edges = edgeWidths(style);
  const content = contentWidth(element, ctx) ?? 0;
  if (prop === "clientWidth") {
    return Math.round(content + edges.padL + edges.padR);
  }
  return Math.round(
    content + edges.padL + edges.padR + edges.borL + edges.borR,
  );
}

/**
 * 解析带布局测量的 IIFE（style.cssText / className / appendChild 等），
 * 重建元素树与样式后返回被测元素在 `offsetWidth` 或 `clientWidth` 下的值。
 */
function measureSegment(
  segment: string,
  decoderName: string,
  strings: readonly string[],
  redVar: string,
  red: number,
): number {
  const dec = escapeRegExp(decoderName);
  const env: EvalEnv = {
    Math: { imul: Math.imul },
    [decoderName]: (index: number) => strings[index],
  };
  if (redVar.length > 0) env[redVar] = red;

  // 先按顺序求值普通数值变量（T849/_rI、j5p/alH 等）；DOM 相关表达式会跳过
  for (const match of segment.matchAll(/\bvar\s+([^;]+);/g)) {
    for (const declarator of splitTopLevel(match[1] as string, ",")) {
      const part = declarator.trim();
      const eq = topLevelAssignment(part);
      if (eq < 0) continue;
      const name = part.slice(0, eq).trim();
      if (!/^[A-Za-z_$][\w$]*$/.test(name)) continue;
      try {
        env[name] = evaluateExpression(part.slice(eq + 1), env);
      } catch {
        // 变量来自 DOM（window/document/元素），交给下面的结构化解析
      }
    }
  }

  const elementsByVar = new Map<string, MiniElement>();
  const styleTexts: string[] = [];

  // createElement：<var>=<doc>[dec(n)](dec(tag))
  const createRe = new RegExp(
    `([A-Za-z_$][\\w$]*)\\s*=\\s*[A-Za-z_$][\\w$]*\\s*\\[\\s*${dec}\\s*\\(\\s*(\\d+)\\s*\\)\\s*\\]\\s*\\(\\s*${dec}\\s*\\(\\s*(\\d+)\\s*\\)\\s*\\)`,
    "g",
  );
  for (const match of segment.matchAll(createRe)) {
    if (strings[Number(match[2])] !== "createElement") continue;
    const name = match[1] as string;
    if (elementsByVar.has(name)) continue;
    elementsByVar.set(name, createElement(strings[Number(match[3])] as string));
  }

  // className
  for (const match of segment.matchAll(
    /([A-Za-z_$][\w$]*)\s*\.className\s*=\s*([^;]+);/g,
  )) {
    const element = elementsByVar.get(match[1] as string);
    if (element === undefined) continue;
    try {
      const value = evaluateExpression(match[2] as string, env);
      element.className = String(value);
      element.classes = element.className.split(/\s+/).filter(Boolean);
    } catch {
      // ignore
    }
  }

  // id（选择器需要 #id 匹配）
  for (const match of segment.matchAll(
    /([A-Za-z_$][\w$]*)\s*\.id\s*=\s*([^;]+);/g,
  )) {
    const element = elementsByVar.get(match[1] as string);
    if (element === undefined) continue;
    try {
      element.id = String(evaluateExpression(match[2] as string, env));
    } catch {
      // ignore
    }
  }

  // setAttribute(name, value)：属性选择器 [attr="…"] 需要
  for (const match of segment.matchAll(/([A-Za-z_$][\w$]*)\.setAttribute\(/g)) {
    const element = elementsByVar.get(match[1] as string);
    if (element === undefined) continue;
    // 参数里还有解码调用（自带括号），不能用 [^)]+ 截断，手动找配对的右括号。
    const open = (match.index ?? 0) + match[0].length - 1;
    let depth = 0;
    let close = -1;
    for (let i = open; i < segment.length; i += 1) {
      const ch = segment[i] as string;
      if (ch === "(") depth += 1;
      else if (ch === ")") {
        depth -= 1;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    if (close < 0) continue;
    const args = splitTopLevel(segment.slice(open + 1, close), ",");
    if (args.length !== 2) continue;
    try {
      const name = String(evaluateExpression(args[0] as string, env));
      const value = String(evaluateExpression(args[1] as string, env));
      element.attrs[name] = value;
    } catch {
      // ignore
    }
  }

  // style.cssText
  for (const match of segment.matchAll(
    /([A-Za-z_$][\w$]*)\s*\.style\.cssText\s*=\s*([^;]+);/g,
  )) {
    const element = elementsByVar.get(match[1] as string);
    if (element === undefined) continue;
    try {
      const value = evaluateExpression(match[2] as string, env);
      element.inline = parseDeclarations(String(value));
    } catch {
      // ignore
    }
  }

  // textContent：<style> 元素里是 CSS 规则文本
  for (const match of segment.matchAll(
    /([A-Za-z_$][\w$]*)\s*\.textContent\s*=\s*([^;]+);/g,
  )) {
    const element = elementsByVar.get(match[1] as string);
    if (element === undefined) continue;
    try {
      const value = String(evaluateExpression(match[2] as string, env));
      element.text = value;
      if (element.tag === "style") styleTexts.push(value);
    } catch {
      // ignore
    }
  }

  // appendChild：建立父子与兄弟关系
  for (const match of segment.matchAll(
    /([A-Za-z_$][\w$]*)\s*\.appendChild\(\s*([A-Za-z_$][\w$]*)\s*\)/g,
  )) {
    const parent = elementsByVar.get(match[1] as string);
    const child = elementsByVar.get(match[2] as string);
    if (parent === undefined || child === undefined) continue;
    if (child.parent !== null) continue;
    child.parent = parent;
    parent.children.push(child);
  }

  // 读数：<var>=<element>[dec(prop)]
  let target: MiniElement | undefined;
  const readRe = new RegExp(
    `([A-Za-z_$][\\w$]*)\\s*=\\s*([A-Za-z_$][\\w$]*)\\s*\\[\\s*${dec}\\s*\\(\\s*(\\d+)\\s*\\)\\s*\\]`,
    "g",
  );
  for (const match of segment.matchAll(readRe)) {
    const prop = strings[Number(match[3])];
    if (prop !== "offsetWidth" && prop !== "clientWidth") continue;
    const element = elementsByVar.get(match[2] as string);
    if (element === undefined) continue;
    target = element;
    break;
  }
  if (target === undefined) throw new Error("未找到布局测量的目标元素");

  const rules: CssRule[] = [];
  for (const text of styleTexts) rules.push(...parseStyleSheet(text));

  const ctx: LayoutContext = {
    rules,
    styles: new Map(),
    widths: new Map(),
  };
  // 测量参数需要确定；上一步不区分是 offsetWidth 还是 clientWidth。
  // 重新解析一次读数以决定用哪个。
  let prop = "offsetWidth";
  for (const match of segment.matchAll(readRe)) {
    const candidate = strings[Number(match[3])];
    if (candidate === "offsetWidth" || candidate === "clientWidth") {
      prop = candidate;
      break;
    }
  }
  return measureBox(target, prop, ctx);
}

/* ========================================================================== */
/* wasm、字符串方法、种子哈希、导入函数                                        */
/* ========================================================================== */

function extractWasm(js: string): Uint8Array {
  const call =
    /atob\(\s*([A-Za-z_$][\w$]*(?:\s*\+\s*[A-Za-z_$][\w$]*)+)\s*\)/.exec(js);
  if (call === null) {
    throw new Error("未找到 v6+ 的 atob(分片拼接) 调用，无法提取 Wasm");
  }
  const names = (call[1] as string).split("+").map((name) => name.trim());
  let base64 = "";
  for (const name of names) {
    // 分片写在同一个 var 语句里：var A='…',B='…',C='…'。
    const definition = new RegExp(
      `(?:var\\s+|,\\s*)${escapeRegExp(name)}\\s*=\\s*'([^']*)'`,
    ).exec(js);
    if (definition === null) throw new Error(`未找到 wasm 分片 ${name}`);
    base64 += definition[1] as string;
  }

  const loop = /charCodeAt\([^)]*\)\^([\w$]+);\1=\(\1\+(\d+)\)&255/.exec(js);
  const startMatch =
    /new Uint8Array\([^)]*\.length\),[\w$]+=0,([\w$]+)=(\d+);/.exec(js);
  if (loop === null || startMatch === null) {
    throw new Error("未解析到 v6+ wasm 的流异或参数");
  }
  let mask = Number(startMatch[2]);
  const step = Number(loop[2]);

  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = (binary.charCodeAt(i) ^ mask) & 0xff;
    mask = (mask + step) & 0xff;
  }
  return bytes;
}

const SEED_RE =
  /var\s+([A-Za-z_$][\w$]*)\s*=\s*\(function\(\)\s*\{\s*var\s+([A-Za-z_$][\w$]*)\s*=\s*(-?\d+)\s*;\s*for\s*\(\s*var\s+([A-Za-z_$][\w$]*)\s*=\s*0\s*;\s*\4\s*<\s*([A-Za-z_$][\w$]*)\s*\.length\s*;\s*\4\s*\+\+\s*\)\s*\{([\s\S]*?)\}\s*return\s+([A-Za-z_$][\w$]*)\s*\|\s*0\s*;\s*\}\)\(\)\s*;/;

/** v6+ 的种子哈希：k25 逐项混合，循环体公式由表达式求值器执行。 */
export function v6Seed(js: string, values: readonly number[]): number {
  const match = SEED_RE.exec(js);
  if (match === null) throw new Error("未解析到 v6+ 的种子哈希");
  const stateVar = match[2] as string;
  const initial = Number(match[3]);
  const loopVar = match[4] as string;
  const arrayName = match[5] as string;
  const body = match[6] as string;

  let state = initial | 0;
  for (let index = 0; index < values.length; index += 1) {
    const env: EvalEnv = {
      Math: { imul: Math.imul },
      [arrayName]: values,
      [loopVar]: index,
      [stateVar]: state,
    };
    runStatements(body, env);
    state = Number(env[stateVar]) | 0;
  }
  return state | 0;
}

interface RawImportFunction {
  params: string[];
  body: string;
}

/** v6+ 的导入函数：2 参/3 参、闭包在 k25 上的随机名函数。 */
export function v6Imports(js: string, values: readonly number[]): V6Imports {
  const arrayName = findKArray(js);
  const three: RawImportFunction[] = [];
  const two: RawImportFunction[] = [];
  for (const match of js.matchAll(/function\s*\(([^()]*)\)\s*\{([^{}]*)\}/g)) {
    const params = (match[1] as string)
      .split(",")
      .map((param) => param.trim())
      .filter((param) => param.length > 0);
    const body = match[2] as string;
    if (params.length !== 2 && params.length !== 3) continue;
    if (!body.includes(`${arrayName}[`) || !body.includes(".length")) continue;
    const entry: RawImportFunction = { params, body };
    if (params.length === 3) three.push(entry);
    else two.push(entry);
  }
  const threeFn = three[0];
  const twoFn = two[0];
  if (threeFn === undefined || twoFn === undefined) {
    throw new Error("未找到 v6+ 的两个导入函数");
  }

  const compile = (
    info: RawImportFunction,
  ): ((...args: number[]) => number) => {
    return (...args: number[]): number => {
      const env: EvalEnv = {
        Math: { imul: Math.imul },
        [arrayName]: values,
      };
      info.params.forEach((param, index) => {
        env[param] = args[index];
      });
      try {
        runStatements(info.body, env);
      } catch (error) {
        if (error instanceof ReturnSignal) {
          return Number(error.value) | 0;
        }
        throw error;
      }
      return 0;
    };
  };

  const threeFnCompiled = compile(threeFn);
  const twoFnCompiled = compile(twoFn);
  return {
    hulj: threeFnCompiled,
    xugo: twoFnCompiled,
  };
}

/* ========================================================================== */
/* 总入口                                                                     */
/* ========================================================================== */

interface ParsedModern {
  strings: string[];
  values: number[];
  wasmBytes: Uint8Array;
  runExport: string;
  ckeyLength: number;
  vkeyLength: number;
  vkeyOffset: number;
}

/** 从两条 `for(...<N;...)` 读取循环解析 ckey/vkey 长度与偏移（vkey 长度会随 IP 位数变化）。 */
function parseKeyLengths(js: string): {
  ckeyLength: number;
  vkeyLength: number;
  vkeyOffset: number;
} {
  const loopRe =
    /for\s*\(\s*([A-Za-z_$][\w$]*)\s*=\s*0\s*;\s*\1\s*<\s*(\d+)\s*;\s*\1\s*\+\+\s*\)\s*[A-Za-z_$][\w$]*\s*\+=\s*String\.fromCharCode\(\s*[A-Za-z_$][\w$]*\s*\[\s*[A-Za-z_$][\w$]*\s*\+([^\]]+)\]\)/g;
  let ckeyLength = -1;
  let vkeyLength = -1;
  let vkeyOffset = -1;
  for (const match of js.matchAll(loopRe)) {
    const length = Number(match[2]);
    const rest = (match[3] as string).trim();
    const offsetMatch = /^(\d+)\+/.exec(rest);
    if (offsetMatch !== null) {
      vkeyOffset = Number(offsetMatch[1]);
      vkeyLength = length;
    } else if (ckeyLength < 0) {
      ckeyLength = length;
    }
  }
  if (ckeyLength < 0 || vkeyLength < 0 || vkeyOffset < 0) {
    throw new Error("未解析到 ckey/vkey 的读取长度");
  }
  return { ckeyLength, vkeyLength, vkeyOffset };
}

function expandDecoderCalls(
  text: string,
  decoderName: string,
  strings: readonly string[],
): string {
  const re = new RegExp(
    `${escapeRegExp(decoderName)}\\s*\\(\\s*(\\d+)\\s*\\)`,
    "g",
  );
  return text.replace(
    re,
    (_whole, index: string) => strings[Number(index)] ?? "",
  );
}

function parseModern(js: string): ParsedModern {
  const decoder = findDecoder(js);
  const decoderName = decoder.name;
  const strings = decoder.strings;
  const arrayName = findKArray(js);
  const seedMatch = SEED_RE.exec(js);
  if (seedMatch === null) throw new Error("未找到 v6+ 的种子哈希");
  const seedStart = seedMatch.index;

  const assignRe = new RegExp(
    `\\b${escapeRegExp(arrayName)}\\s*\\[\\s*(\\d+)\\s*\\]\\s*=\\s*\\(function\\(\\)\\s*\\{`,
    "g",
  );
  const starts = [...js.matchAll(assignRe)].map((match) => ({
    index: match.index,
    slot: Number(match[1]),
  }));
  if (starts.length === 0) throw new Error("未找到指纹数组赋值");

  interface Segment {
    slot: number;
    text: string;
    kind: "canvas" | "layout" | "formula";
  }
  const segments: Segment[] = [];
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i] as { index: number; slot: number };
    const next = starts[i + 1];
    const end = next === undefined ? seedStart : next.index;
    const text = js.slice(start.index, end);
    const decoded = expandDecoderCalls(text, decoderName, strings);
    let kind: Segment["kind"];
    if (decoded.includes("getContext")) kind = "canvas";
    else if (text.includes(".style.cssText") || text.includes(".textContent"))
      kind = "layout";
    else if (text.includes("isPrototypeOf") || text.includes(".protocol"))
      kind = "formula";
    else throw new Error(`无法识别的指纹检测段（下标 ${start.slot}）`);
    segments.push({ slot: start.slot, text, kind });
  }

  const values = new Array<number>(5).fill(0);
  const canvasSegment = segments.find((segment) => segment.kind === "canvas");
  if (canvasSegment === undefined) throw new Error("缺少画布指纹检测");
  const canvas = canvasValue(canvasSegment.text, decoderName, strings);
  values[canvasSegment.slot] = canvas.value;

  for (const segment of segments) {
    if (segment.kind === "canvas") continue;
    values[segment.slot] =
      segment.kind === "formula"
        ? formulaValue(segment.text, decoderName, strings)
        : measureSegment(
            segment.text,
            decoderName,
            strings,
            canvas.redVar,
            canvas.red,
          );
  }

  const wasmBytes = extractWasm(js);
  const runExportMatch = new RegExp(
    `exports\\s*\\[\\s*${escapeRegExp(decoderName)}\\s*\\(\\s*(\\d+)\\s*\\)\\s*\\]\\s*\\(`,
  ).exec(js);
  if (runExportMatch === null) throw new Error("未找到 v6+ wasm 的导出函数名");
  const runExport = strings[Number(runExportMatch[1])];
  if (runExport === undefined) throw new Error("导出函数名索引越界");

  const keyLengths = parseKeyLengths(js);
  return { strings, values, wasmBytes, runExport, ...keyLengths };
}

/** 解析 v6+（含 v7）脚本：字符串表、k25 指纹与 wasm 字节。 */
export function parseV6Script(js: string): V6Script {
  return parseModern(js);
}
