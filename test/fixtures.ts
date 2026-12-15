import { readFileSync } from "node:fs";
import { PLAY_HOST } from "../src/consts.ts";
import { deriveRc4Key, keyHash } from "../src/decrypt.ts";

/** 测试使用的站点页面片段。结构取自 2026-12-01 实际抓取的 NO视频 页面。 */

/** 线上第 4 版完整性检查脚本（含 base64 wasm），取流链路测试用它跑真实 interpreter。 */
export const INTEGRITY_JS: string = readFileSync(
  new URL("./fixtures/integrity-v4.js", import.meta.url),
  "utf8",
);

function card(options: {
  count: number;
  href: string;
  title: string;
  cover?: string;
}): string {
  const cover =
    options.cover ??
    `https://img.novipnoad.uk/upload/2026/11/${options.count}.jpg`;
  return `<div class="video-item post-${options.count}"><div class=item-thumbnail> <a href="${options.href}" title="${options.title}"><img src=https://img.novipnoad.uk/loading.png data-original="${cover}" width=1 height=1 alt="${options.title}"><div class="link-overlay fa fa-play "></div></a><div class=item-head><h3><a href="${options.href}">${options.title}</a></h3></div></div></div>`;
}

function smartBox(id: number, title: string, cards: string): string {
  return `<div class="smart-box  smart-box-style-1 is-carousel" id=${id}><div class=smart-box-head ><h2 class="light-title title">${title}</h2><div class="smart-control pull-right"> <a href=/tv/ class="bordercolor2 bgcolor2hover">更多</a></div></div><div class=smart-box-content><div class="smart-item "><div class=row>${cards}</div></div></div></div>`;
}

/** 页面骨架：站点真实层级是 body > #body > .container > .row > #content。 */
function page(title: string, content: string, head = ""): string {
  return `<!DOCTYPE html>
<html>
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<title>${title}</title>
${head}
</head>
<body class="home">
<div id=body><div class=container><div class=row><div id=content class=col-md-12 role=main>
${content}
</div></div></div></div>
</body>
</html>`;
}

const HOME_HOT_CARDS = [
  card({
    count: 155144,
    href: "https://www.novipnoad.uk/movie/155144.html",
    title: "【历史/战争】蚊子杯：最后一役 (2026)【官方中字】",
  }),
  card({
    count: 155159,
    href: "https://www.novipnoad.uk/movie/155159.html",
    title: "【惊悚/犯罪】误杀瞒天记3  (2026)【官方中字】",
  }),
].join("");

const HOME_MOVIE_CARDS = [
  card({
    count: 155049,
    href: "https://www.novipnoad.uk/movie/155049.html",
    title: "【历史/奇幻】奥德赛 (2026)【中英字幕】",
  }),
].join("");

const HOME_TV_CARDS = [
  card({
    count: 154887,
    href: "https://www.novipnoad.uk/tv/korea/154887.html",
    title: "【韩剧】末路兼职 (8集全)【官方中字】",
  }),
].join("");

/** 首页栏目顺序与 2026-12-02 实站一致：本月热门 / 电影 / 美剧 / 日剧 / 泰剧 / 动画 / 音乐 / 短片。 */
const HOME_SECTIONS: ReadonlyArray<{
  id: number;
  title: string;
  cards: string;
}> = [
  { id: 1993524691, title: "本月热门", cards: HOME_HOT_CARDS },
  { id: 1543001, title: " 电影", cards: HOME_MOVIE_CARDS },
  { id: 1543002, title: "美剧", cards: HOME_TV_CARDS },
  {
    id: 1543003,
    title: "日剧",
    cards: card({
      count: 154801,
      href: "https://www.novipnoad.uk/tv/japan/154801.html",
      title: "【日剧】示例日剧",
    }),
  },
  {
    id: 1543004,
    title: "泰剧",
    cards: card({
      count: 154802,
      href: "https://www.novipnoad.uk/tv/thailand/154802.html",
      title: "【泰剧】示例泰剧",
    }),
  },
  {
    id: 1543005,
    title: "动画",
    cards: card({
      count: 154803,
      href: "https://www.novipnoad.uk/anime/154803.html",
      title: "【动画】示例动画",
    }),
  },
  {
    id: 1543006,
    title: "音乐",
    cards: card({
      count: 154804,
      href: "https://www.novipnoad.uk/music/154804.html",
      title: "【音乐】示例演唱会",
    }),
  },
  {
    id: 1543007,
    title: "短片",
    cards: card({
      count: 154805,
      href: "https://www.novipnoad.uk/short/154805.html",
      title: "【短片】示例短片",
    }),
  },
];

export const HOME_HTML = page(
  "NO视频 – 不负追剧好时光",
  HOME_SECTIONS.map((section) =>
    smartBox(section.id, section.title, section.cards),
  ).join(""),
);

/** 只有前两个栏目，用于覆盖「渠道对应的栏目缺失」。 */
export const HOME_TWO_ROWS_HTML = page(
  "NO视频 – 不负追剧好时光",
  HOME_SECTIONS.slice(0, 2)
    .map((section) => smartBox(section.id, section.title, section.cards))
    .join(""),
);

function searchCard(options: {
  count: number;
  href: string;
  title: string;
  excerpt: string;
}): string {
  return `<div id=post-${options.count} class="blog-item video-item post-${options.count}"><div class=post_ajax_tm ><div class=row><div class="col-md-3 col-sm-3"><div class=item-thumbnail> <a href="${options.href}" title="${options.title}"> <img src=https://img.novipnoad.uk/loading.png data-original=https://img.novipnoad.uk/upload/2023/10/${options.count}.jpg alt><div class="link-overlay fa fa-search"></div> </a></div><div class=clearfix></div></div><div class=" col-md-9 col-sm-9"><div class=item-head><h3><a href="${options.href}" rel=${options.count} title="${options.title}">${options.title}</a></h3><div class=item-info><div class=item-meta></div></div></div><div class=blog-excerpt><p>${options.excerpt} [&hellip;]</p></div></div></div></div><div class=clearfix></div></div>`;
}

export const SEARCH_HTML = page(
  "搜索 蜘蛛侠 - NO视频",
  `<div class="search-listing-content   ">${searchCard({
    count: 142809,
    href: "https://www.novipnoad.uk/anime/142809.html",
    title: "【2023动画】PLUTO 冥王 (8集全)【官方中字】",
    excerpt: "改编自手冢治虫于 1964 年推出的《Astro Boy",
  })}${searchCard({
    count: 101081,
    href: "https://www.novipnoad.uk/tv/western/101081.html",
    title: "【美剧】天才保姆 The Nanny S06E09【大大字幕组】",
    excerpt: "The.Nanny.S06E09",
  })}</div>`,
);

/** 搜索无结果时站点不输出 `.search-listing-content`。 */
export const SEARCH_EMPTY_HTML = page(
  "搜索 庆余年 - NO视频",
  `<div class="content-single"><div class="search-no-result">没有找到相关内容</div></div>`,
);

const PAGER_PAGE1 = `<div class=wp-pagenavi> <span class=current>1</span><a class="page larger" href="https://www.novipnoad.uk/movie/page/2/?orderby=date">2</a><a class="page larger" href="https://www.novipnoad.uk/movie/page/3/?orderby=date">3</a><a class=nextpostslink rel=next href="https://www.novipnoad.uk/movie/page/2/?orderby=date">»</a><a class=last href="https://www.novipnoad.uk/movie/page/56/?orderby=date">56</a></div>`;

const PAGER_PAGE2 = `<div class=wp-pagenavi> <a class="page larger" href="https://www.novipnoad.uk/movie/page/1/?orderby=date">1</a><span class=current>2</span><a class=nextpostslink rel=next href="https://www.novipnoad.uk/movie/page/3/?orderby=date">»</a></div>`;

/** 最后一页没有 `.nextpostslink`。 */
const PAGER_LAST = `<div class=wp-pagenavi> <a class="page larger" href="https://www.novipnoad.uk/movie/page/55/?orderby=date">55</a><span class=current>56</span></div>`;

function catalogCard(count: number, href: string, title: string): string {
  return `<div class="col-md-3 col-sm-6 col-xs-6  news"><div id=post-${count} class="video-item post-${count}"><div class=item-thumbnail> <a href="${href}" target=_blank> <img src=https://img.novipnoad.uk/loading.png data-original=https://img.novipnoad.uk/upload/2026/11/${count}.jpg alt><div class="link-overlay fa fa-play"></div> </a></div><div class=item-head><h3><a href="${href}" target=_blank rel=${count} title="${title}">${title}</a></h3></div></div></div>`;
}

export const CATALOG_PAGE1_HTML = page(
  "电影 - NO视频",
  `<div class="video-listing-content   "><div class=post_ajax_tm ><div class=row>${catalogCard(
    155159,
    "https://www.novipnoad.uk/movie/155159.html",
    "【惊悚/犯罪】误杀瞒天记3  (2026)【官方中字】",
  )}${catalogCard(
    155144,
    "https://www.novipnoad.uk/movie/155144.html",
    "【历史/战争】蚊子杯：最后一役 (2026)【官方中字】",
  )}</div></div>${PAGER_PAGE1}</div>`,
);

export const CATALOG_PAGE2_HTML = page(
  "电影 第2页 - NO视频",
  `<div class="video-listing-content   "><div class=post_ajax_tm ><div class=row>${catalogCard(
    154917,
    "https://www.novipnoad.uk/movie/154917.html",
    "【恐怖/惊悚】生化危机：爆发夜 (2026)【官方中字】",
  )}</div></div>${PAGER_PAGE2}</div>`,
);

export const CATALOG_LAST_HTML = page(
  "电影 第56页 - NO视频",
  `<div class="video-listing-content   "><div class=post_ajax_tm ><div class=row>${catalogCard(
    100001,
    "https://www.novipnoad.uk/movie/100001.html",
    "【经典】老片",
  )}</div></div>${PAGER_LAST}</div>`,
);

const RELATED_CARDS = [
  card({
    count: 153846,
    href: "https://www.novipnoad.uk/movie/153846.html",
    title: "【喜剧/悬疑】绵羊侦探团 (2026)【官方中字】",
  }),
  card({
    count: 145137,
    href: "https://www.novipnoad.uk/tv/western/145137.html",
    title: "【美剧】辐射 (8集全)【官方中字】",
  }),
].join("");

const RELATED_BLOCK = `<div class=related-single ><a name=related></a><div class="smart-box smart-box-style-2 is-carousel" ><div class=re-box-head><h3 class="related-title">Related Videos</h3></div><div class=smart-box-content><div class=smart-item><div class=row>${RELATED_CARDS}</div></div></div></div></div>`;

const NAV_BLOCK = `<div class=simple-navigation><div class=row><div class="simple-navigation-item col-md-6 col-sm-6 col-xs-6"> <a href=https://www.novipnoad.uk/movie/155159.html title="【惊悚/犯罪】误杀瞒天记3  (2026)【官方中字】" class=maincolor2hover> <i class="fa fa-angle-left pull-left"></i><div class=simple-navigation-item-content> <span>Next</span><h4>【惊悚/犯罪】误杀瞒天记3  (2026)【官方中字】</h4></div> </a></div><div class="simple-navigation-item col-md-6 col-sm-6 col-xs-6"> <a href=https://www.novipnoad.uk/movie/155129.html title="【记录/犯罪】一切如你所见 (2026)【中英字幕】" class="maincolor2hover pull-right"> <i class="fa fa-angle-right pull-right"></i><div class=simple-navigation-item-content> <span>Previous</span><h4>【记录/犯罪】一切如你所见 (2026)【中英字幕】</h4></div> </a></div></div></div>`;

const MOVIE_OG_IMAGE =
  "https://img.novipnoad.uk/upload/2026/11/cee0f2387dfd45b8.jpg";

/** 单集电影详情页。playInfo 的键名没有引号，且内联了 <style>/<script>。 */
export const DETAIL_MOVIE_HTML = page(
  "【历史/战争】蚊子杯：最后一役 - NO视频",
  `<article class="video-item single-video-view post-155144"><h1 class="light-title entry-title">【历史/战争】蚊子杯：最后一役 (2026)【官方中字】</h1><div class=item-content toggled><p><style>#player{display:block}</style><script>window.playInfo={vid:"ftn-1795690810",pkey:"nduE%2FFvbYvPSDux2ER0DIt0EKfVEn6G%2BlPYQCpO%2FBi4%3D"};</script>二战中偷袭珍珠港时期，四个美国顶级大学生橄榄球员此前放弃名利加入了海军陆战队。</p><p class=bawpvc-ajax-counter data-id=155144></p><div class=item-tax-list><div><strong>Category: </strong><a href=https://www.novipnoad.uk/movie/ rel="category tag">电影</a></div><div><strong>Tags: </strong><a href=https://www.novipnoad.uk/tag/1/ rel=tag>历史</a>, <a href=https://www.novipnoad.uk/tag/2/ rel=tag>战争</a></div></div></div></article>
${NAV_BLOCK}
${RELATED_BLOCK}`,
  `<meta property="og:image" content="${MOVIE_OG_IMAGE}">`,
);

/** 多集剧集详情页：playInfo 只有 pkey，分集来自 `.tm-multilink` 按钮。 */
export const DETAIL_SERIES_HTML = page(
  "【韩剧】末路兼职 - NO视频",
  `<article class="video-item single-video-view post-154887"><h1 class="light-title entry-title">【韩剧】末路兼职 (8集全)【官方中字】</h1><div class=item-content toggled><p>为摆脱沉重的债务压力，革浚被一张奇怪的传单吸引。</p><p>#压制：tv综合吧</p><p id=linkhead><strong>在线播放</strong></p><div class=tm-multilink><div class=multilink-table-wrap><table class="table table-bordered"><tbody><tr><td><a class="multilink-btn btn btn-sm btn-default bordercolor2hover bgcolor2hover" data-vid=ftn-1793355619><i class="fa fa-play"></i>E01</a><a class="multilink-btn btn btn-sm btn-default bordercolor2hover bgcolor2hover" data-vid=ftn-1793355624><i class="fa fa-play"></i>E02</a></td></tr></tbody></table></div></div></div></article>
<script>window.playInfo={pkey:"hnAxu1nOmjmIbB%2FuWcqTxC9M%2FYapVkpFwEGvmNfwXeA%3D"};</script>
${RELATED_BLOCK}`,
  `<meta property="og:image" content="https://img.novipnoad.uk/upload/2026/10/e94e2cf67147710b.jpg">`,
);

/** 详情页没有 playInfo 时既不分集也不报错。 */
export const DETAIL_NO_PLAY_HTML = page(
  "【暂无资源】 - NO视频",
  `<article class="video-item single-video-view post-1"><h1 class="light-title entry-title">【暂无资源】某片</h1><div class=item-content toggled><p>暂无简介。</p></div></article>`,
  `<meta property="og:image" content="https://img.novipnoad.uk/upload/x.jpg">`,
);

/** `/v1/` 播放页：device 与完整性检查脚本都内联在脚本里。 */
export function playV1Html(
  device = "896d1d217bec1f886b0e8ae1",
  integrityJs: string = INTEGRITY_JS,
): string {
  return `<!DOCTYPE html><html><head><title>NO视频</title></head><body>
<script type="text/javascript">
    params['url'] = 'ftn-1795690810';
    params['device'] = '${device}';
    params['disable_danmaku'] = '';
</script>
<script type="text/javascript">
/*-- 浏览器完整性检查 --*/${integrityJs}</script>
</body></html>`;
}

/** `/v1/player.php` 页面：给出 jsapi 地址。 */
export function playerPhpHtml(
  jsapi = "https://enc-vod.oss-internal.novipnoad.uk/ftn/1795690810.js",
): string {
  return `<!DOCTYPE html><html><head><title>NO视频</title></head><body>
<script type="text/javascript">
const jsapi = '${jsapi}';
</script>
</body></html>`;
}

/** 播放器返回的加密地址脚本。 */
export function jsApiScript(encrypted: string): string {
  return `<script type="text/javascript">var videoUrl = JSON.decrypt('${encrypted}');</script>`;
}

/** 解密后的播放信息，字段与站点一致。 */
export const VIDEO_URL_JSON = {
  code: 200,
  quality: [
    {
      name: "高清",
      url: "https://media.oss-internal.novipnoad.uk/ftn/1795690810/1080p.m3u8",
      type: "hls",
    },
    {
      name: "标清",
      url: "https://media.oss-internal.novipnoad.uk/ftn/1795690810/720p.m3u8",
      type: "hls",
    },
  ],
  defaultQuality: 0,
  pic: "",
};

function base64Encode(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let index = 0; index < bytes.length; index += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(index, index + CHUNK));
  }
  return btoa(binary);
}

/**
 * 测试专用的标准 RC4（加解密同一运算）。
 * 生产代码已改用宿主 `binary.transform`，这里只负责构造 `JSON.decrypt(...)` 的入参。
 */
function rc4Encrypt(key: Uint8Array, data: Uint8Array): void {
  const state = new Uint8Array(256);
  for (let index = 0; index < 256; index += 1) state[index] = index;

  let j = 0;
  for (let index = 0; index < 256; index += 1) {
    j =
      (j + (state[index] as number) + (key[index % key.length] as number)) &
      0xff;
    const temp = state[index] as number;
    state[index] = state[j] as number;
    state[j] = temp;
  }

  let i = 0;
  j = 0;
  for (let index = 0; index < data.length; index += 1) {
    i = (i + 1) & 0xff;
    const si = state[i] as number;
    j = (j + si) & 0xff;
    const sj = state[j] as number;
    state[i] = sj;
    state[j] = si;
    data[index] = (data[index] as number) ^ (state[(si + sj) & 0xff] as number);
  }
}

/**
 * 用与插件相同的密钥派生加密播放信息，供取流测试构造 `JSON.decrypt(...)` 的入参。
 * RC4 是对称算法，`decryptJson` 能把它解回 JSON。
 */
export function encryptJsonText(
  plaintext: string,
  host: string = PLAY_HOST,
): string {
  const bytes = new TextEncoder().encode(plaintext);
  const key = deriveRc4Key(keyHash(new TextEncoder().encode(host)));
  rc4Encrypt(key, bytes);
  return base64Encode(bytes);
}

/** 取流链的默认加密载荷。 */
export const ENCRYPTED_VIDEO_URL = encryptJsonText(
  JSON.stringify(VIDEO_URL_JSON),
);
