import {
  type Alternative,
  type Episode,
  type PlaybackDescriptor,
  SourceError,
} from "@plugscape/sdk";
import { CHROME_USER_AGENT, PLAY_HOST, PLAY_URL, SITE_URL } from "./consts.ts";
import { decryptJson } from "./decrypt.ts";
import { requestText } from "./http.ts";
import { logFailure, loggableUrl, logStep } from "./logging.ts";
import { absolutizeUrl, streamKindOf } from "./util.ts";
import { deriveCkeyVkey } from "./wasm/ckey.ts";

interface PlayerPageInfo {
  device: string;
  /** 内嵌在播放页里的浏览器完整性检查脚本，含 wasm 的 base64。 */
  encryptedJs: string;
}

interface VKey {
  ref?: string;
  ip?: string;
  time?: string;
}

interface VideoQuality {
  name?: string;
  url?: string;
  type?: string;
}

interface VideoUrlInfo {
  code?: number;
  quality?: VideoQuality[];
  defaultQuality?: number;
  pic?: string;
}

/** 播放页脚本变量：`params['device'] = '...'`。 */
const DEVICE_REGEX = /params\['device']\s*=\s*'(\w+)'/;
/** 播放器页给出的接口地址：`const jsapi = '...';`。 */
const JSAPI_REGEX = /const\s+jsapi\s*=\s*'(.*?)';/;
/** 接口返回的加密地址：`var videoUrl = JSON.decrypt('...');`。 */
const VIDEO_URL_REGEX =
  /var\s+videoUrl\s*=\s*JSON\.decrypt\(\s*['"](.*?)['"]\s*\)\s*;/;
const INTEGRITY_MARKER = "/*-- 浏览器完整性检查 --*/";

/**
 * 取流链要发 4 个请求，宿主默认单次调用只给 30 秒。
 * 这里给整条链留一个总预算，后面的请求按剩余时间收缩超时，超时即回退详情页。
 */
const PLAY_CHAIN_BUDGET_MS = 24_000;
const MIN_REQUEST_TIMEOUT_MS = 5_000;

function remainingTimeout(deadline: number): number {
  return Math.max(MIN_REQUEST_TIMEOUT_MS, deadline - Date.now());
}

/**
 * 播放页地址。Kotlin 原实现把 vid/pkey/ref 原样拼进查询串。pkey 本身是 URL 编码过的
 * （形如 `...%2F...%3D`），再编码一次会让服务端校验失败，因此不要 encode。
 */
function playerPageUrl(vid: string, pkey: string, ref: string): string {
  return `${PLAY_URL}/v1/?url=${vid}&pkey=${pkey}&ref=${ref}`;
}

/** 取第一段播放信息页，取出 device 和完整性检查脚本。 */
async function readPlayerPage(
  vid: string,
  pkey: string,
  ref: string,
  deadline: number,
): Promise<PlayerPageInfo> {
  const text = await requestText(playerPageUrl(vid, pkey, ref), {
    referer: `${SITE_URL}/`,
    timeoutMs: remainingTimeout(deadline),
  });

  const device = DEVICE_REGEX.exec(text)?.[1];
  if (!device) {
    throw new SourceError("PARSE", "解析播放信息失败：缺少 device");
  }

  const markerIndex = text.indexOf(INTEGRITY_MARKER);
  if (markerIndex < 0) {
    throw new SourceError("PARSE", "解析播放信息失败：缺少完整性检查脚本");
  }
  const tail = text.slice(markerIndex + INTEGRITY_MARKER.length);
  const endIndex = tail.indexOf("</script>");
  const encryptedJs = endIndex < 0 ? tail : tail.slice(0, endIndex);
  if (!encryptedJs.trim()) {
    throw new SourceError("PARSE", "解析播放信息失败：完整性检查脚本为空");
  }
  return { device, encryptedJs };
}

/** 取播放器页，读出 jsapi 地址。 */
async function readJsapi(
  vid: string,
  device: string,
  pageUrl: string,
  deadline: number,
): Promise<string> {
  // player.php 的 WAF 要求 Referer 是本页播放页 URL，站点首页的 Referer 会 403。
  const playerHtml = await requestText(
    `${PLAY_URL}/v1/player.php?id=${vid}&device=${device}`,
    { referer: pageUrl, timeoutMs: remainingTimeout(deadline) },
  );
  const jsapi = JSAPI_REGEX.exec(playerHtml)?.[1]?.trim();
  if (!jsapi) {
    throw new SourceError("PARSE", "解析播放信息失败：缺少 jsapi");
  }
  return jsapi;
}

/** 用 wasm 派生的 ckey/vkey 取加密播放地址。 */
async function readEncryptedVideoUrl(
  jsapi: string,
  ckey: string,
  vkey: VKey,
  deadline: number,
): Promise<string> {
  // 和播放页里的 script.src 拼法一致：ref 需要 encodeURIComponent（页面里是
  // `ref=${encodeURIComponent(ref)}`）；ckey 用大写。
  const apiUrl = `${absolutizeUrl(jsapi, PLAY_URL)}?ckey=${ckey.toUpperCase()}&ref=${encodeURIComponent(vkey.ref ?? "")}&ip=${vkey.ip ?? ""}&time=${vkey.time ?? ""}`;
  // jsapi 是脚本资源，必须用资源式请求头：带文档导航标记会被播放器域名的 WAF 403。
  // 浏览器从播放页跨域加载脚本时 Referer 只发播放器域名（strict-origin-when-cross-origin）。
  const apiText = await requestText(apiUrl, {
    referer: `${PLAY_URL}/`,
    timeoutMs: remainingTimeout(deadline),
    profile: "resource",
  });

  const encrypted = VIDEO_URL_REGEX.exec(apiText)?.[1];
  if (!encrypted) {
    throw new SourceError("PARSE", "解析播放信息失败：缺少 videoUrl");
  }
  return encrypted;
}

function parseVKey(value: string): VKey {
  try {
    return JSON.parse(value) as VKey;
  } catch {
    throw new SourceError("PARSE", "解析 vkey 失败：不是有效 JSON");
  }
}

/** Origin/Referer 不传入。 */
function playbackHeaders(): Record<string, string> {
  return {
    // Origin: `${PLAY_URL}/`,
    "User-Agent": CHROME_USER_AGENT,
    // Referer: `${SITE_URL}/`,
  };
}

/** 完整取流链：device → 完整性检查 wasm → ckey/vkey → jsapi → RC4 解密 JSON。 */
async function resolveStream(
  vid: string,
  pkey: string,
  ref: string,
): Promise<PlaybackDescriptor> {
  const started = Date.now();
  const deadline = started + PLAY_CHAIN_BUDGET_MS;
  // 每一步先更新 step，失败时日志就能定位是哪一步断的。
  let step = "读取播放页";

  try {
    const playerStarted = Date.now();
    const { device, encryptedJs } = await readPlayerPage(
      vid,
      pkey,
      ref,
      deadline,
    );
    logStep("play", "播放页解析完成", {
      elapsedMs: Date.now() - playerStarted,
      integrityBytes: encryptedJs.length,
    });

    step = "派生 ckey/vkey";
    const deriveStarted = Date.now();
    const { ckey, vkey, fingerprint, variant, values } =
      deriveCkeyVkey(encryptedJs);
    // 站点的 CSS 宽度与指纹每次响应都会变，指纹与 ckey 长度是判断「脚本改版」的关键信息；
    // ckey 本身是凭据，只记长度。
    logStep("play", "ckey/vkey 派生完成", {
      elapsedMs: Date.now() - deriveStarted,
      variant,
      gridWidth: fingerprint?.gridWidth ?? null,
      cssWidth: fingerprint?.cssWidth ?? null,
      extraMagics: fingerprint?.extraMagics ?? [],
      values: values ?? [],
      ckeyLength: ckey.length,
    });

    step = "请求 player.php";
    const jsapiStarted = Date.now();
    const jsapi = await readJsapi(
      vid,
      device,
      playerPageUrl(vid, pkey, ref),
      deadline,
    );
    logStep("play", "jsapi 地址获取完成", {
      elapsedMs: Date.now() - jsapiStarted,
      jsapi: loggableUrl(jsapi),
    });

    step = "请求 jsapi";
    const apiStarted = Date.now();
    const encryptedVideoUrl = await readEncryptedVideoUrl(
      jsapi,
      ckey,
      parseVKey(vkey),
      deadline,
    );
    logStep("play", "加密播放地址获取完成", {
      elapsedMs: Date.now() - apiStarted,
      cipherBytes: encryptedVideoUrl.length,
    });

    step = "解密播放信息";
    let info: VideoUrlInfo;
    try {
      info = await decryptJson<VideoUrlInfo>(encryptedVideoUrl, PLAY_HOST);
    } catch (error) {
      throw new SourceError(
        "PARSE",
        `解析播放地址失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const quality = (info.quality ?? []).filter(
      (item): item is VideoQuality & { url: string } =>
        typeof item?.url === "string" && item.url.length > 0,
    );
    if (quality.length === 0) {
      throw new SourceError("PARSE", "解析播放地址失败：没有可用清晰度");
    }

    const rawIndex = info.defaultQuality ?? 0;
    const index =
      Number.isInteger(rawIndex) && rawIndex >= 0 && rawIndex < quality.length
        ? rawIndex
        : 0;
    const primary = quality[index] as VideoQuality & { url: string };
    const url = absolutizeUrl(primary.url, PLAY_URL);
    const headers = playbackHeaders();

    const alternatives: Alternative[] = quality
      .map((item, position) => ({
        id: `quality-${position}`,
        label: item.name?.trim() || `清晰度 ${position + 1}`,
        url: absolutizeUrl(item.url as string, PLAY_URL),
        kind: streamKindOf(item.url as string),
        headers: { ...headers },
      }))
      .filter((item) => item.url !== url);

    logStep("play", "解密完成", {
      code: info.code ?? null,
      qualities: quality.length,
      selected: primary.name ?? null,
      selectedIndex: index,
      alternatives: alternatives.length,
      kind: streamKindOf(url),
      totalMs: Date.now() - started,
    });

    return {
      url,
      kind: streamKindOf(url),
      headers,
      ...(alternatives.length > 0 ? { alternatives } : {}),
    };
  } catch (error) {
    logFailure("play", step, error, { totalMs: Date.now() - started });
    if (error instanceof SourceError) throw error;
    // wasm 解释器、JSON 解析等抛出的是普通 Error，统一归类为解析失败。
    throw new SourceError(
      "PARSE",
      `解析视频地址失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * 解析剧集播放地址。
 *
 * 解析失败直接抛 `SourceError`，把问题交给宿主提示：
 * Kotlin 实现失败时回退成 `MediaSniffingSource`，由 TvBox 用 WebView 嗅探播放；
 * Plugscape 没有 WebView 嗅探能力，返回详情页地址只会让播放器去播一个 HTML 页面，
 * 既播不了也掩盖了真实错误，因此这里不再做那种回退。
 */
export async function resolvePlay(
  episode: Episode,
): Promise<PlaybackDescriptor> {
  const extras = episode.extras ?? {};
  const vid = extras.vid?.trim() ?? "";
  const pkey = extras.pkey?.trim() ?? "";
  const ref = extras.ref?.trim() ?? "";
  if (!vid || !pkey || !ref) {
    const error = new SourceError("PARSE", "缺少播放参数 vid/pkey/ref");
    logFailure("play", "校验参数", error, {
      hasVid: vid.length > 0,
      hasPkey: pkey.length > 0,
      hasRef: ref.length > 0,
    });
    throw error;
  }

  // 不记录 vid/pkey：日志里只用详情页路径标识剧集。
  return resolveStream(vid, pkey, ref);
}
