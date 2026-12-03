/**
 * 从完整性检查 JS 中自动推导正常浏览器的指纹期望值，并提供 DJB2 哈希。
 *
 * 推导规则与 Kotlin 版 `JsFingerprintExtractor.kt` 一致：
 *  - `gridWidth  = width - leftCol - rightCol`
 *    （取自含 grid-template-columns 的 style.cssText）
 *  - `cssWidth   = 高优先级 (#id .class) 规则的 width`
 *    （取自含 !important 的 textContent）
 *  - `canvasOk   = true`（正常浏览器返回 83927）
 *  - `domOk      = true`（正常浏览器返回 61934）
 *  - `extraMagics` = 其余 `条件 ? 魔数 : 0` 的魔数，按出现顺序（例如 location 检测的 71923）
 *
 * 三个已知版本的提取结果：
 *  - #1：gridWidth=145, cssWidth=154
 *  - #3：gridWidth=132, cssWidth=179
 *  - #4：gridWidth=161, cssWidth=174, extraMagics=[71923]（新增 location 检测段）
 */
export interface FingerprintParams {
  gridWidth: number;
  canvasOk: boolean;
  domOk: boolean;
  cssWidth: number;
  extraMagics: number[];
}

/** 正常浏览器 canvas 检测命中的魔数。 */
export const CANVAS_MAGIC = 83927;

/** 正常浏览器 DOM 检测命中的魔数。 */
export const DOM_MAGIC = 61934;

const GRID_CSS_TEXT =
  /\.style\.cssText\s*=\s*'([^']*grid-template-columns[^']*)'/;
const CSS_TEXT_TEXT = /\.textContent\s*=\s*'([^']*!important[^']*)'/;
const COLUMNS = /grid-template-columns:\s*(\d+)px\s+1fr\s+(\d+)px/;
const GRID_WIDTH = /(?<!min-)width:\s*(\d+)px/;
const HIGH_PRIORITY_RULE =
  /#[\w-]+\s+\.[\w-]+\s*\{\s*width\s*:\s*(\d+)px\s*!important/;
const FIRST_WIDTH = /width\s*:\s*(\d+)px/;

/**
 * 指纹串里每一项检测命中时返回的魔数，形如 `(cond)?83927:0`。
 *
 * 只认 4 位以上的常量，避免把压缩代码里 `x?1:0` 之类误判成检测项；
 * 前两个依次是 canvas / dom 检测，其余都算追加段。
 */
const MAGIC = /\?\s*(\d{4,})\s*:\s*0/g;

/** 指纹串头部固定两个检测项（canvas / dom）。 */
const HEAD_MAGIC_COUNT = 2;

/** 推导正常浏览器的指纹期望值；任何一步解析失败都抛出中文错误。 */
export function extractFingerprint(js: string): FingerprintParams {
  return {
    gridWidth: extractGridWidth(js),
    canvasOk: true,
    domOk: true,
    cssWidth: extractCssWidth(js),
    extraMagics: extractMagics(js).slice(HEAD_MAGIC_COUNT),
  };
}

/** 按出现顺序取出全部 `?魔数:0` 常量。 */
export function extractMagics(js: string): number[] {
  const magics: number[] = [];
  for (const match of js.matchAll(MAGIC)) {
    const value = toIntOrNull(match[1]);
    if (value !== null) magics.push(value);
  }
  return magics;
}

/**
 * JS 端 `__()` 使用的 DJB2 变体哈希。
 *
 * JS 代码：
 * ```
 * h = 5381
 * h = ((h << 5) + h) + charCode
 * h = h & 0xFFFFFFFF
 * ```
 *
 * 等价于 `h = (h * 33 + charCode) mod 2^32`；每一步都按 32 位无符号回绕，
 * 最后转成有符号 i32（Wasm 侧接收的就是这个值）。
 */
export function djb2Hash(text: string): number {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  }
  return hash | 0;
}

/**
 * 把浏览器完整性检测结果拼成字符串再哈希。
 *
 * 顺序与 JS 端完全一致：`gridWidth|canvasMagic|domMagic|cssWidth|[extra...]`。
 * 末尾的 extraMagics 对应站点后续追加的检测段（如 location 检测的 71923）。
 */
export function envHash(params: FingerprintParams): number {
  const parts = [
    String(params.gridWidth),
    String(params.canvasOk ? CANVAS_MAGIC : 0),
    String(params.domOk ? DOM_MAGIC : 0),
    String(params.cssWidth),
    ...params.extraMagics.map((magic) => String(magic)),
  ];
  return djb2Hash(parts.join("|"));
}

function extractGridWidth(js: string): number {
  const cssTextMatch = js.match(GRID_CSS_TEXT);
  if (cssTextMatch === null) {
    throw new Error("未找到含 grid-template-columns 的 style.cssText");
  }
  const cssText = cssTextMatch[1];

  const columns = cssText.match(COLUMNS);
  if (columns === null) {
    throw new Error("未解析到 grid-template-columns: Npx 1fr Mpx");
  }
  const left = Number(columns[1]);
  const right = Number(columns[2]);

  const widthMatch = cssText.match(GRID_WIDTH);
  if (widthMatch === null) {
    throw new Error("未解析到 grid 测试的 width:Npx");
  }
  const total = Number(widthMatch[1]);

  return total - left - right;
}

function extractCssWidth(js: string): number {
  const textMatch = js.match(CSS_TEXT_TEXT);
  if (textMatch === null) {
    throw new Error("未找到含 !important 的 textContent");
  }
  const cssText = textMatch[1];

  const highPriority = cssText.match(HIGH_PRIORITY_RULE);
  if (highPriority !== null) return Number(highPriority[1]);

  const firstWidth = cssText.match(FIRST_WIDTH);
  if (firstWidth !== null) return Number(firstWidth[1]);

  throw new Error("未能从 CSS 规则中提取宽度");
}

/** 等价于 Kotlin 的 String.toIntOrNull。 */
function toIntOrNull(text: string): number | null {
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return value <= 2147483647 ? value : null;
}

/**
 * v5 完整性检查脚本的结构：
 *
 * ```js
 * var M=[gridWidth, 12067*5*el+3, 13899*3*el+0, cssWidth, 17175*5*el+4];
 * var s=(function(m){var h=0x811c9dc5;for(var k=0;k<m.length;k++){
 *   h=Math.imul(h^m[k],16777619);h=(h<<13)|(h>>>19);}return h|0;})(M);
 * ```
 *
 * 与 v4 的区别：
 *  - 指纹不再拼成字符串，而是按顺序收集成数字数组 `M`；
 *  - `grid-template-columns` 改成单独的 `p.style.gridTemplateColumns` 赋值；
 *  - 种子哈希从 DJB2 换成 FNV-1a，并按 13 位循环移位；
 *  - wasm 通过 `env.step` 导入按 `M[i % M.length]` 混入指纹。
 */
const ARRAY_SCRIPT = /var\s+M\s*=\s*\[/;
const ARRAY_MAGIC = /\(\s*(\d+)\s*\*\s*(\d+)\s*\*el\s*\+\s*(\d+)\s*\)/g;
const ARRAY_GRID_CSS = /\.style\.cssText\s*=\s*'([^']*display:grid[^']*)'/;
const ARRAY_GRID_COLUMNS =
  /\.style\.gridTemplateColumns\s*=\s*'(\d+)px\s+1fr\s+(\d+)px'/;
const ARRAY_CSS_TEXT = /\.textContent\s*=\s*'([^']*!important[^']*)'/;
const ARRAY_HIGH_RULE =
  /#[\w-]+\s*(?:>|\s)\s*\.[\w-]+\s*\{[^}]*?width\s*:\s*(\d+)px\s*!important/;

/** 浏览器里 `window.Node.ELEMENT_NODE` 恒为 1，魔数表达式按 `el = 1` 计算。 */
const ELEMENT_NODE = 1;

/** 是否为 v5（数组指纹 + FNV）脚本。 */
export function isFingerprintArrayScript(js: string): boolean {
  return ARRAY_SCRIPT.test(js);
}

/**
 * 提取 v5 的指纹数组 `M`，顺序与脚本一致：
 * `[gridWidth, canvas, dom, cssWidth, ...追加检测]`。
 */
export function extractFingerprintValues(js: string): number[] {
  const cssTextMatch = ARRAY_GRID_CSS.exec(js);
  if (cssTextMatch === null) {
    throw new Error("未找到 grid 测试的 style.cssText");
  }
  const cssText = cssTextMatch[1];
  const widthMatch = cssText.match(GRID_WIDTH);
  if (widthMatch === null) {
    throw new Error("未解析到 grid 测试的 width:Npx");
  }
  const columns = ARRAY_GRID_COLUMNS.exec(js);
  if (columns === null) {
    throw new Error("未解析到 gridTemplateColumns: Npx 1fr Mpx");
  }
  const gridWidth =
    Number(widthMatch[1]) - Number(columns[1]) - Number(columns[2]);

  const cssWidth = extractArrayCssWidth(js);

  const magics: number[] = [];
  for (const match of js.matchAll(ARRAY_MAGIC)) {
    magics.push(
      Number(match[1]) * Number(match[2]) * ELEMENT_NODE + Number(match[3]),
    );
  }
  if (magics.length < 3) {
    throw new Error("未能从完整性检查脚本中提取检测魔数");
  }

  return [gridWidth, magics[0], magics[1], cssWidth, ...magics.slice(2)];
}

function extractArrayCssWidth(js: string): number {
  const textMatch = ARRAY_CSS_TEXT.exec(js);
  if (textMatch === null) {
    throw new Error("未找到含 !important 的 textContent");
  }
  const cssText = textMatch[1];
  const highPriority = cssText.match(ARRAY_HIGH_RULE);
  if (highPriority !== null) return Number(highPriority[1]);
  const firstWidth = cssText.match(FIRST_WIDTH);
  if (firstWidth !== null) return Number(firstWidth[1]);
  throw new Error("未能从 CSS 规则中提取宽度");
}

/**
 * v5 种子：FNV-1a 变体。
 *
 * ```js
 * var h=0x811c9dc5;
 * for (var k=0;k<m.length;k++){h=Math.imul(h^m[k],16777619);h=(h<<13)|(h>>>19);}
 * return h|0;
 * ```
 */
export function fnv1a32(values: readonly number[]): number {
  let hash = 0x811c9dc5 | 0;
  for (const value of values) {
    hash = Math.imul(hash ^ value, 16777619);
    hash = (hash << 13) | (hash >>> 19);
  }
  return hash | 0;
}
