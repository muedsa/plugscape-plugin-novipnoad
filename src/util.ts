/** 与宿主和站点交互时共用的小工具。 */

/** 把相对地址补全为绝对地址，供宿主直接加载图片。 */
export function absolutizeUrl(value: string, base: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  try {
    return new URL(trimmed, `${base}/`).href;
  } catch {
    return trimmed;
  }
}

/**
 * 只保留地址的路径部分，用作跨域名稳定的作品 ID。
 * 站点下单页地址形如 `/movie/155144.html`、`/tv/korea/154887.html`。
 */
export function toPath(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const url = new URL(trimmed);
      return `${url.pathname}${url.search}`;
    }
  } catch {
    return trimmed;
  }
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

const KIND_BY_EXTENSION: Readonly<
  Record<string, "hls" | "dash" | "mp4" | "flv">
> = {
  m3u8: "hls",
  mp4: "mp4",
  flv: "flv",
  mpd: "dash",
};

/** 取路径或参数值的扩展名，忽略查询串和片段。 */
function extensionOf(value: string): string {
  const clean = (value.split(/[?#]/)[0] ?? "").trim().toLowerCase();
  return /\.([a-z0-9]+)$/.exec(clean)?.[1] ?? "";
}

/**
 * 按扩展名推断播放流类别，取流结果和备用清晰度共用。
 *
 * 站点常把文件名放在查询串里（例如腾讯 CDN 的 `…/?fname=hd.mp4`），
 * 因此除路径外还要看查询参数的值，否则会被误判成 `other`。
 */
export function streamKindOf(
  value: string,
): "hls" | "dash" | "mp4" | "flv" | "other" {
  const candidates: string[] = [];
  try {
    const url = new URL(value);
    candidates.push(url.pathname);
    for (const [, parameter] of url.searchParams) {
      candidates.push(parameter);
    }
  } catch {
    candidates.push(value);
  }

  for (const candidate of candidates) {
    const kind = KIND_BY_EXTENSION[extensionOf(candidate)];
    if (kind) return kind;
  }
  return "other";
}
