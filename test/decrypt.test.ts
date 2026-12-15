import assert from "node:assert/strict";
import { createMockHost } from "@plugscape/testing";
import { describe, test } from "vitest";
import { PLAY_HOST } from "../src/consts.ts";
import { decryptJson, deriveRc4Key, keyHash } from "../src/decrypt.ts";
import { encryptJsonText } from "./fixtures.ts";

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

/** decryptJson 会调用宿主 binary.transform，Node 里需要先安装模拟宿主桥。 */
async function withHost<T>(body: () => Promise<T>): Promise<T> {
  const host = createMockHost();
  try {
    return await body();
  } finally {
    host.restore();
  }
}

describe("播放地址密钥派生", () => {
  test("host 过短时固定返回 999", () => {
    assert.equal(keyHash(utf8("short")), 999);
    assert.equal(keyHash(utf8("")), 999);
    assert.equal(keyHash(utf8("0123456789abcdef")), 999);
  });

  test("返回值落在 16 位范围内且对 host 敏感", () => {
    const base = keyHash(utf8(PLAY_HOST));
    assert.ok(Number.isInteger(base));
    assert.ok(base >= 0 && base <= 0xffff);
    assert.equal(base, keyHash(utf8(PLAY_HOST)));

    const other = keyHash(utf8("player.novipnoad.ug"));
    assert.notEqual(other, base);
    // 前缀不匹配时 sum 项会改变结果。
    assert.notEqual(keyHash(utf8("x".repeat(17))), base);
  });

  test("派生 8 字节密钥且对 hash 敏感", () => {
    const key = deriveRc4Key(0);
    assert.equal(key.length, 8);
    assert.notDeepEqual(deriveRc4Key(1), key);
    assert.deepEqual(deriveRc4Key(0xffff), deriveRc4Key(0xffff));
    for (const byte of key) {
      assert.ok(Number.isInteger(byte) && byte >= 0 && byte <= 255);
    }
  });
});

describe("decryptJson", () => {
  test("一次宿主调用完成 Base64 → RC4 → UTF-8 → JSON", () =>
    withHost(async () => {
      const payload = {
        code: 200,
        quality: [
          {
            name: "高清",
            url: "https://media.example/1080p.m3u8",
            type: "hls",
          },
          { name: "标清", url: "https://media.example/720p.m3u8", type: "hls" },
        ],
        defaultQuality: 0,
        pic: "",
      };
      const ciphertext = encryptJsonText(JSON.stringify(payload), PLAY_HOST);
      assert.deepEqual(await decryptJson(ciphertext, PLAY_HOST), payload);
    }));

  test("不同 host 的密钥解不出原 JSON", () =>
    withHost(async () => {
      const ciphertext = encryptJsonText('{"code":200}', PLAY_HOST);
      await assert.rejects(decryptJson(ciphertext, "other.novipnoad.uk"));
    }));

  test("空密文抛错", () =>
    withHost(async () => {
      await assert.rejects(decryptJson("", PLAY_HOST), /密文为空/);
    }));

  test("非法 Base64 抛错", () =>
    withHost(async () => {
      await assert.rejects(decryptJson("not base64!!", PLAY_HOST));
    }));
});
