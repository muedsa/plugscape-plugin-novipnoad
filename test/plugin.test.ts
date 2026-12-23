import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type {
  CatalogPage,
  ChannelContent,
  MediaDetail,
  MediaRow,
  PlaybackDescriptor,
  SearchResult,
} from "@plugscape/sdk";
import { SourceError } from "@plugscape/sdk";
import {
  createMockHost,
  type MockHost,
  type MockRequest,
  type MockResponse,
} from "@plugscape/testing";
import { describe, test } from "vitest";
import { catalog, catalogConfig, parseNextPage } from "../src/catalog.ts";
import { resetChannelCache } from "../src/channels.ts";
import {
  CARD_ASPECT,
  CHROME_USER_AGENT,
  PLAY_URL,
  SITE_URL,
} from "../src/consts.ts";
import source from "../src/index.ts";
import { streamKindOf } from "../src/util.ts";
import {
  CATALOG_LAST_HTML,
  CATALOG_PAGE1_HTML,
  CATALOG_PAGE2_HTML,
  DETAIL_MOVIE_HTML,
  DETAIL_NO_PLAY_HTML,
  DETAIL_SERIES_HTML,
  ENCRYPTED_VIDEO_URL,
  HOME_HTML,
  HOME_TWO_ROWS_HTML,
  jsApiScript,
  playerPhpHtml,
  playV1Html,
  SEARCH_EMPTY_HTML,
  SEARCH_HTML,
  VIDEO_URL_JSON,
} from "./fixtures.ts";
import { createDomNative } from "./mock-dom.ts";

type Route = MockResponse | ((request: MockRequest) => MockResponse);

function respond(route: Route, request: MockRequest): MockResponse {
  return typeof route === "function" ? route(request) : route;
}

/** 精确 URL 优先，其次按前缀匹配；都未命中返回 404。 */
function handler(
  routes: Record<string, Route>,
  prefixes: Array<[string, Route]> = [],
) {
  return (request: MockRequest): MockResponse => {
    const exact =
      routes[`${request.method} ${request.url}`] ?? routes[request.url];
    if (exact) return respond(exact, request);
    for (const [prefix, route] of prefixes) {
      if (request.url.startsWith(prefix)) return respond(route, request);
    }
    return { status: 404, text: "not found" };
  };
}

async function captureError(
  action: () => Promise<unknown>,
): Promise<SourceError> {
  try {
    await action();
  } catch (error) {
    assert.ok(
      error instanceof SourceError,
      `期望 SourceError，实际为 ${String(error)}`,
    );
    return error;
  }
  throw new Error("期望抛出错误，但调用成功");
}

/** 插件清单里的渠道声明，用来校验清单与首页栏目的对应关系。 */
const manifest = JSON.parse(
  readFileSync(new URL("../plugin.json", import.meta.url), "utf8"),
) as { channels: Array<{ id: string; title: string }> };

function withHost(
  options: Parameters<typeof createMockHost>[0],
  body: (host: MockHost) => Promise<void>,
): Promise<void> {
  // Node 没有宿主 DOM，注入由 node-html-parser 模拟的 dom.* 实现。
  const host = createMockHost({ native: createDomNative(), ...options });
  return body(host).finally(() => host.restore());
}

describe("首页", () => {
  test("home 解析栏目、卡片与封面请求头", () =>
    withHost(
      { http: handler({ [`${SITE_URL}/`]: { text: HOME_HTML } }) },
      async (host) => {
        const result = await host.call<{ rows: MediaRow[] }>(source, "home");
        assert.equal(result.rows.length, 8);
        assert.deepEqual(
          result.rows.map((row) => row.title),
          manifest.channels.map((channel) => channel.title),
        );

        const [hot, movies, tv] = result.rows;
        assert.equal(hot.id, "home-1");
        assert.equal(hot.title, "本月热门");
        assert.equal(hot.layout, "wide");
        assert.equal(hot.aspect, CARD_ASPECT);
        assert.equal(hot.items.length, 2);
        assert.equal(hot.items[0].id, "/movie/155144.html");
        // 标题只保留正题，前缀类型进子标题。
        assert.equal(hot.items[0].title, "蚊子杯：最后一役 (2026)");
        assert.equal(hot.items[0].subtitle, "历史/战争");
        assert.equal(
          hot.items[0].cover?.url,
          "https://img.novipnoad.uk/upload/2026/11/155144.jpg",
        );
        assert.equal(hot.items[0].cover?.aspect, CARD_ASPECT);
        assert.equal(hot.items[0].cover?.headers?.Referer, `${SITE_URL}/`);
        assert.match(
          hot.items[0].cover?.headers?.["User-Agent"] ?? "",
          /Chrome/,
        );

        // 站点部分栏目标题前带空格，必须被压缩掉。
        assert.equal(movies.title, "电影");
        assert.equal(movies.items[0].id, "/movie/155049.html");
        assert.equal(tv.title, "美剧");
        assert.equal(tv.items[0].id, "/tv/korea/154887.html");

        const messages = host.log.entries
          .map((entry) => entry.message)
          .join("\n");
        assert.match(messages, /\[home\] 首页解析完成/);
        assert.match(messages, /"rows":8/);
      },
    ));

  test("首页模板改版时抛 PARSE", () =>
    withHost(
      {
        http: handler({
          [`${SITE_URL}/`]: { text: "<html><body></body></html>" },
        }),
      },
      async (host) => {
        const error = await captureError(() => host.call(source, "home"));
        assert.equal(error.code, "PARSE");
        const messages = host.log.entries
          .map((entry) => entry.message)
          .join("\n");
        assert.match(messages, /\[home\] 首页失败/);
        assert.match(messages, /PARSE/);
      },
    ));

  test("首页请求带 Referer 与浏览器 UA", () =>
    withHost(
      { http: handler({ [`${SITE_URL}/`]: { text: HOME_HTML } }) },
      async (host) => {
        await host.call(source, "home");
        const request = host.http.requests[0];
        assert.equal(request.url, `${SITE_URL}/`);
        assert.equal(request.headers.Referer, `${SITE_URL}/`);
        assert.match(request.headers["User-Agent"] ?? "", /Chrome/);
        // 页面请求是文档导航，带 Upgrade-Insecure-Requests。
        assert.equal(request.headers["Upgrade-Insecure-Requests"], "1");
        assert.match(request.headers.Accept ?? "", /^text\/html/);
      },
    ));
});

describe("搜索", () => {
  const searchUrl = `${SITE_URL}/?s=${encodeURIComponent("蜘蛛侠")}`;

  test("search 解析搜索结果卡片与摘要", () =>
    withHost(
      { http: handler({ [searchUrl]: { text: SEARCH_HTML } }) },
      async (host) => {
        const result = await host.call<SearchResult>(source, "search", [
          "蜘蛛侠",
        ]);
        assert.equal(result.items.length, 2);
        assert.equal(result.hasMore, false);
        assert.equal(result.layout, "wide");
        assert.equal(result.items[0].id, "/anime/142809.html");
        assert.equal(result.items[0].title, "PLUTO 冥王 (8集全)");
        // 有【】前缀时子标题用类型，不再用摘要。
        assert.equal(result.items[0].subtitle, "2023动画");
      },
    ));

  test("无结果页面返回空列表", () =>
    withHost(
      {
        http: handler({
          [`${SITE_URL}/?s=${encodeURIComponent("庆余年")}`]: {
            text: SEARCH_EMPTY_HTML,
          },
        }),
      },
      async (host) => {
        const result = await host.call<SearchResult>(source, "search", [
          "庆余年",
        ]);
        assert.deepEqual(result.items, []);
      },
    ));

  test("第二页起不再请求站点", () =>
    withHost({}, async (host) => {
      const result = await host.call<SearchResult>(source, "search", [
        "蜘蛛侠",
        { page: 2 },
      ]);
      assert.deepEqual(result.items, []);
      assert.equal(host.http.requests.length, 0);
    }));

  test("空关键词返回空列表", () =>
    withHost({}, async (host) => {
      const result = await host.call<SearchResult>(source, "search", ["   "]);
      assert.deepEqual(result.items, []);
      assert.equal(host.http.requests.length, 0);
    }));
});

describe("目录与渠道", () => {
  const page1Url = `${SITE_URL}/movie/?orderby=date`;
  const page2Url = `${SITE_URL}/movie/page/2/?orderby=date`;
  const lastUrl = `${SITE_URL}/movie/page/56/?orderby=date`;

  test("catalogConfig 提供类型与排序两个必选组", () => {
    const config = catalogConfig();
    assert.deepEqual(
      config.groups.map((group) => group.key),
      ["category", "orderby"],
    );
    assert.equal(config.groups[0].required, true);
    assert.equal(config.groups[1].required, true);
    assert.equal(
      config.groups[0].options.find((option) => option.selected)?.value,
      "movie",
    );
    assert.equal(
      config.groups[1].options.find((option) => option.selected)?.value,
      "date",
    );
    assert.equal(config.groups[0].options.length, 7);
    assert.equal(config.groups[1].options.length, 5);
  });

  test("catalog 首页取根路径并给出 next", () =>
    withHost(
      { http: handler({ [page1Url]: { text: CATALOG_PAGE1_HTML } }) },
      async (host) => {
        const page = await host.call<CatalogPage>(source, "catalog", [
          { category: ["movie"], orderby: ["date"] },
        ]);
        assert.equal(page.items.length, 2);
        assert.equal(page.items[0].id, "/movie/155159.html");
        assert.equal(page.next, "2");

        const messages = host.log.entries
          .map((entry) => entry.message)
          .join("\n");
        assert.match(messages, /\[catalog\] 目录加载完成/);
        assert.match(messages, /"category":"movie"/);
        assert.match(messages, /"next":2/);
      },
    ));

  test("catalog 用 cursor 请求后续页", () =>
    withHost(
      {
        http: handler({
          [page2Url]: { text: CATALOG_PAGE2_HTML },
          [lastUrl]: { text: CATALOG_LAST_HTML },
        }),
      },
      async (host) => {
        const page = await host.call<CatalogPage>(source, "catalog", [
          { category: ["movie"], orderby: ["date"] },
          "2",
        ]);
        assert.equal(page.items[0].id, "/movie/154917.html");
        assert.equal(page.next, "3");

        const last = await host.call<CatalogPage>(source, "catalog", [
          { category: ["movie"], orderby: ["date"] },
          "56",
        ]);
        assert.equal(last.next, null);
      },
    ));

  test("catalog 使用所选分类与排序", () =>
    withHost(
      {
        http: handler({
          [`${SITE_URL}/anime/?orderby=view`]: { text: CATALOG_PAGE1_HTML },
        }),
      },
      async (host) => {
        const page = await host.call<CatalogPage>(source, "catalog", [
          { category: ["anime"], orderby: ["view"] },
        ]);
        assert.equal(page.items.length, 2);
        assert.equal(
          host.http.requests[0].url,
          `${SITE_URL}/anime/?orderby=view`,
        );
      },
    ));

  test("非法游标回落到第一页", () =>
    withHost(
      {
        http: handler({ [page1Url]: { text: CATALOG_PAGE1_HTML } }),
      },
      async (host) => {
        for (const cursor of ["abc", "0", "-3"]) {
          const page = await host.call<CatalogPage>(source, "catalog", [
            { category: ["movie"], orderby: ["date"] },
            cursor,
          ]);
          assert.equal(page.items.length, 2, `游标 ${cursor}`);
        }
        assert.equal(host.http.requests.length, 3);
        for (const request of host.http.requests) {
          assert.equal(request.url, page1Url);
        }
      },
    ));

  test("未知分类或排序抛 NOT_FOUND", () =>
    withHost({}, async (host) => {
      const error = await captureError(() =>
        host.call(source, "catalog", [{ category: ["unknown"] }]),
      );
      assert.equal(error.code, "NOT_FOUND");
      const orderError = await captureError(() =>
        host.call(source, "catalog", [{ orderby: ["unknown"] }]),
      );
      assert.equal(orderError.code, "NOT_FOUND");
    }));

  test("parseNextPage 读取 nextpostslink", () => {
    assert.equal(parseNextPage("https://www.novipnoad.uk/movie/page/2/", 1), 2);
    assert.equal(parseNextPage("/movie/page/3/", 2), 3);
    // 末页没有 nextpostslink；游标不前进时也返回 null。
    assert.equal(parseNextPage("", 56), null);
    assert.equal(parseNextPage("/movie/page/2/", 2), null);
  });

  test("清单里每个渠道都对应首页一个栏目", () => {
    resetChannelCache();
    return withHost(
      { http: handler({ [`${SITE_URL}/`]: { text: HOME_HTML } }) },
      async (host) => {
        const home = await host.call<{ rows: MediaRow[] }>(source, "home");
        assert.equal(manifest.channels.length, home.rows.length);
        for (const [index, channel] of manifest.channels.entries()) {
          const content = await host.call<ChannelContent>(
            source,
            "getChannel",
            [channel.id],
          );
          const row = home.rows[index];
          // 清单标题必须与站点当前栏目标题一致。
          assert.equal(channel.title, row.title, channel.id);
          assert.deepEqual(
            content.items.map((item) => item.id),
            row.items.map((item) => item.id),
            channel.id,
          );
          assert.equal(content.layout, "wide");
          assert.equal(content.aspect, CARD_ASPECT);
        }
        // 1 次直接解析首页 + 1 次渠道缓存装载，8 个渠道共用后者。
        assert.equal(host.http.requests.length, 2);
        for (const request of host.http.requests) {
          assert.equal(request.url, `${SITE_URL}/`);
        }
      },
    );
  });

  test("渠道复用首页缓存，重置后重新请求", () => {
    resetChannelCache();
    return withHost(
      { http: handler({ [`${SITE_URL}/`]: { text: HOME_HTML } }) },
      async (host) => {
        await host.call(source, "getChannel", ["home-1"]);
        await host.call(source, "getChannel", ["home-2"]);
        assert.equal(host.http.requests.length, 1);

        resetChannelCache();
        await host.call(source, "getChannel", ["home-1"]);
        assert.equal(host.http.requests.length, 2);
      },
    );
  });

  test("渠道对应的栏目缺失时抛 PARSE", () => {
    resetChannelCache();
    return withHost(
      { http: handler({ [`${SITE_URL}/`]: { text: HOME_TWO_ROWS_HTML } }) },
      async (host) => {
        const error = await captureError(() =>
          host.call(source, "getChannel", ["home-8"]),
        );
        assert.equal(error.code, "PARSE");
        assert.match(error.message, /栏目/);
      },
    );
  });

  test("未知渠道抛 NOT_FOUND", () => {
    resetChannelCache();
    return withHost({}, async (host) => {
      const error = await captureError(() =>
        host.call(source, "getChannel", ["movie"]),
      );
      assert.equal(error.code, "NOT_FOUND");
      assert.equal(host.http.requests.length, 0);
    });
  });
});

describe("详情", () => {
  test("getDetail 解析单集电影", () =>
    withHost(
      {
        http: handler({
          [`${SITE_URL}/movie/155144.html`]: { text: DETAIL_MOVIE_HTML },
        }),
      },
      async (host) => {
        const detail = await host.call<MediaDetail>(source, "getDetail", [
          "/movie/155144.html",
        ]);
        assert.equal(detail.id, "/movie/155144.html");
        assert.equal(detail.title, "蚊子杯：最后一役 (2026)");
        assert.equal(
          detail.cover?.url,
          "https://img.novipnoad.uk/upload/2026/11/cee0f2387dfd45b8.jpg",
        );
        assert.equal(detail.cover?.aspect, CARD_ASPECT);
        assert.equal(detail.cover?.headers?.Referer, `${SITE_URL}/`);
        // 背景图与封面同源。
        assert.equal(detail.backdrop?.url, detail.cover?.url);

        // 简介只保留正文段落：内联的 <style>/<script> 与分类信息都不该出现。
        assert.match(detail.description ?? "", /二战中偷袭珍珠港/);
        assert.doesNotMatch(detail.description ?? "", /playInfo|display:block/);
        assert.doesNotMatch(detail.description ?? "", /Category:|Tags:/);
        assert.deepEqual(detail.tags, ["电影", "历史", "战争"]);

        // 单线路作品按 SDK 推荐直接返回 episodes，不再包一层 playSources。
        assert.equal(detail.playSources, undefined);
        assert.equal(detail.episodes?.length, 1);
        const episode = detail.episodes?.[0];
        assert.equal(episode?.id, "ftn-1795690810");
        assert.equal(
          episode?.extras?.pkey,
          "nduE%2FFvbYvPSDux2ER0DIt0EKfVEn6G%2BlPYQCpO%2FBi4%3D",
        );
        assert.equal(episode?.extras?.ref, `${SITE_URL}/movie/155144.html`);
        // 单集电影：弹幕按标题匹配，年份已去掉，集数按 1。
        assert.deepEqual(episode?.danmaku, {
          type: "dandanplay",
          match: {
            title: "蚊子杯：最后一役",
            episode: 1,
            db: "tmdb",
          },
        });

        assert.deepEqual(
          detail.rows?.map((row) => [row.id, row.title, row.layout]),
          [
            ["detail-navigation", "上一页/下一页", "text"],
            ["detail-related", "关联视频", "wide"],
          ],
        );
        assert.equal(detail.rows?.[0].items[0].id, "/movie/155159.html");
        assert.equal(detail.rows?.[0].items[0].cover, undefined);
        assert.equal(detail.rows?.[1].items.length, 2);
        assert.equal(
          detail.rows?.[1].items[0].cover?.headers?.Referer,
          `${SITE_URL}/`,
        );
        // 作品级 extras 已移除：id 本身就是详情页路径，宿主不需要重复数据。
        assert.equal(detail.extras, undefined);

        const messages = host.log.entries
          .map((entry) => entry.message)
          .join("\n");
        assert.match(messages, /\[detail\] 详情解析完成/);
        assert.match(messages, /"path":"\/movie\/155144.html"/);
        assert.match(messages, /"hasPlayInfo":true/);
      },
    ));

  test("getDetail 用多集按钮分集", () =>
    withHost(
      {
        http: handler({
          [`${SITE_URL}/tv/korea/154887.html`]: { text: DETAIL_SERIES_HTML },
        }),
      },
      async (host) => {
        const detail = await host.call<MediaDetail>(source, "getDetail", [
          "/tv/korea/154887.html",
        ]);
        const episodes = detail.episodes ?? [];
        assert.equal(episodes.length, 2);
        assert.deepEqual(
          episodes.map((episode) => [episode.id, episode.title, episode.index]),
          [
            ["ftn-1793355619", "E01", 1],
            ["ftn-1793355624", "E02", 2],
          ],
        );
        assert.equal(
          episodes[0].extras?.pkey,
          "hnAxu1nOmjmIbB%2FuWcqTxC9M%2FYapVkpFwEGvmNfwXeA%3D",
        );
        // 多集：集数取剧集标题里的数字，作品名去掉 (8集全)。
        assert.deepEqual(
          episodes.map((episode) => episode.danmaku),
          [
            {
              type: "dandanplay",
              match: { title: "末路兼职", episode: 1, db: "tmdb" },
            },
            {
              type: "dandanplay",
              match: { title: "末路兼职", episode: 2, db: "tmdb" },
            },
          ],
        );
      },
    ));

  test("动画分类使用 anime 数据库", () =>
    withHost(
      {
        http: handler({
          [`${SITE_URL}/anime/154887.html`]: { text: DETAIL_SERIES_HTML },
        }),
      },
      async (host) => {
        const detail = await host.call<MediaDetail>(source, "getDetail", [
          "/anime/154887.html",
        ]);
        assert.deepEqual(detail.episodes?.[0].danmaku, {
          type: "dandanplay",
          match: { title: "末路兼职", episode: 1, db: "anime" },
        });
      },
    ));

  test("单集标题结尾数字作为集数", () =>
    withHost(
      {
        http: handler({
          [`${SITE_URL}/movie/155144.html`]: {
            text: DETAIL_MOVIE_HTML.replace(
              "蚊子杯：最后一役 (2026)",
              "蚊子杯：最后一役 7",
            ),
          },
        }),
      },
      async (host) => {
        const detail = await host.call<MediaDetail>(source, "getDetail", [
          "/movie/155144.html",
        ]);
        assert.equal(detail.title, "蚊子杯：最后一役 7");
        assert.deepEqual(detail.episodes?.[0].danmaku, {
          type: "dandanplay",
          match: { title: "蚊子杯：最后一役", episode: 7, db: "tmdb" },
        });
      },
    ));

  test("没有 playInfo 时只返回详情", () =>
    withHost(
      {
        http: handler({
          [`${SITE_URL}/movie/1.html`]: { text: DETAIL_NO_PLAY_HTML },
        }),
      },
      async (host) => {
        const detail = await host.call<MediaDetail>(source, "getDetail", [
          "/movie/1.html",
        ]);
        assert.equal(detail.title, "某片");
        assert.equal(detail.episodes, undefined);
        // 前缀「暂无资源」不在站点标签里，会补进 tags。
        assert.deepEqual(detail.tags, ["暂无资源"]);
        assert.equal(detail.description, "暂无简介。");
      },
    ));

  test("非法作品 ID 抛 NOT_FOUND", () =>
    withHost({}, async (host) => {
      const error = await captureError(() =>
        host.call(source, "getDetail", ["not-a-path"]),
      );
      assert.equal(error.code, "NOT_FOUND");
      assert.equal(host.http.requests.length, 0);
    }));
});

describe("取流", () => {
  const pageUrl = `${SITE_URL}/movie/155144.html`;
  const pkey = "nduE%2FFvbYvPSDux2ER0DIt0EKfVEn6G%2BlPYQCpO%2FBi4%3D";
  const vid = "ftn-1795690810";
  const device = "896d1d217bec1f886b0e8ae1";
  const jsapi = "https://enc-vod.oss-internal.novipnoad.uk/ftn/1795690810.js";
  const v1Url = `${PLAY_URL}/v1/?url=${vid}&pkey=${pkey}&ref=${pageUrl}`;
  const playerUrl = `${PLAY_URL}/v1/player.php?id=${vid}&device=${device}`;

  const episode = {
    id: vid,
    title: "正片",
    extras: { vid, pkey, ref: pageUrl },
  };

  /** 整条取流链的模拟路由，供多个用例复用。 */
  const withPlayChain = (body: (host: MockHost) => Promise<void>) =>
    withHost(
      {
        http: handler(
          {
            [v1Url]: { text: playV1Html(device) },
            [playerUrl]: { text: playerPhpHtml(jsapi) },
          },
          [[jsapi, { text: jsApiScript(ENCRYPTED_VIDEO_URL) }]],
        ),
      },
      body,
    );

  test("完整链路：wasm 派生 ckey/vkey + RC4 解密", () =>
    withPlayChain(async (host) => {
      const playback = await host.call<PlaybackDescriptor>(
        source,
        "resolvePlay",
        [episode],
      );
      assert.equal(playback.url, VIDEO_URL_JSON.quality[0].url);
      assert.equal(playback.kind, "hls");
      assert.equal(playback.alternatives?.length, 1);
      assert.equal(
        playback.alternatives?.[0].url,
        VIDEO_URL_JSON.quality[1].url,
      );
      assert.equal(playback.alternatives?.[0].label, "标清");

      // ckey 必须是 wasm 派生的 40 位十六进制，参数顺序与 Kotlin 一致。
      const jsapiRequest = host.http.requests.find((request) =>
        request.url.startsWith(jsapi),
      );
      assert.ok(jsapiRequest);
      assert.equal(
        jsapiRequest.url,
        `${jsapi}?ckey=743456046025A1D464DEB9733DC63DC90F4E20AF&ref=https%3A%2F%2Fwww.novipnoad.uk%2Fmovie%2F155076.html&ip=180.165.28.183&time=1795278577`,
      );
      // 跨域加载脚本的 Referer 是播放器域名。
      assert.equal(jsapiRequest.headers.Referer, `${PLAY_URL}/`);

      // player.php 的 WAF 要求 Referer 是当前播放页 URL。
      const playerPhpRequest = host.http.requests.find(
        (request) => request.url === playerUrl,
      );
      assert.ok(playerPhpRequest);
      assert.equal(playerPhpRequest.headers.Referer, v1Url);
      // 回归保护：播放器域名的 WAF 只接受资源式请求头，
      // 带「文档导航」标记（Accept: text/html + Upgrade-Insecure-Requests）会 403。
      assert.equal(jsapiRequest.headers.Accept, "*/*");
      assert.equal(
        jsapiRequest.headers["Upgrade-Insecure-Requests"],
        undefined,
      );

      // 日志要能定位到每一步，同时不能带出播放凭据。
      const messages = host.log.entries
        .map((entry) => entry.message)
        .join("\n");
      for (const step of [
        "[play] 播放页解析完成",
        "[play] ckey/vkey 派生完成",
        "[play] jsapi 地址获取完成",
        "[play] 加密播放地址获取完成",
        "[play] 解密完成",
      ]) {
        assert.ok(messages.includes(step), `缺少日志：${step}`);
      }
      assert.match(messages, /"gridWidth":161/);
      assert.match(messages, /"qualities":2/);
      for (const secret of [
        pkey,
        vid,
        VIDEO_URL_JSON.quality[0].url,
        "ckey=",
        "pkey=",
      ]) {
        assert.ok(!messages.includes(secret), `日志泄露了 ${secret}`);
      }
    }));

  test("播放请求头不存在 Origin 与 Referer", () =>
    withPlayChain(async (host) => {
      const playback = await host.call<PlaybackDescriptor>(
        source,
        "resolvePlay",
        [episode],
      );
      // 只带 User-Agent，播放地址不需要 Origin/Referer。
      assert.deepEqual(playback.headers, {
        "User-Agent": CHROME_USER_AGENT,
      });
      assert.equal(Object.hasOwn(playback.headers ?? {}, "Origin"), false);
      assert.equal(Object.hasOwn(playback.headers ?? {}, "Referer"), false);
      for (const alternative of playback.alternatives ?? []) {
        assert.deepEqual(alternative.headers, {
          "User-Agent": CHROME_USER_AGENT,
        });
      }
    }));

  test("播放接口失败时抛 NETWORK 错误", () =>
    withHost(
      { http: handler({ [v1Url]: { status: 500, text: "" } }) },
      async (host) => {
        const error = await captureError(() =>
          host.call(source, "resolvePlay", [episode]),
        );
        assert.equal(error.code, "NETWORK");
        assert.match(error.message, /500/);
        // 错误消息与日志都不能带出 pkey。
        assert.ok(!error.message.includes(pkey));
        const messages = host.log.entries
          .map((entry) => entry.message)
          .join("\n");
        assert.match(messages, /\[play\] 读取播放页失败/);
        assert.match(messages, /NETWORK/);
        assert.ok(!messages.includes(pkey));
      },
    ));

  test("播放页缺少 device 时抛 PARSE 错误", () =>
    withHost(
      {
        http: handler({
          [v1Url]: { text: "<html><body>维护中</body></html>" },
        }),
      },
      async (host) => {
        const error = await captureError(() =>
          host.call(source, "resolvePlay", [episode]),
        );
        assert.equal(error.code, "PARSE");
        assert.match(error.message, /device/);
        // 解析失败说明站点改版或代码有 bug，用 error 级别与网络抖动区分。
        const entry = host.log.entries.find((item) =>
          item.message.includes("读取播放页失败"),
        );
        assert.ok(entry);
        assert.equal(entry.level, "error");
        assert.match(entry.message, /PARSE/);
      },
    ));

  test("完整性检查脚本异常时把普通错误归类为 PARSE", () =>
    withHost(
      {
        http: handler({
          [v1Url]: {
            text: `<script>params['device'] = 'abc';</script><script>/*-- 浏览器完整性检查 --*/var x = 1;</script>`,
          },
        }),
      },
      async (host) => {
        const error = await captureError(() =>
          host.call(source, "resolvePlay", [episode]),
        );
        assert.equal(error.code, "PARSE");
        assert.match(error.message, /解析视频地址失败/);
      },
    ));

  test("缺少取流参数直接报错", () =>
    withHost({}, async (host) => {
      const error = await captureError(() =>
        host.call(source, "resolvePlay", [
          { id: "x", title: "x", extras: { vid: "x" } },
        ]),
      );
      assert.equal(error.code, "PARSE");
      assert.equal(host.http.requests.length, 0);
    }));
});

describe("播放流类型", () => {
  test("按路径或查询串里的扩展名推断", () => {
    assert.equal(streamKindOf("https://media.example/vod/index.m3u8"), "hls");
    assert.equal(streamKindOf("https://media.example/a.mp4?token=1"), "mp4");
    assert.equal(streamKindOf("https://media.example/a.flv"), "flv");
    assert.equal(streamKindOf("https://media.example/a.mpd"), "dash");
    // 腾讯 CDN 把文件名放在查询串里：…/?fname=hd.mp4
    assert.equal(
      streamKindOf(
        "https://njc-download.ftn.qq.com/ftn_handler/abc123/?fname=hd.mp4",
      ),
      "mp4",
    );
    assert.equal(streamKindOf("https://media.example/noext"), "other");
    assert.equal(streamKindOf(""), "other");
  });
});

describe("目录请求参数", () => {
  test("未选择任何条件时使用默认分类与排序", () =>
    withHost(
      {
        http: handler({
          [`${SITE_URL}/movie/?orderby=date`]: { text: CATALOG_PAGE1_HTML },
        }),
      },
      async () => {
        const page = await catalog({});
        assert.equal(page.items.length, 2);
      },
    ));
});
