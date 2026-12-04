import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  episodeNumberFrom,
  parseTitle,
  stripMatchSuffix,
  trailingEpisodeNumber,
} from "../src/title.ts";

describe("标题智能拆分", () => {
  test("【类型】正题 (年份)【字幕】", () => {
    assert.deepEqual(parseTitle("【历史/奇幻】奥德赛 (2026)【中英字幕】"), {
      title: "奥德赛 (2026)",
      subtitle: "历史/奇幻",
    });
  });

  test("多段【】后缀一起丢弃", () => {
    assert.deepEqual(
      parseTitle(
        "【美剧】天才保姆 The Nanny S06E09【大大字幕组】【更新至9集】",
      ),
      {
        title: "天才保姆 The Nanny S06E09",
        subtitle: "美剧",
      },
    );
  });

  test("没有前缀时只去后缀，没有【】时保持原样", () => {
    assert.deepEqual(parseTitle("雷神4 (2022)【官方中字】"), {
      title: "雷神4 (2022)",
      subtitle: "",
    });
    assert.deepEqual(parseTitle("普通标题"), {
      title: "普通标题",
      subtitle: "",
    });
  });

  test("压缩空白，避免双空格留在标题里", () => {
    assert.deepEqual(
      parseTitle("【惊悚/犯罪】误杀瞒天记3  (2026)【官方中字】"),
      {
        title: "误杀瞒天记3 (2026)",
        subtitle: "惊悚/犯罪",
      },
    );
  });

  test("只有【】时不产生空标题", () => {
    assert.deepEqual(parseTitle("【暂无资源】"), {
      title: "【暂无资源】",
      subtitle: "",
    });
  });
});

describe("弹幕匹配用的标题与集数", () => {
  test("去除结尾的括号说明、纯数字与数字-数字", () => {
    assert.equal(stripMatchSuffix("奥德赛 (2026)"), "奥德赛");
    assert.equal(stripMatchSuffix("末路兼职 (8集全)"), "末路兼职");
    assert.equal(stripMatchSuffix("某剧 2026"), "某剧");
    // 三种规则循环生效：先去掉括号，再去掉年份。
    assert.equal(stripMatchSuffix("某剧 2026 (8集全)"), "某剧");
    assert.equal(stripMatchSuffix("雅嘎疑云 Yaga 07-08"), "雅嘎疑云 Yaga");
    // 状态词先去掉，再处理它前面的集数。
    assert.equal(stripMatchSuffix("流人 第六季 06 完结"), "流人 第六季");
    assert.equal(stripMatchSuffix("某剧 已完结"), "某剧");
    // 名字里的数字（不独立成词）不能被误删。
    assert.equal(stripMatchSuffix("误杀瞒天记3 (2026)"), "误杀瞒天记3");
    assert.equal(stripMatchSuffix("普通标题"), "普通标题");
  });

  test("单集：标题结尾纯数字作为集数", () => {
    assert.equal(trailingEpisodeNumber("某剧 07"), 7);
    assert.equal(trailingEpisodeNumber("流人 第六季 06 完结"), 6);
    assert.equal(trailingEpisodeNumber("奥德赛 (2026)"), null);
    assert.equal(trailingEpisodeNumber("误杀瞒天记3"), null);
  });

  test("多集：取剧集标题里的第一个数字", () => {
    assert.equal(episodeNumberFrom("E02"), 2);
    assert.equal(episodeNumberFrom("E08 End"), 8);
    assert.equal(episodeNumberFrom("第3集"), 3);
    assert.equal(episodeNumberFrom("正片"), null);
  });
});
