import { normalizeText } from "./html.ts";

/** 拆分后的标题。 */
export interface ParsedTitle {
  /** 去掉前缀 / 后缀【】后的正题。 */
  title: string;
  /** 前缀【】里的内容，通常是类型（如 `历史/奇幻`）；没有则为空串。 */
  subtitle: string;
}

/** 标题开头的【类型】前缀。 */
const PREFIX = /^【([^】]+)】/;

/** 标题末尾的一个或多个【】后缀（字幕、更新状态等）。 */
const SUFFIX = /(?:\s*【[^】]*】)+\s*$/;

/**
 * 智能拆分站点标题。
 *
 * 站点标题形如 `【历史/奇幻】奥德赛 (2026)【中英字幕】`：
 *  - 前缀 `【历史/奇幻】` 作为子标题；
 *  - 中间 `奥德赛 (2026)` 作为标题；
 *  - 结尾的 `【中英字幕】` 直接丢弃。
 *
 * 没有前缀时只去掉结尾后缀；整条标题只有【】时原样返回，避免出现空标题。
 */
export function parseTitle(raw: string): ParsedTitle {
  const text = normalizeText(raw);
  const prefix = PREFIX.exec(text);
  if (prefix === null) {
    return { title: stripSuffix(text) || text, subtitle: "" };
  }

  const rest = stripSuffix(text.slice(prefix[0].length));
  if (rest.length === 0) {
    return { title: text, subtitle: "" };
  }
  return { title: rest, subtitle: prefix[1].trim() };
}

function stripSuffix(text: string): string {
  return text.replace(SUFFIX, "").trim();
}

/** 结尾的括号补充说明，例如 `(2026)`、`(8集全)`。 */
const TRAILING_PAREN = /[\s]*[（(][^）)]*[）)]\s*$/;

/** 结尾的状态词，例如 `完结`、`已完结`、`全剧终`。 */
const TRAILING_STATUS = /\s*(?:已完结|完结|全剧终)\s*$/;

/** 结尾的纯数字，例如 `2026`、`07`。 */
const TRAILING_NUMBER = /\s+\d+\s*$/;

/** 结尾的「数字-数字」，例如 `07-08`、`01-12`。 */
const TRAILING_RANGE = /\s+\d+\s*-\s*\d+\s*$/;

/**
 * 去掉匹配用的结尾信息：状态词、括号说明、纯数字、数字-数字。
 *
 * 只处理空格分隔的结尾词，避免误伤 `误杀瞒天记3` 这类名字里的数字；
 * 规则循环执行，直到没有可去掉的结尾（如 `流人 第六季 06 完结` → `流人 第六季`）。
 */
export function stripMatchSuffix(title: string): string {
  let current = normalizeText(title);
  for (;;) {
    const next = current
      .replace(TRAILING_STATUS, "")
      .replace(TRAILING_PAREN, "")
      .replace(TRAILING_NUMBER, "")
      .replace(TRAILING_RANGE, "")
      .trim();
    if (next === current) return current;
    if (next.length === 0) return title;
    current = next;
  }
}

/**
 * 单集作品的集数：去掉结尾状态词后，标题结尾是纯数字时取该数字。
 * 例：`某剧 07` → 7、`流人 第六季 06 完结` → 6；`奥德赛 (2026)` → null。
 */
export function trailingEpisodeNumber(title: string): number | null {
  const text = normalizeText(title).replace(TRAILING_STATUS, "").trim();
  const match = /\s(\d+)\s*$/.exec(text);
  if (match === null) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** 多集作品：从剧集标题里取第一个数字，例如 `E02` → 2、`E08 End` → 8。 */
export function episodeNumberFrom(text: string): number | null {
  const match = /\d+/.exec(text);
  if (match === null) return null;
  const value = Number(match[0]);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}
