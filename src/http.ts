import {
  type DomQueries,
  type DomResult,
  http,
  SourceError,
} from "@plugscape/sdk";
import { CHROME_USER_AGENT, REQUEST_TIMEOUT_MS, SEC_CH_UA } from "./consts.ts";
import { loggableUrl } from "./logging.ts";

/**
 * 请求头档位。
 *
 * - `document`：请求 HTML 页面，按浏览器导航请求发头。
 * - `resource`：请求脚本等子资源，按浏览器资源请求发头。
 *
 * 播放器域名（`player.novipnoad.uk` / `enc-vod.*`）的 WAF 会拒绝带
 * 「文档导航」标记（`Accept: text/html…` 且 `Upgrade-Insecure-Requests: 1`）
 * 的 `.js` 请求，即使 URL 与 ckey 都正确也返回 403；改用资源式请求头即可通过。
 */
export type HeaderProfile = "document" | "resource";

export interface RequestOptions {
  referer?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  profile?: HeaderProfile;
}

function buildHeaders(options: RequestOptions): Record<string, string> {
  const resource = options.profile === "resource";
  const headers: Record<string, string> = {
    "User-Agent": CHROME_USER_AGENT,
    Accept: resource
      ? "*/*"
      : "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "Cache-Control": "no-cache",
    Pragma: "no-cache",
    Priority: "u=0, i",
    "Sec-Ch-Ua": SEC_CH_UA,
    "Sec-Ch-Ua-Platform": '"Windows"',
    ...(resource ? {} : { "Upgrade-Insecure-Requests": "1" }),
    ...options.headers,
  };
  if (options.referer) {
    headers.Referer = options.referer;
  }
  return headers;
}

// 错误消息会展示给用户并写进日志，不能带出 pkey 等查询串凭据。
function statusError(status: number, url: string): SourceError {
  return new SourceError(
    "NETWORK",
    `请求失败[status:${status}]：${loggableUrl(url)}`,
  );
}

/**
 * 请求文本页面，非 2xx 状态抛出 NETWORK 错误。
 * 播放器接口返回的是脚本而不是完整页面，取流链路上也走这里。
 */
export async function requestText(
  url: string,
  options: RequestOptions = {},
): Promise<string> {
  const response = await http.fetch(url, {
    headers: buildHeaders(options),
    timeoutMs: options.timeoutMs ?? REQUEST_TIMEOUT_MS,
    responseType: "text",
  });
  if (response.status < 200 || response.status >= 300) {
    throw statusError(response.status, url);
  }
  return response.text ?? "";
}

/**
 * 请求页面并在宿主侧完成解析与字段抽取。
 *
 * HTML 不进入插件运行环境，插件只拿到声明式查询的结果；
 * 非 2xx 或没有可解析正文时抛出 NETWORK 错误。
 */
export async function requestDom<Q extends DomQueries>(
  url: string,
  queries: Q,
  options: RequestOptions = {},
): Promise<DomResult<Q>> {
  const response = await http.fetchDom(url, {
    request: {
      headers: buildHeaders(options),
      timeoutMs: options.timeoutMs ?? REQUEST_TIMEOUT_MS,
      charset: "auto",
    },
    queries,
  });
  if (
    response.status < 200 ||
    response.status >= 300 ||
    response.data === null
  ) {
    throw statusError(response.status, url);
  }
  return response.data;
}
