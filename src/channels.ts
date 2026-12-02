import { type ChannelContent, SourceError } from "@plugscape/sdk";
import { catalog } from "./catalog.ts";
import { CARD_ASPECT } from "./consts.ts";
import { logFailure, logStep } from "./logging.ts";

/** 渠道 ID 与目录分类一一对应，均按站点默认的「时间」排序取第一页。 */
const CHANNEL_CATEGORIES: Readonly<Record<string, string>> = {
  movie: "movie",
  tv: "tv",
  anime: "anime",
};

/** App 首页订阅渠道：复用目录第一页。 */
export async function getChannel(channelId: string): Promise<ChannelContent> {
  const started = Date.now();
  const category = CHANNEL_CATEGORIES[channelId];
  if (!category) {
    const error = new SourceError("NOT_FOUND", `未知渠道：${channelId}`);
    logFailure("channel", "渠道", error, { channel: channelId });
    throw error;
  }
  try {
    const page = await catalog({ category: [category], orderby: ["date"] });
    logStep("channel", "渠道加载完成", {
      channel: channelId,
      category,
      items: page.items.length,
      elapsedMs: Date.now() - started,
    });
    return {
      items: page.items,
      layout: "wide",
      aspect: CARD_ASPECT,
    };
  } catch (error) {
    // catalog 已记录具体失败，这里补上渠道维度。
    logFailure("channel", "渠道", error, {
      channel: channelId,
      elapsedMs: Date.now() - started,
    });
    throw error;
  }
}
