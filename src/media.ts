import type { DomField, DomRow, MediaRow, MediaSummary } from "@plugscape/sdk";
import { CARD_ASPECT, IMAGE_HEADERS, SITE_URL } from "./consts.ts";
import { normalizeText, rowList, rowText } from "./html.ts";
import { absolutizeUrl, toPath } from "./util.ts";

/**
 * 卡片字段查询，首页、目录和搜索共用同一套选择器。
 * 封面真实地址在 `data-original`，个别模板才用 `data-src` 或 `src`。
 */
export const CARD_FIELDS = {
  href: { select: ".item-thumbnail a", read: "absUrl", attr: "href" },
  title: { select: ".item-head h3", read: "text" },
  cover: {
    select: ".item-thumbnail img",
    read: "absUrl",
    attr: ["data-original", "data-src", "src"],
  },
  subtitle: { select: ".blog-excerpt", read: "text" },
} as const satisfies Record<string, DomField>;

/**
 * 把宿主抽取出的卡片行转成作品摘要。
 * 作品 ID 使用详情页路径，跨站点域名变化后收藏和播放记录仍然匹配；
 * 站点图片有防盗链，封面必须带上 Referer 与 UA。
 */
export function parseCardRows(rows: readonly DomRow[]): MediaSummary[] {
  const cards: MediaSummary[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const href = rowText(row.href).trim();
    const title = normalizeText(rowText(row.title));
    if (!href || !title) continue;

    const id = toPath(href);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const coverUrl = rowText(row.cover).trim();
    // 搜索结果的卡片带一段摘要，首页和目录没有。
    const subtitle = normalizeText(rowText(row.subtitle));

    cards.push({
      id,
      title,
      ...(subtitle ? { subtitle } : {}),
      ...(coverUrl
        ? {
            cover: {
              url: absolutizeUrl(coverUrl, SITE_URL),
              aspect: CARD_ASPECT,
              headers: { ...IMAGE_HEADERS },
            },
          }
        : {}),
    });
  }
  return cards;
}

/** 把首页的一个栏目行转成媒体行；标题或卡片缺失时返回 null。 */
export function parseSmartBoxRow(row: DomRow, id: string): MediaRow | null {
  const title = normalizeText(rowText(row.title));
  const items = parseCardRows(rowList(row.cards));
  if (!title || items.length === 0) return null;
  return {
    id,
    title,
    layout: "wide",
    aspect: CARD_ASPECT,
    items,
  };
}
