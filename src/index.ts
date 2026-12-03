import { defineSource } from "@plugscape/sdk";
import { catalog, catalogConfig } from "./catalog.ts";
import { getChannel } from "./channels.ts";
import { getDetail } from "./detail.ts";
import { home } from "./home.ts";
import { resolvePlay } from "./play.ts";
import { search } from "./search.ts";

/** NO视频插件入口：首页、目录、搜索、详情与取流。 */
export default defineSource({
  inin() {},
  home,
  getChannel,
  catalogConfig,
  catalog,
  search,
  getDetail,
  resolvePlay,
});
