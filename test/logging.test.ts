import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { loggableUrl, scrubUrls, truncate } from "../src/logging.ts";

describe("日志脱敏", () => {
  test("loggableUrl 只保留主机名与第一段路径", () => {
    assert.equal(
      loggableUrl("https://player.novipnoad.uk/v1/?url=ftn-1&pkey=abc%2Fdef"),
      "player.novipnoad.uk/v1",
    );
    assert.equal(
      loggableUrl("https://www.novipnoad.uk/movie/155144.html"),
      "www.novipnoad.uk/movie",
    );
    assert.equal(loggableUrl("https://www.novipnoad.uk/"), "www.novipnoad.uk");
    assert.equal(
      loggableUrl(
        "https://enc-vod.oss-internal.novipnoad.uk/ftn/1795690810.js?ckey=X",
      ),
      "enc-vod.oss-internal.novipnoad.uk/ftn",
    );
    assert.equal(loggableUrl("not a url?pkey=1"), "not a url");
  });

  test("scrubUrls 清掉消息里的查询串", () => {
    const scrubbed = scrubUrls(
      "请求失败[status:403]：https://player.novipnoad.uk/v1/?url=ftn-1&pkey=secret",
    );
    assert.ok(!scrubbed.includes("pkey"));
    assert.ok(!scrubbed.includes("secret"));
    assert.match(scrubbed, /player\.novipnoad\.uk\/v1/);
  });

  test("truncate 截断长文本", () => {
    assert.equal(truncate("  短  "), "短");
    assert.equal(truncate("abcdefghij", 4), "abcd…");
    assert.equal(truncate("abcd", 4), "abcd");
  });
});
