import type { MediaRow, MediaSummary } from "@plugscape/sdk";
import { CARD_ASPECT, IMAGE_HEADERS, SITE_URL } from "./consts.ts";
import type { HtmlElement } from "./html.ts";
import { absolutizeUrl, toPath } from "./util.ts";

/** 只需要查询能力的容器，`HtmlDocument` 和 `HtmlElement` 都满足。 */
export interface HtmlQueryable {
  select(selector: string): HtmlElement[];
  selectFirst(selector: string): HtmlElement | null;
}

/** 读取懒加载图片地址，站点把真实地址放在 `data-original`。 */
function readImageSource(item: HtmlElement): string {
  const image = item.selectFirst(".item-thumbnail img");
  return (
    image?.attr("data-original")?.trim() ||
    image?.attr("data-src")?.trim() ||
    image?.attr("src")?.trim() ||
    ""
  );
}

/**
 * 解析站点模板中的作品卡片。
 * 作品 ID 使用详情页路径，跨站点域名变化后收藏和播放记录仍然匹配。
 * 站点图片有防盗链，封面必须带上 Referer 与 UA。
 */
export function parseCards(scope: HtmlQueryable): MediaSummary[] {
  const cards: MediaSummary[] = [];
  const seen = new Set<string>();
  for (const item of scope.select(".video-item")) {
    const href = item.selectFirst(".item-thumbnail a")?.attr("href")?.trim();
    const title = item.selectFirst(".item-head h3")?.text ?? "";
    if (!href || !title) continue;

    const id = toPath(href);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const coverUrl = readImageSource(item);
    // 搜索结果的卡片带一段摘要，首页和目录没有。
    const subtitle = item.selectFirst(".blog-excerpt")?.text;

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

/** 解析首页的一个带标题栏目块。没有标题或卡片时返回 null。 */
export function parseSmartBox(box: HtmlElement, id: string): MediaRow | null {
  const title = box.selectFirst(".smart-box-head h2")?.text ?? "";
  const items = parseCards(box);
  if (!title || items.length === 0) return null;
  return {
    id,
    title,
    layout: "wide",
    aspect: CARD_ASPECT,
    items,
  };
}
