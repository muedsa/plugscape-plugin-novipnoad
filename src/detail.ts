import {
  type DanmakuDescriptor,
  type DomQueries,
  type Episode,
  type MediaDetail,
  type MediaRow,
  type MediaSummary,
  SourceError,
} from "@plugscape/sdk";
import { CATEGORY_VALUES } from "./catalog.ts";
import { CARD_ASPECT, IMAGE_HEADERS, SITE_URL } from "./consts.ts";
import { extractDom, normalizeText, rowText } from "./html.ts";
import { requestText } from "./http.ts";
import { logFailure, logStep, truncate } from "./logging.ts";
import { CARD_FIELDS, parseCardRows } from "./media.ts";
import {
  episodeNumberFrom,
  parseTitle,
  stripMatchSuffix,
  trailingEpisodeNumber,
} from "./title.ts";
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
 * 详情页字段查询。
 * 简介用 `ownText`：站点把 `<style>`/`<script>` 内联进简介段落，
 * 只取直属文本节点即可避开它们，与原先的 `cleanText` 语义一致。
 */
const DETAIL_QUERIES = {
  container: {
    select: "#content .video-item",
    limit: 1,
    fields: { title: { select: "h1", read: "text" } },
  },
  image: {
    select: 'meta[property="og:image"]',
    limit: 1,
    fields: { content: { read: "absUrl", attr: "content" } },
  },
  description: {
    select: "#content .video-item .item-content p",
    limit: 1,
    fields: { text: { read: "ownText" } },
  },
  tags: {
    select: "#content .video-item .item-content .item-tax-list a",
    fields: { text: { read: "text" } },
  },
  nav: {
    select: "#content .simple-navigation .row .simple-navigation-item",
    fields: {
      href: { select: "a", read: "absUrl", attr: "href" },
      title: { select: ".simple-navigation-item-content h4", read: "text" },
    },
  },
  related: {
    select: "#content .related-single .smart-box-content .video-item",
    fields: CARD_FIELDS,
  },
  episodes: {
    select: "#content .tm-multilink .multilink-btn[data-vid]",
    fields: {
      vid: { read: "attr", attr: "data-vid" },
      title: { read: "text" },
    },
  },
} as const satisfies DomQueries;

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

/** 弹弹play 匹配声明：作品名 + 集数 + 数据库（动画用 anime，其余 tmdb）。 */
interface DanmakuMatchInput {
  title: string;
  db: "anime" | "tmdb";
}

function dandanplay(
  match: DanmakuMatchInput,
  episode: number,
): DanmakuDescriptor {
  return {
    type: "dandanplay",
    match: { title: match.title, episode, db: match.db },
  };
}

/**
 * 播放信息：`vid` 非空表示单集，否则用 `.tm-multilink` 的多集按钮。
 * `extras` 里带 vid/pkey/ref，取流时原样传给播放接口。
 */
function readEpisodes(
  playInfo: PlayInfo | null,
  title: string,
  pageUrl: string,
  buttons: readonly { vid: string; title: string }[],
  match: DanmakuMatchInput,
): Episode[] {
  const vid = playInfo?.vid?.trim() ?? "";
  const pkey = playInfo?.pkey?.trim() ?? "";
  const episodes: Episode[] = [];

  if (vid) {
    episodes.push({
      id: vid,
      title,
      // 单集作品：标题结尾是纯数字时按该数字匹配，否则按第 1 集。
      danmaku: dandanplay(match, trailingEpisodeNumber(title) ?? 1),
      extras: { vid, pkey, ref: pageUrl },
    });
    return episodes;
  }

  const used = new Set<string>();
  buttons.forEach((button, position) => {
    const buttonVid = button.vid.trim();
    if (!buttonVid) return;
    // 少数页面的按钮会复用同一个 vid，保证剧集 ID 在线路内唯一。
    let id = buttonVid;
    while (used.has(id)) id = `${buttonVid}#${position + 1}`;
    used.add(id);
    const episodeTitle = button.title || `第${position + 1}集`;
    // 多集作品：从剧集标题取数字（E02 → 2、E08 End → 8），取不到用序号。
    episodes.push({
      id,
      title: episodeTitle,
      index: position + 1,
      danmaku: dandanplay(
        match,
        episodeNumberFrom(episodeTitle) ?? position + 1,
      ),
      extras: { vid: buttonVid, pkey, ref: pageUrl },
    });
  });
  return episodes;
}

/**
 * 详情页下方的两行推荐：
 *  - `.simple-navigation` 的上一页/下一页：纯文字卡片（`layout: "text"`）
 *  - `.related-single` 的关联视频：普通 wide 卡片
 *
 * Kotlin 原实现在两处都判断了 `navItemCards.isEmpty()`，导致「关联视频」永远不会出现；
 * 这里按各自列表是否为空判断，属于对原实现的修正。
 */
function readDetailRows(
  nav: readonly { href: string; title: string }[],
  relatedCards: MediaSummary[],
): MediaRow[] {
  const rows: MediaRow[] = [];

  const navCards: MediaSummary[] = [];
  const seenNav = new Set<string>();
  for (const item of nav) {
    const href = item.href.trim();
    const parsed = parseTitle(item.title);
    if (!href || !parsed.title) continue;
    const id = toPath(href);
    if (!id || seenNav.has(id)) continue;
    seenNav.add(id);
    navCards.push({
      id,
      title: parsed.title,
      ...(parsed.subtitle ? { subtitle: parsed.subtitle } : {}),
    });
  }
  if (navCards.length > 0) {
    rows.push({
      id: "detail-navigation",
      title: "上一页/下一页",
      layout: "text",
      items: navCards,
    });
  }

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
  // playInfo 只在原始 HTML 的 script 里，需要文本；DOM 字段交给宿主抽取。
  const html = await requestText(pageUrl, { referer: `${SITE_URL}/` });
  const data = await extractDom(html, DETAIL_QUERIES, pageUrl);

  if (data.container.length === 0) {
    throw new SourceError(
      "PARSE",
      "获取作品详情失败：缺少 #content .video-item",
    );
  }
  // 详情标题与列表统一：只展示正题，前缀里的类型补充到标签。
  const parsed = parseTitle(rowText(data.container[0].title));
  const title = parsed.title;
  if (!title) {
    throw new SourceError("PARSE", "获取作品标题失败");
  }

  const imageUrl = rowText(data.image[0]?.content).trim();
  const image = imageUrl
    ? {
        url: absolutizeUrl(imageUrl, pageUrl),
        aspect: CARD_ASPECT,
        headers: { ...IMAGE_HEADERS },
      }
    : undefined;

  const tags: string[] = [];
  const seenTags = new Set<string>();
  const addTag = (value: string): void => {
    const tag = normalizeText(value);
    if (!tag || seenTags.has(tag)) return;
    seenTags.add(tag);
    tags.push(tag);
  };
  for (const row of data.tags) addTag(rowText(row.text));
  // 标题前缀（如「历史/战争」）常比站点标签更接近类型，缺哪项补哪项。
  for (const part of parsed.subtitle.split("/")) addTag(part);

  const playInfo = readPlayInfo(html);
  // 分类决定弹弹play 数据库：动画用 anime，其余用 tmdb。
  const category = path.split("/")[1]?.toLowerCase() ?? "";
  const danmakuMatch: DanmakuMatchInput = {
    title: stripMatchSuffix(title),
    db: category === "anime" ? "anime" : "tmdb",
  };
  const episodes = readEpisodes(
    playInfo,
    title,
    pageUrl,
    data.episodes.map((row) => ({
      vid: rowText(row.vid),
      title: normalizeText(rowText(row.title)),
    })),
    danmakuMatch,
  );
  const rows = readDetailRows(
    data.nav.map((row) => ({
      href: rowText(row.href),
      title: normalizeText(rowText(row.title)),
    })),
    parseCardRows(data.related),
  );
  // 简介缺失时退回标题，保证详情页有正文可展示。
  const description =
    normalizeText(rowText(data.description[0]?.text)) || title;

  // 没有 playInfo 的页面会返回「能看但播不了」的详情，日志里要能区分这种情况。
  logStep("detail", "详情解析完成", {
    path,
    episodes: episodes.length,
    hasPlayInfo: episodes.length > 0,
    danmakuDb: danmakuMatch.db,
    danmakuTitle: danmakuMatch.title,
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
