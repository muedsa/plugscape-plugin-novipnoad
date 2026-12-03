import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { parseTitle } from "../src/title.ts";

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
