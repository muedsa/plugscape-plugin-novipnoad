import { type DomQueries, type MediaRow, SourceError } from "@plugscape/sdk";
import { SITE_URL } from "./consts.ts";
import { requestDom } from "./http.ts";
import { logFailure, logStep } from "./logging.ts";
import { CARD_FIELDS, parseSmartBoxRow } from "./media.ts";

const HOME_QUERIES = {
  sections: {
    select: "#body #content .smart-box[id]",
    fields: { title: { select: ".smart-box-head h2", read: "text" } },
    lists: { cards: { select: ".video-item", fields: CARD_FIELDS } },
  },
} as const satisfies DomQueries;

/**
 * 插件首页：解析站首页带标题的栏目块（`#body #content .smart-box[id]`）。
 * 栏目顺序即站点顺序，宿主按此展示。
 */
export async function home(): Promise<{ rows: MediaRow[] }> {
  const started = Date.now();
  try {
    const data = await requestDom(`${SITE_URL}/`, HOME_QUERIES, {
      referer: `${SITE_URL}/`,
    });
    if (data.sections.length === 0) {
      throw new SourceError("PARSE", "未找到首页栏目：站点模板可能已改版");
    }

    const rows = data.sections
      .map((section, index) => parseSmartBoxRow(section, `home-${index + 1}`))
      .filter((row): row is MediaRow => row !== null);
    if (rows.length === 0) {
      throw new SourceError("PARSE", "首页栏目没有可展示的卡片");
    }

    logStep("home", "首页解析完成", {
      boxes: data.sections.length,
      rows: rows.length,
      cards: rows.reduce((total, row) => total + row.items.length, 0),
      elapsedMs: Date.now() - started,
    });
    return { rows };
  } catch (error) {
    logFailure("home", "首页", error, { elapsedMs: Date.now() - started });
    throw error;
  }
}
