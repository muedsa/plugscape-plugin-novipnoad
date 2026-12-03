import {
  type DomQueries,
  type DomResult,
  type DomRow,
  dom,
} from "@plugscape/sdk";

const WHITESPACE = /[\s\u00a0]+/g;

/** 页面文本统一压缩空白，卡片标题和简介都使用这份结果。 */
export function normalizeText(value: string | null | undefined): string {
  return (value ?? "").replace(WHITESPACE, " ").trim();
}

/**
 * 在宿主 DOM 中执行声明式查询。
 *
 * 解析与查询都在宿主侧完成，插件只拿到抽取后的字段，
 * 不再把 HTML 解析成 JS 对象，也不依赖任何第三方解析库。
 */
export function extractDom<Q extends DomQueries>(
  source: string,
  queries: Q,
  baseUrl: string,
): Promise<DomResult<Q>> {
  return dom.extract(source, queries, { baseUrl });
}

/** 读取 `DomRow` 里的文本字段；缺失或不是字符串时返回空串。 */
export function rowText(value: DomRow[keyof DomRow] | undefined): string {
  return typeof value === "string" ? value : "";
}

/** 读取 `DomRow` 里的子列表；缺失或不是数组时返回空数组。 */
export function rowList(value: DomRow[keyof DomRow] | undefined): DomRow[] {
  return Array.isArray(value) ? value : [];
}
