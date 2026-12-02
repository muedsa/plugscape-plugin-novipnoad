import type { SearchOptions, SearchResult } from "@plugscape/sdk";
import { SITE_URL } from "./consts.ts";
import { requestHtml } from "./http.ts";
import { logFailure, logStep, truncate } from "./logging.ts";
import { parseCards } from "./media.ts";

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
    const document = await requestHtml(
      `${SITE_URL}/?s=${encodeURIComponent(keyword)}`,
      { referer: `${SITE_URL}/` },
    );
    // 无结果时站点不输出 `.search-listing-content`；此时不要解析整页，
    // 否则会把轮播和侧栏的无关卡片当成搜索结果。
    const scope = document.selectFirst(
      "#body #content .search-listing-content",
    );
    const items = scope ? parseCards(scope) : [];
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
