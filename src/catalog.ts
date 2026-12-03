import {
  type CatalogConfig,
  type CatalogPage,
  type DomQueries,
  SourceError,
} from "@plugscape/sdk";
import { SITE_URL } from "./consts.ts";
import { rowText } from "./html.ts";
import { requestDom } from "./http.ts";
import { logFailure, logStep } from "./logging.ts";
import { CARD_FIELDS, parseCardRows } from "./media.ts";

/** 站点分类，取值与 URL 路径一致。 */
const CATEGORIES = [
  { label: "电影", value: "movie", selected: true },
  { label: "剧集", value: "tv" },
  { label: "动画", value: "anime" },
  { label: "综艺", value: "shows" },
  { label: "音乐", value: "music" },
  { label: "短片", value: "short" },
  { label: "其他", value: "other" },
] as const;

/** 站点排序参数 `orderby`。 */
const ORDERS = [
  { label: "时间", value: "date", selected: true },
  { label: "标题", value: "title" },
  { label: "浏览量", value: "view" },
  { label: "点赞", value: "like" },
  { label: "评论", value: "comment" },
] as const;

const DEFAULT_CATEGORY = "movie";
const DEFAULT_ORDER = "date";

const CATALOG_QUERIES = {
  listing: { select: "#body #content .video-listing-content", limit: 1 },
  cards: {
    select: "#body #content .video-listing-content .video-item",
    fields: CARD_FIELDS,
  },
  nextHref: {
    select: "#content .wp-pagenavi .nextpostslink[href]",
    limit: 1,
    fields: { href: { read: "attr", attr: "href" } },
  },
} as const satisfies DomQueries;

/** 详情页路径的第一段就是分类，用它拒绝不属于本站的资源地址。 */
export const CATEGORY_VALUES: readonly string[] = CATEGORIES.map(
  (category) => category.value,
);

export function catalogConfig(): CatalogConfig {
  return {
    groups: [
      {
        key: "category",
        title: "类型",
        required: true,
        options: CATEGORIES.map((category) => ({
          label: category.label,
          value: category.value,
          selected: "selected" in category,
        })),
      },
      {
        key: "orderby",
        title: "排序",
        required: true,
        options: ORDERS.map((order) => ({
          label: order.label,
          value: order.value,
          selected: "selected" in order,
        })),
      },
    ],
  };
}

function pickCategory(value: string | undefined): string {
  if (!value) return DEFAULT_CATEGORY;
  const found = CATEGORIES.find((category) => category.value === value);
  if (!found) {
    throw new SourceError("NOT_FOUND", `未知分类：${value}`);
  }
  return found.value;
}

function pickOrder(value: string | undefined): string {
  if (!value) return DEFAULT_ORDER;
  const found = ORDERS.find((order) => order.value === value);
  if (!found) {
    throw new SourceError("NOT_FOUND", `未知排序：${value}`);
  }
  return found.value;
}

function parseCursor(cursor: string | undefined): number {
  const page = Number(cursor ?? "1");
  return Number.isInteger(page) && page > 0 ? page : 1;
}

/**
 * 目录页地址。站点首页的目录链接是 `/<category>/?orderby=...`，
 * 从第 2 页起才是 `/<category>/page/<n>/?orderby=...`。
 */
function catalogUrl(category: string, orderby: string, page: number): string {
  if (page <= 1) {
    return `${SITE_URL}/${category}/?orderby=${orderby}`;
  }
  return `${SITE_URL}/${category}/page/${page}/?orderby=${orderby}`;
}

/**
 * 从分页栏的「下一页」链接里读出页码。
 * Kotlin 原实现在找不到链接时回退成 1，会让宿主反复请求第一页；这里改为返回 null 表示末页。
 */
export function parseNextPage(
  href: string,
  currentPage: number,
): number | null {
  const match = /\/page\/(\d+)/.exec(href);
  if (!match) return null;
  const page = Number(match[1]);
  if (!Number.isInteger(page) || page <= currentPage) return null;
  return page;
}

/** 目录：按类型与排序加载一页卡片，`next` 为下一页页码。 */
export async function catalog(
  selection: Record<string, string[]>,
  cursor?: string,
): Promise<CatalogPage> {
  const started = Date.now();
  let category = "";
  let orderby = "";
  let page = 1;
  try {
    category = pickCategory(selection?.category?.[0]);
    orderby = pickOrder(selection?.orderby?.[0]);
    page = parseCursor(cursor);

    const data = await requestDom(
      catalogUrl(category, orderby, page),
      CATALOG_QUERIES,
      { referer: `${SITE_URL}/` },
    );
    const items = parseCardRows(data.cards);
    const next = data.nextHref[0]
      ? parseNextPage(rowText(data.nextHref[0].href), page)
      : null;
    // 列表为空但页面正常时通常是该分类/页码确实没有内容，日志里留下面包屑。
    logStep("catalog", "目录加载完成", {
      category,
      orderby,
      page,
      items: items.length,
      hasListing: data.listing.length > 0,
      next,
      elapsedMs: Date.now() - started,
    });
    return {
      items,
      next: next === null ? null : String(next),
    };
  } catch (error) {
    logFailure("catalog", "目录", error, {
      category: category || null,
      orderby: orderby || null,
      page,
      elapsedMs: Date.now() - started,
    });
    throw error;
  }
}
