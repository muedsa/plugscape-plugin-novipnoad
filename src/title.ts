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
