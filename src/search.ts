import type { DomQueries, SearchOptions, SearchResult } from "@plugscape/sdk";
import { SITE_URL } from "./consts.ts";
import { requestDom } from "./http.ts";
import { logFailure, logStep, truncate } from "./logging.ts";
import { CARD_FIELDS, parseCardRows } from "./media.ts";

/**
 * 只在搜索结果容器内取卡片；无结果时站点不输出该容器，
 * 查询自然返回空列表，不会把轮播和侧栏的卡片当成结果。
 */
const SEARCH_QUERIES = {
  cards: {
    select: "#body #content .search-listing-content .video-item",
    fields: CARD_FIELDS,
  },
} as const satisfies DomQueries;

/**
 * 站点搜索：`GET /?s=<关键词>`，结果在 `.search-listing-content` 里。
 * 站点搜索不分页，第二页起返回空列表，避免重复展示第一页结果。
 */
export async function search(
  query: string,
  options?: SearchOptions,
): Promise<SearchResult> {
  const keyword = query.trim();
  if (!keyword) return { items: [], hasMore: false, title: "搜索结果" };

  const page = options?.page ?? 1;
  if (page > 1) return { items: [], hasMore: false, title: "搜索结果" };

  const started = Date.now();
  try {
    const data = await requestDom(
      `${SITE_URL}/?s=${encodeURIComponent(keyword)}`,
      SEARCH_QUERIES,
      { referer: `${SITE_URL}/` },
    );
    const items = parseCardRows(data.cards);
    logStep("search", "搜索完成", {
      keyword: truncate(keyword, 30),
      items: items.length,
      elapsedMs: Date.now() - started,
    });
    return {
      items,
      hasMore: false,
      title: "搜索结果",
      layout: "wide",
    };
  } catch (error) {
    logFailure("search", "搜索", error, {
      keyword: truncate(keyword, 30),
      elapsedMs: Date.now() - started,
    });
    throw error;
  }
}
