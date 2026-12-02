import { log, SourceError } from "@plugscape/sdk";

/** 关键词、标题等用户可见长文本在日志里截断，避免刷屏。 */
export function truncate(value: string, max = 40): string {
  const text = value.trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * 日志里使用的地址：只保留主机名与第一段路径。
 *
 * 取流链路的查询串里有 `pkey`、`ckey`、`ip`、`time` 等一次性凭据，
 * 播放器脚本的文件名又直接由 `vid` 组成，因此日志里既不保留查询串，
 * 也不保留第二段之后的路径。需要定位具体作品时，由各模块单独记录公开的详情页路径。
 */
export function loggableUrl(value: string): string {
  try {
    const url = new URL(value);
    const first = url.pathname.split("/").find((segment) => segment.length > 0);
    return first ? `${url.host}/${first}` : url.host;
  } catch {
    return (value.split(/[?#]/)[0] ?? "").trim();
  }
}

/** 兜底脱敏：把文本里出现的 http(s) 地址都换成 `loggableUrl` 形式。 */
export function scrubUrls(text: string): string {
  return text.replace(/https?:\/\/[^\s"'<>）)]+/g, (match) =>
    loggableUrl(match),
  );
}

/** 记录一次成功的步骤，`context` 会按 JSON 追加在消息后面。 */
export function logStep(
  scope: string,
  message: string,
  context?: Record<string, unknown>,
): void {
  if (context) {
    log.info(`[${scope}] ${message}`, context);
    return;
  }
  log.info(`[${scope}] ${message}`);
}

/**
 * 记录一次失败：`scope` 是模块，`step` 是出错时的步骤。
 * 消息里的 URL 会先脱敏，避免把播放凭据带进宿主日志。
 *
 * 网络类失败通常是临时问题，记为 `warn`；解析失败说明站点改版或代码有 bug，
 * 记为 `error`，方便在日志里区分「等会儿再试」和「需要修」。
 */
export function logFailure(
  scope: string,
  step: string,
  error: unknown,
  context?: Record<string, unknown>,
): void {
  const code = error instanceof SourceError ? error.code : "UNKNOWN";
  const raw = error instanceof Error ? error.message : String(error);
  const payload = { code, message: scrubUrls(raw), ...context };
  if (code === "PARSE" || code === "UNKNOWN" || code === "UNIMPLEMENTED") {
    log.error(`[${scope}] ${step}失败`, payload);
    return;
  }
  log.warn(`[${scope}] ${step}失败`, payload);
}
