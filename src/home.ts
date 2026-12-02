import { type MediaRow, SourceError } from "@plugscape/sdk";
import { SITE_URL } from "./consts.ts";
import { requestHtml } from "./http.ts";
import { logFailure, logStep } from "./logging.ts";
import { parseSmartBox } from "./media.ts";

/**
 * 插件首页：解析站首页带标题的栏目块（`#body #content .smart-box[id]`）。
 * 栏目顺序即站点顺序，宿主按此展示。
 */
export async function home(): Promise<{ rows: MediaRow[] }> {
  const started = Date.now();
  try {
    const document = await requestHtml(`${SITE_URL}/`, {
      referer: `${SITE_URL}/`,
    });
    const boxes = document.select("#body #content .smart-box[id]");
    if (boxes.length === 0) {
      throw new SourceError("PARSE", "未找到首页栏目：站点模板可能已改版");
    }

    const rows = boxes
      .map((box, index) => parseSmartBox(box, `home-${index + 1}`))
      .filter((row): row is MediaRow => row !== null);
    if (rows.length === 0) {
      throw new SourceError("PARSE", "首页栏目没有可展示的卡片");
    }

    logStep("home", "首页解析完成", {
      boxes: boxes.length,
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
