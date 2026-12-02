import {
  type ChannelContent,
  type MediaRow,
  SourceError,
} from "@plugscape/sdk";
import { CARD_ASPECT } from "./consts.ts";
import { home } from "./home.ts";
import { logFailure, logStep } from "./logging.ts";

/** 渠道 ID 对应首页栏目的位置（从 0 开始），顺序与站点首页一致。 */
const CHANNEL_ROWS: Readonly<Record<string, number>> = {
  "home-1": 0,
  "home-2": 1,
  "home-3": 2,
  "home-4": 3,
  "home-5": 4,
  "home-6": 5,
  "home-7": 6,
  "home-8": 7,
};

/**
 * 应用首页会一次性拉取多个渠道，短时间内复用同一份首页解析结果，
 * 避免打开首页就请求站点 8 次。
 */
const HOME_CACHE_TTL_MS = 60_000;

let homeCache: { rows: MediaRow[]; expiresAt: number } | null = null;
let pendingHome: Promise<MediaRow[]> | null = null;

/** 清空首页缓存（测试用）。 */
export function resetChannelCache(): void {
  homeCache = null;
  pendingHome = null;
}

/** 读取首页栏目，带 60 秒缓存与并发合并。 */
async function loadHomeRows(): Promise<MediaRow[]> {
  const now = Date.now();
  if (homeCache && homeCache.expiresAt > now) {
    return homeCache.rows;
  }
  if (!pendingHome) {
    pendingHome = home()
      .then(({ rows }) => {
        homeCache = { rows, expiresAt: Date.now() + HOME_CACHE_TTL_MS };
        return rows;
      })
      .finally(() => {
        pendingHome = null;
      });
  }
  return pendingHome;
}

/**
 * App 首页订阅渠道：取 `home()` 的第 N 个栏目。
 *
 * 站点首页栏目的具体名字会随当天内容变化，因此渠道只固定「第几个」，
 * `plugin.json` 里的标题需要和站点当前栏目标题保持一致。
 */
export async function getChannel(channelId: string): Promise<ChannelContent> {
  const started = Date.now();
  const index = CHANNEL_ROWS[channelId];
  if (index === undefined) {
    const error = new SourceError("NOT_FOUND", `未知渠道：${channelId}`);
    logFailure("channel", "渠道", error, { channel: channelId });
    throw error;
  }

  try {
    const rows = await loadHomeRows();
    const row = rows[index];
    if (!row) {
      throw new SourceError(
        "PARSE",
        `首页只有 ${rows.length} 个栏目，缺少第 ${index + 1} 个`,
      );
    }
    logStep("channel", "渠道加载完成", {
      channel: channelId,
      row: index + 1,
      title: row.title,
      items: row.items.length,
      elapsedMs: Date.now() - started,
    });
    return {
      items: row.items,
      layout: row.layout ?? "wide",
      aspect: row.aspect ?? CARD_ASPECT,
    };
  } catch (error) {
    logFailure("channel", "渠道", error, {
      channel: channelId,
      elapsedMs: Date.now() - started,
    });
    throw error;
  }
}
