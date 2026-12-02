import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { PLAY_HOST } from "../src/consts.ts";
import { decryptJsonText, deriveRc4Key, keyHash, rc4 } from "../src/decrypt.ts";
import { encryptJsonText } from "./fixtures.ts";

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

/** 用 rc4 加密 ASCII 明文，返回大写十六进制密文。 */
function rc4Hex(key: string, plaintext: string): string {
  const data = utf8(plaintext);
  rc4(utf8(key), data);
  return hex(data);
}

describe("RC4", () => {
  // 经典 RC4 测试向量，用来确认 rc4 本身与标准实现一致。
  test("匹配已知测试向量", () => {
    assert.equal(rc4Hex("Key", "Plaintext"), "BBF316E8D940AF0AD3");
    assert.equal(rc4Hex("Wiki", "pedia"), "1021BF0420");
    assert.equal(
      rc4Hex("Secret", "Attack at dawn"),
      "45A01F645FC35B383552544B9BF5",
    );
  });

  test("加解密可逆", () => {
    const key = deriveRc4Key(12345);
    const plaintext = utf8('{"quality":[{"name":"高清"}]}');
    const encrypted = plaintext.slice();
    rc4(key, encrypted);
    assert.notDeepEqual(encrypted, plaintext);
    rc4(key, encrypted);
    assert.deepEqual(encrypted, plaintext);
  });

  test("空数据不抛错", () => {
    const data = new Uint8Array(0);
    rc4(deriveRc4Key(777), data);
    assert.equal(data.length, 0);
  });
});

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

describe("decryptJsonText", () => {
  test("解回 UTF-8 JSON", () => {
    const payload = {
      code: 200,
      quality: [
        { name: "高清", url: "https://media.example/1080p.m3u8", type: "hls" },
        { name: "标清", url: "https://media.example/720p.m3u8", type: "hls" },
      ],
      defaultQuality: 0,
      pic: "",
    };
    const ciphertext = encryptJsonText(JSON.stringify(payload), PLAY_HOST);
    const decrypted = decryptJsonText(ciphertext, PLAY_HOST);
    assert.deepEqual(JSON.parse(decrypted), payload);
  });

  test("不同 host 解出不同内容", () => {
    const ciphertext = encryptJsonText('{"code":200}', PLAY_HOST);
    assert.notEqual(
      decryptJsonText(ciphertext, PLAY_HOST),
      decryptJsonText(ciphertext, "other.novipnoad.uk"),
    );
  });

  test("空密文抛错", () => {
    assert.throws(() => decryptJsonText("", PLAY_HOST), /密文为空/);
  });

  test("非法 Base64 抛错", () => {
    assert.throws(() => decryptJsonText("not base64!!", PLAY_HOST));
  });
});
