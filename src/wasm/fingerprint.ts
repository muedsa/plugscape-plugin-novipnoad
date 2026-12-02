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
