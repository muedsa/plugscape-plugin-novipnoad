import {
  type Episode,
  type MediaDetail,
  type MediaRow,
  type MediaSummary,
  SourceError,
} from "@plugscape/sdk";
import { CATEGORY_VALUES } from "./catalog.ts";
import { CARD_ASPECT, IMAGE_HEADERS, SITE_URL } from "./consts.ts";
import type { HtmlDocument, HtmlElement } from "./html.ts";
import { requestHtml } from "./http.ts";
import { logFailure, logStep, truncate } from "./logging.ts";
import { parseCards } from "./media.ts";
import { absolutizeUrl, toPath } from "./util.ts";

interface PlayInfo {
  vid?: string;
  pkey?: string;
}

/**
 * 详情页把取流参数内嵌在 `<script>window.playInfo={...};</script>` 里。
 * Kotlin 用 `.*?` 匹配，遇到换行就失效；这里放宽为任意字符，其余语义不变。
 */
const PLAY_INFO_REGEX =
  /<script>\s*window\.playInfo\s*=\s*(\{[\s\S]*?\})\s*;\s*<\/script>/;

/**
 * 站点的 playInfo 不是严格 JSON：键名没有引号，例如
 * `{vid:"ftn-1795690810",pkey:"nduE%2F..."}`（Kotlin 用 LenientJson 解析）。
 * 先试标准 JSON，再补引号重试，最后逐字段兜底。
 */
function parseLenientObject(raw: string): Record<string, unknown> | null {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    // 继续尝试宽松格式。
  }
  const normalized = raw
    .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":')
    .replace(/'/g, '"')
    .replace(/,\s*\}/g, "}");
  try {
    return JSON.parse(normalized) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function readStringField(
  source: Record<string, unknown> | null,
  raw: string,
  key: string,
): string {
  const value = source?.[key];
  if (typeof value === "string") return value;
  const quoted =
    new RegExp(`["']?${key}["']?\\s*:\\s*["']([^"']*)["']`).exec(raw)?.[1] ??
    "";
  return quoted;
}

function readPlayInfo(html: string): PlayInfo | null {
  const raw = PLAY_INFO_REGEX.exec(html)?.[1];
  if (!raw) return null;
  const parsed = parseLenientObject(raw);
  return {
    vid: readStringField(parsed, raw, "vid"),
    pkey: readStringField(parsed, raw, "pkey"),
  };
}

/**
 * 简介：只取第一段 `.item-content p`（站点把简介放在这里），
 * 站点的 `<style>`/`<script>` 也内联在同一段里，必须跳过。
 * 分类与标签单独放进 `tags`，不再拼进正文。
 */
function readDescription(container: HtmlElement, fallback: string): string {
  const paragraph = container.selectFirst(".item-content p")?.cleanText ?? "";
  return paragraph || fallback;
}

/**
 * 播放信息：`vid` 非空表示单集，否则用 `.tm-multilink` 的多集按钮。
 * `extras` 里带 vid/pkey/ref，取流时原样传给播放接口。
 */
function readEpisodes(
  document: HtmlDocument,
  title: string,
  pageUrl: string,
): Episode[] {
  const playInfo = readPlayInfo(document.source);
  const vid = playInfo?.vid?.trim() ?? "";
  const pkey = playInfo?.pkey?.trim() ?? "";
  const episodes: Episode[] = [];

  if (vid) {
    episodes.push({
      id: vid,
      title,
      extras: { vid, pkey, ref: pageUrl },
    });
  } else {
    const used = new Set<string>();
    document
      .select("#content .tm-multilink .multilink-btn[data-vid]")
      .forEach((button, position) => {
        const buttonVid = button.attr("data-vid")?.trim() ?? "";
        if (!buttonVid) return;
        // 少数页面的按钮会复用同一个 vid，保证剧集 ID 在线路内唯一。
        let id = buttonVid;
        while (used.has(id)) id = `${buttonVid}#${position + 1}`;
        used.add(id);
        episodes.push({
          id,
          title: button.text || `第${position + 1}集`,
          index: position + 1,
          extras: { vid: buttonVid, pkey, ref: pageUrl },
        });
      });
  }

  return episodes;
}

/**
 * 分类与标签。站点把「Category: 电影」「Tags: 历史, 战争」渲染成
 * `.item-tax-list` 里的链接，直接取链接文本即可，不必解析中文标签名。
 */
function readTags(container: HtmlElement): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const anchor of container.select(".item-content .item-tax-list a")) {
    const text = anchor.text;
    if (!text || seen.has(text)) continue;
    seen.add(text);
    tags.push(text);
  }
  return tags;
}

/**
 * 详情页下方的两行推荐：
 *  - `.simple-navigation` 的上一页/下一页：纯文字卡片（`layout: "text"`）
 *  - `.related-single` 的关联视频：普通 wide 卡片
 *
 * Kotlin 原实现在两处都判断了 `navItemCards.isEmpty()`，导致「关联视频」永远不会出现；
 * 这里按各自列表是否为空判断，属于对原实现的修正。
 */
function readDetailRows(document: HtmlDocument): MediaRow[] {
  const rows: MediaRow[] = [];

  const navCards: MediaSummary[] = [];
  const seenNav = new Set<string>();
  for (const item of document.select(
    "#content .simple-navigation .row .simple-navigation-item",
  )) {
    // 站点会留空占位（没有上一篇或下一篇时没有子元素）。
    if (item.children.length === 0) continue;
    const href = item.selectFirst("a")?.attr("href")?.trim() ?? "";
    const navTitle =
      item.selectFirst(".simple-navigation-item-content h4")?.text ?? "";
    if (!href || !navTitle) continue;
    const id = toPath(href);
    if (!id || seenNav.has(id)) continue;
    seenNav.add(id);
    navCards.push({ id, title: navTitle });
  }
  if (navCards.length > 0) {
    rows.push({
      id: "detail-navigation",
      title: "上一页/下一页",
      layout: "text",
      items: navCards,
    });
  }

  const related = document.selectFirst(
    "#content .related-single .smart-box-content",
  );
  const relatedCards = related ? parseCards(related) : [];
  if (relatedCards.length > 0) {
    rows.push({
      id: "detail-related",
      title: "关联视频",
      layout: "wide",
      aspect: CARD_ASPECT,
      items: relatedCards,
    });
  }

  return rows;
}

/** 解析作品详情、分集与推荐行。作品 ID 使用详情页路径。 */
export async function getDetail(id: string): Promise<MediaDetail> {
  const path = toPath(id);
  const started = Date.now();
  // 站点作品都在分类目录下（`/movie/…`、`/tv/korea/…`），其余地址一律视为非法。
  const category = path.split("/")[1]?.toLowerCase() ?? "";
  if (!CATEGORY_VALUES.includes(category)) {
    const error = new SourceError("NOT_FOUND", "不支持的作品地址");
    logFailure("detail", "详情", error, { id: truncate(id, 80) });
    throw error;
  }
  try {
    return await readDetail(path, started);
  } catch (error) {
    // 详情页路径是公开地址，写进日志便于直接复现。
    logFailure("detail", `详情（${path}）`, error, {
      elapsedMs: Date.now() - started,
    });
    throw error;
  }
}

async function readDetail(path: string, started: number): Promise<MediaDetail> {
  const pageUrl = `${SITE_URL}${path}`;
  const document = await requestHtml(pageUrl, { referer: `${SITE_URL}/` });

  const container = document.selectFirst("#content .video-item");
  if (!container) {
    throw new SourceError(
      "PARSE",
      "获取作品详情失败：缺少 #content .video-item",
    );
  }
  const title = container.selectFirst("h1")?.text ?? "";
  if (!title) {
    throw new SourceError("PARSE", "获取作品标题失败");
  }

  const imageUrl =
    document
      .selectFirst('meta[property="og:image"]')
      ?.attr("content")
      ?.trim() ?? "";
  const image = imageUrl
    ? {
        url: absolutizeUrl(imageUrl, pageUrl),
        aspect: CARD_ASPECT,
        headers: { ...IMAGE_HEADERS },
      }
    : undefined;

  const episodes = readEpisodes(document, title, pageUrl);
  const tags = readTags(container);
  const rows = readDetailRows(document);
  const description = readDescription(container, title);

  // 没有 playInfo 的页面会返回「能看但播不了」的详情，日志里要能区分这种情况。
  logStep("detail", "详情解析完成", {
    path,
    episodes: episodes.length,
    hasPlayInfo: episodes.length > 0,
    tags: tags.length,
    rows: rows.length,
    descriptionLength: description.length,
    hasCover: image !== undefined,
    elapsedMs: Date.now() - started,
  });

  return {
    id: path,
    title,
    ...(image ? { cover: image, backdrop: image } : {}),
    description,
    ...(tags.length > 0 ? { tags } : {}),
    ...(episodes.length > 0 ? { episodes } : {}),
    ...(rows.length > 0 ? { rows } : {}),
  };
}
