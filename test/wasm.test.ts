import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "vitest";

import { deriveCkeyVkey } from "../src/wasm/ckey.ts";
import {
  CANVAS_MAGIC,
  DOM_MAGIC,
  djb2Hash,
  envHash,
  extractFingerprint,
  extractFingerprintValues,
  extractMagics,
  fnv1a32,
  isFingerprintArrayScript,
} from "../src/wasm/fingerprint.ts";
import {
  MiniInterpreter,
  run,
  WasmTrapError,
} from "../src/wasm/interpreter.ts";
import { WasmModule } from "../src/wasm/module.ts";
import {
  isV6Script,
  parseV6Script,
  v6Imports,
  v6Seed,
} from "../src/wasm/v6.ts";

/** 测试资源路径；用 URL 而不是 __dirname，宿主与 Node 都能解析。 */
function fixture(name: string): URL {
  return new URL(`./fixtures/${name}`, import.meta.url);
}

const integrityJs = readFileSync(fixture("integrity-v4.js"), "utf8");
const integrityV5Js = readFileSync(fixture("integrity-v5.js"), "utf8");
const integrityV6Js = readFileSync(fixture("integrity-v6.js"), "utf8");
const integrityV7Js = readFileSync(fixture("integrity-v7.js"), "utf8");
const integrityV8Js = readFileSync(fixture("integrity-v8.js"), "utf8");

/** 线上第 8 版（负数种子初值 + 旋转/取模新公式）的黄金值，抓取于 2026-12-15。 */
const GOLDEN_V8_VALUES = [23093, 8841, 207, 160, 761084358];
const GOLDEN_V8_SEED = 1198223298;
const GOLDEN_V8_CKEY = "a4a832c707ef01840c43f35f82a07e5fa21e286b";
const GOLDEN_V8_VKEY =
  '{"ref":"https://www.novipnoad.uk/movie/155291.html","ip":"180.165.28.183","time":"1797307987"}';

/** 线上第 7 版（随机标识符 + 新公式）的黄金值，抓取于 2026-12-15。 */
const GOLDEN_V7_VALUES = [45, 31309, -24474, 440029344, 161];
const GOLDEN_V7_SEED = 1936894581;
const GOLDEN_V7_CKEY = "4811e011c7f2fa9cfc448fb000832c590f192f4a";
const GOLDEN_V7_VKEY =
  '{"ref":"https://www.novipnoad.uk/movie/155049.html","ip":"180.165.28.183","time":"1797306195"}';

/** 线上第 6 版（XOR 字符串表 + k25 动态指纹）的黄金值，抓取于 2026-12-15。 */
const GOLDEN_V6_VALUES = [1163271109, 3666, 144, 34423, 194];
const GOLDEN_V6_SEED = -1879888724;
const GOLDEN_V6_CKEY = "8faa1ee2974b6d3e93383dba01f7d395f439202e";
const GOLDEN_V6_VKEY =
  '{"ref":"https://www.novipnoad.uk/movie/155300.html","ip":"180.165.28.183","time":"1797301370"}';

/** 线上第 5 版（数组指纹）的黄金值，抓取于 2026-12-03。 */
const GOLDEN_V5_VALUES = [136, 60338, 41697, 156, 85879];
const GOLDEN_V5_SEED = -42098959;
const GOLDEN_V5_CKEY = "96a3f805ce6ed253f82317d4042b27c32df978e2";
const GOLDEN_V5_VKEY =
  '{"ref":"https://www.novipnoad.uk/movie/155144.html","ip":"180.165.28.183","time":"1796283466"}';

/** 线上第 4 版完整性检查脚本的黄金值。 */
const GOLDEN_FINGERPRINT = {
  gridWidth: 161,
  canvasOk: true,
  domOk: true,
  cssWidth: 174,
  extraMagics: [71923],
};
const GOLDEN_CKEY = "743456046025a1d464deb9733dc63dc90f4e20af";
const GOLDEN_VKEY =
  '{"ref":"https://www.novipnoad.uk/movie/155076.html","ip":"180.165.28.183","time":"1795278577"}';
const GOLDEN_VKEY_BASE64 =
  "eyJyZWYiOiJodHRwczovL3d3dy5ub3ZpcG5vYWQudWsvbW92aWUvMTU1MDc2Lmh0bWwiLCJpcCI6IjE4MC4xNjUuMjguMTgzIiwidGltZSI6IjE3OTUyNzg1NzcifQ==";

describe("指纹提取", () => {
  test("integrity-v4.js 的指纹与黄金值一致", () => {
    const params = extractFingerprint(integrityJs);
    assert.deepEqual(params, GOLDEN_FINGERPRINT);
  });

  test("魔数按出现顺序收集，只认 4 位以上常量", () => {
    assert.deepEqual(
      extractMagics("a?83927:0;b?61934:0;c?71923:0;d?1:0;e?12345:0"),
      [83927, 61934, 71923, 12345],
    );
  });

  test("gridWidth = width - 左列 - 右列，cssWidth 退回第一个 width", () => {
    const js =
      "p.style.cssText='display:grid;grid-template-columns:10px 1fr 20px;width:100px;';" +
      "x.textContent='.b{width:33px!important;}';";
    const params = extractFingerprint(js);
    assert.equal(params.gridWidth, 70);
    assert.equal(params.cssWidth, 33);
    assert.deepEqual(params.extraMagics, []);
  });

  test("缺少关键片段时抛出中文错误", () => {
    assert.throws(
      () => extractFingerprint("var x = 1;"),
      /grid-template-columns/,
    );
    assert.throws(
      () =>
        extractFingerprint(
          "a.style.cssText='grid-template-columns:1px 1fr 2px';",
        ),
      /width:Npx/,
    );
    assert.throws(
      () =>
        extractFingerprint(
          "p.style.cssText='grid-template-columns:1px 1fr 2px;width:10px;';" +
            "x.textContent='color:red';",
        ),
      /textContent/,
    );
  });
});

describe("v5 数组指纹", () => {
  test("提取指纹数组与 FNV-1a 种子", () => {
    assert.deepEqual(extractFingerprintValues(integrityV5Js), GOLDEN_V5_VALUES);
    assert.equal(fnv1a32(GOLDEN_V5_VALUES), GOLDEN_V5_SEED);
  });

  test("FNV-1a 与 BigInt 参考实现逐值一致", () => {
    const reference = (values: number[]): number => {
      const mask = 0xffffffffn;
      let hash = 0x811c9dc5n;
      for (const value of values) {
        hash = (hash ^ BigInt(value)) & mask;
        hash = (hash * 16777619n) & mask;
        hash = ((hash << 13n) | (hash >> 19n)) & mask;
      }
      return Number(BigInt.asIntN(32, hash));
    };
    for (const sample of [
      [],
      [0],
      [1, 2, 3],
      GOLDEN_V5_VALUES,
      [2147483647, 123456],
    ]) {
      assert.equal(
        fnv1a32(sample),
        reference(sample),
        `FNV 不一致: ${sample.join(",")}`,
      );
    }
  });

  test("isFingerprintArrayScript 区分两版脚本", () => {
    assert.equal(isFingerprintArrayScript(integrityV5Js), true);
    assert.equal(isFingerprintArrayScript(integrityJs), false);
  });

  test("派生 v5 黄金 ckey/vkey", () => {
    const keys = deriveCkeyVkey(integrityV5Js);
    assert.equal(keys.variant, "v5");
    assert.deepEqual(keys.fingerprint, {
      gridWidth: 136,
      canvasOk: true,
      domOk: true,
      cssWidth: 156,
      extraMagics: [85879],
    });
    assert.equal(keys.ckey, GOLDEN_V5_CKEY);
    assert.equal(keys.vkey, GOLDEN_V5_VKEY);
  });

  test("v4 脚本仍走 v4 分支", () => {
    assert.equal(deriveCkeyVkey(integrityJs).variant, "v4");
  });
});

describe("v6 XOR 字符串表与 k25 指纹", () => {
  test("识别 v6 且不误判 v4/v5", () => {
    assert.equal(isV6Script(integrityV6Js), true);
    assert.equal(isV6Script(integrityJs), false);
    assert.equal(isV6Script(integrityV5Js), false);
    // 能被 v5 识别器匹配的脚本不允许被 v6 抢先认领
    assert.equal(isFingerprintArrayScript(integrityV6Js), false);
  });

  test("解析字符串表、wasm 分片与 k25 指纹", () => {
    const parsed = parseV6Script(integrityV6Js);
    assert.deepEqual(parsed.values, GOLDEN_V6_VALUES);
    assert.equal(parsed.strings[42], "WebAssembly");
    assert.equal(parsed.strings[49], "dg");
    assert.equal(parsed.runExport, "dg");
    // wasm 魔数 \0asm，共 1055 字节
    assert.deepEqual(
      Array.from(parsed.wasmBytes.slice(0, 4)),
      [0x00, 0x61, 0x73, 0x6d],
    );
    assert.equal(parsed.wasmBytes.length, 1055);
  });

  test("v6 种子哈希与脚本一致", () => {
    assert.equal(v6Seed(integrityV6Js, GOLDEN_V6_VALUES), GOLDEN_V6_SEED);
  });

  test("v6 两个导入函数与脚本原公式一致", () => {
    const values = GOLDEN_V6_VALUES;
    const indexOf = (index: number): number =>
      values[
        ((index % values.length) + values.length) % values.length
      ] as number;
    const referenceHulj = (rJ: number, hoO: number, v0w: number): number => {
      const xG = indexOf(rJ * 1 + 1) | 0;
      let p = hoO | 0;
      p = (Math.imul(p, 1743418385) ^ xG) | 0;
      p = (Math.imul(p ^ v0w, 1905098921) ^ 877475016) | 0;
      p = (p >>> 3) | (p << 29);
      p = (p << 8) | (p >>> 24);
      p = (p >>> 6) | (p << 26);
      return p | 0;
    };
    const referenceXugo = (q6: number, RP6B: number): number => {
      const ZV = indexOf(RP6B * 5 + 1) | 0;
      let j = q6 | 0;
      j = (Math.imul(j, 2090586565) ^ ZV) | 0;
      j = (j + Math.imul(RP6B, 2063904731)) | 0;
      j = (Math.imul(j, 210932693) ^ ZV) | 0;
      j = j ^ (j >>> 20);
      return j | 0;
    };

    const { hulj, xugo } = v6Imports(integrityV6Js, values);
    for (const [a, b, c] of [
      [0, GOLDEN_V6_SEED, 0],
      [0, GOLDEN_V6_SEED, 36412664],
      [2, -2037529570, -835758811],
      [123456789, 987654321, -1],
    ] as const) {
      assert.equal(
        hulj(a, b, c),
        referenceHulj(a, b, c),
        `hulj(${a},${b},${c})`,
      );
    }
    for (const [a, b] of [
      [0, 1],
      [1795526639, 1],
      [-1, 2],
    ] as const) {
      assert.equal(xugo(a, b), referenceXugo(a, b), `xugo(${a},${b})`);
    }
  });

  test("派生 v6 黄金 ckey/vkey（覆盖 start 段与 i64 指令）", () => {
    const keys = deriveCkeyVkey(integrityV6Js);
    assert.equal(keys.variant, "v6+");
    assert.deepEqual(keys.values, GOLDEN_V6_VALUES);
    assert.equal(keys.fingerprint, null);
    assert.equal(keys.ckey, GOLDEN_V6_CKEY);
    assert.equal(keys.vkey, GOLDEN_V6_VKEY);
  });
});

describe("v7 随机标识符与结构变化", () => {
  test("v7 同样走结构化解析，不走 v5 分支", () => {
    assert.equal(isV6Script(integrityV7Js), true);
    assert.equal(isFingerprintArrayScript(integrityV7Js), false);
  });

  test("解析 v7 字符串表、wasm 与 k25", () => {
    const parsed = parseV6Script(integrityV7Js);
    assert.deepEqual(parsed.values, GOLDEN_V7_VALUES);
    assert.equal(parsed.runExport, "db");
    assert.equal(parsed.strings[46], "q3");
    assert.equal(parsed.wasmBytes.length, 1048);
    assert.deepEqual(
      Array.from(parsed.wasmBytes.slice(0, 4)),
      [0x00, 0x61, 0x73, 0x6d],
    );
  });

  test("v7 种子哈希与原生审计一致", () => {
    assert.equal(v6Seed(integrityV7Js, GOLDEN_V7_VALUES), GOLDEN_V7_SEED);
  });

  test("派生 v7 黄金 ckey/vkey", () => {
    const keys = deriveCkeyVkey(integrityV7Js);
    assert.equal(keys.variant, "v6+");
    assert.deepEqual(keys.values, GOLDEN_V7_VALUES);
    assert.equal(keys.fingerprint, null);
    assert.equal(keys.ckey, GOLDEN_V7_CKEY);
    assert.equal(keys.vkey, GOLDEN_V7_VKEY);
  });
});

describe("v8 负数种子初值与旋转/取模公式", () => {
  test("v8 走同一结构化解析，不走 v5 分支", () => {
    assert.equal(isV6Script(integrityV8Js), true);
    assert.equal(isFingerprintArrayScript(integrityV8Js), false);
  });

  test("解析 v8 的 k25、wasm 与导出名", () => {
    const parsed = parseV6Script(integrityV8Js);
    assert.deepEqual(parsed.values, GOLDEN_V8_VALUES);
    assert.equal(parsed.runExport, "yxio");
    assert.equal(parsed.wasmBytes.length, 1050);
    assert.equal(parsed.strings[15], "div");
  });

  test("v8 种子哈希（负数初值）与黄金值一致", () => {
    assert.equal(v6Seed(integrityV8Js, GOLDEN_V8_VALUES), GOLDEN_V8_SEED);
  });

  test("派生 v8 黄金 ckey/vkey", () => {
    const keys = deriveCkeyVkey(integrityV8Js);
    assert.equal(keys.variant, "v6+");
    assert.deepEqual(keys.values, GOLDEN_V8_VALUES);
    assert.equal(keys.fingerprint, null);
    assert.equal(keys.ckey, GOLDEN_V8_CKEY);
    assert.equal(keys.vkey, GOLDEN_V8_VKEY);
  });

  test("整体重命名标识符后仍能解析出同样的指纹与 ckey", () => {
    const renames: Array<[string, string]> = [
      ["Q55", "Rk7"],
      ["zL", "bx"],
      ["Tds", "cc"],
      ["FS", "Yy"],
      ["gk$J", "rEd"],
    ];
    let renamed = integrityV8Js;
    for (const [from, to] of renames) {
      renamed = renamed.replace(
        new RegExp(`\\b${from.replace("$", "\\$")}\\b`, "g"),
        to,
      );
    }
    const parsed = parseV6Script(renamed);
    assert.deepEqual(parsed.values, GOLDEN_V8_VALUES);
    assert.equal(deriveCkeyVkey(renamed).ckey, GOLDEN_V8_CKEY);
  });
});

describe("线上实际响应中的多种随机变体", () => {
  const variants = [
    {
      name: "v9（grid + CSS 变量）",
      file: "integrity-v9.js",
      values: [839383736, 6761, 187, 17702, 151],
      seed: 1481751705,
      ckey: "94ea63b3502d215450b6465aa2fe30d7344425cc",
      vkey: '{"ref":"https://www.novipnoad.uk/movie/155291.html","ip":"180.165.28.183","time":"1797315253"}',
    },
    {
      name: "v10（grid + #id/>/:nth-child）",
      file: "integrity-v10.js",
      values: [143, 58034, 112667, 154, 1066998685],
      seed: 591996611,
      ckey: "91be974b4b040a8477b31b4da8d6946cd8acf31d",
      vkey: '{"ref":"https://www.novipnoad.uk/movie/155291.html","ip":"180.165.28.183","time":"1797315322"}',
    },
    {
      name: "v11（块级布局与属性选择器）",
      file: "integrity-v11.js",
      values: [20290, 208, 191, 2590, 1162812674],
      seed: 1454401644,
      ckey: "cab1e0ee88c59457ccc6f404cca00d9051e357fe",
      vkey: '{"ref":"https://www.novipnoad.uk/movie/155291.html","ip":"180.165.28.183","time":"1797315802"}',
    },
    {
      name: "v12（短 IP，vkey 92 字节）",
      file: "integrity-v12.js",
      values: [554649242, 156, 129955, 26511, 146],
      seed: 709307364,
      ckey: "681f061a84627386e5a0d19971701bb71ad8cf40",
      vkey: '{"ref":"https://www.novipnoad.uk/movie/155291.html","ip":"223.166.17.2","time":"1797316089"}',
    },
    {
      name: "v13（flex 布局的现场样本）",
      file: "integrity-v13.js",
      values: [91306816, 408, 29423, 72, 181],
      seed: -1814606070,
      ckey: "45c71b620ef180ddd8fe59f459e72dd48ef88531",
      vkey: '{"ref":"https://www.novipnoad.uk/movie/155291.html","ip":"180.165.28.183","time":"1797314918"}',
    },
    {
      name: "v14（flex，解码器步长变量带 $）",
      file: "integrity-v14.js",
      values: [147, 42, 532546516, 3159, 101057],
      seed: -1232351813,
      ckey: "59d95da4fde763c9406ef8e1400678fb1f53bfef",
      vkey: '{"ref":"https://www.novipnoad.uk/movie/155049.html","ip":"180.165.28.183","time":"1797323745"}',
    },
  ];

  for (const sample of variants) {
    test(`${sample.name} 可被同一解析器还原`, () => {
      const js = readFileSync(fixture(sample.file), "utf8");
      const parsed = parseV6Script(js);
      assert.deepEqual(parsed.values, sample.values);
      assert.equal(v6Seed(js, parsed.values), sample.seed);
      const keys = deriveCkeyVkey(js);
      assert.equal(keys.ckey, sample.ckey);
      assert.equal(keys.vkey, sample.vkey);
    });
  }

  test("vkey 长度随 JSON 内容变化（v12 为 92 字节）", () => {
    const parsed = parseV6Script(
      readFileSync(fixture("integrity-v12.js"), "utf8"),
    );
    assert.equal(parsed.ckeyLength, 40);
    assert.equal(parsed.vkeyLength, 92);
    assert.equal(parsed.vkeyOffset, 40);
  });
});

describe("DJB2 哈希", () => {
  /** 独立参考实现：用 BigInt 精确算 `(h * 33 + c) mod 2^32`。 */
  function referenceDjb2(text: string): number {
    let hash = 5381n;
    for (let i = 0; i < text.length; i++) {
      hash = (hash * 33n + BigInt(text.charCodeAt(i))) & 0xffffffffn;
    }
    return Number(BigInt.asIntN(32, hash));
  }

  test("魔数与基础值", () => {
    assert.equal(CANVAS_MAGIC, 83927);
    assert.equal(DOM_MAGIC, 61934);
    assert.equal(djb2Hash(""), 5381);
    assert.equal(djb2Hash("a"), 177670);
  });

  test("与 BigInt 参考实现逐值一致", () => {
    const samples = [
      "",
      "a",
      "abc",
      "161|83927|61934|174|71923",
      "π中文",
      "😀|x",
      "  \t\n",
    ];
    for (const sample of samples) {
      assert.equal(
        djb2Hash(sample),
        referenceDjb2(sample),
        `DJB2 不一致: ${JSON.stringify(sample)}`,
      );
    }
  });

  test("envHash 拼接顺序为 gridWidth|canvas|dom|cssWidth|extra", () => {
    assert.equal(
      envHash(GOLDEN_FINGERPRINT),
      referenceDjb2("161|83927|61934|174|71923"),
    );
    // 黄金 ckey 反推出的 32 位 hash
    assert.equal(envHash(GOLDEN_FINGERPRINT), 220304835);
    assert.equal(
      envHash({
        gridWidth: 161,
        canvasOk: false,
        domOk: false,
        cssWidth: 174,
        extraMagics: [],
      }),
      referenceDjb2("161|0|0|174"),
    );
  });
});

describe("ckey / vkey 派生", () => {
  test("integrity-v4.js 派生黄金 ckey/vkey", () => {
    const keys = deriveCkeyVkey(integrityJs);
    assert.deepEqual(keys.fingerprint, GOLDEN_FINGERPRINT);
    assert.equal(keys.ckey, GOLDEN_CKEY);
    assert.equal(keys.vkey, GOLDEN_VKEY);
    // vkey 必须是题目给定的 base64 解码结果
    assert.equal(btoa(keys.vkey), GOLDEN_VKEY_BASE64);
  });

  test("多余追加段会按「保留全部 → 逐个减少」回退", () => {
    const js = `${integrityJs}\nvar zz = document.cookie ? 12345 : 0;\n`;
    const keys = deriveCkeyVkey(js);
    assert.deepEqual(keys.fingerprint?.extraMagics, [71923, 12345]);
    assert.equal(keys.ckey, GOLDEN_CKEY);
    assert.equal(keys.vkey, GOLDEN_VKEY);
  });

  test("指纹对不上时不伪造成功，返回第一次结果", () => {
    const js = integrityJs.replace(
      "grid-template-columns:51px 1fr 67px",
      "grid-template-columns:52px 1fr 67px",
    );
    const keys = deriveCkeyVkey(js);
    assert.equal(keys.fingerprint?.gridWidth, 160);
    assert.equal(keys.ckey.length, 40);
    assert.notEqual(keys.ckey, GOLDEN_CKEY);
  });

  test("缺少 atob / 指纹时抛出中文错误", () => {
    assert.throws(() => deriveCkeyVkey("var x = 1;"), /atob/);
    const broken = integrityJs.replace("p.style.cssText=", "p.styleXcssText=");
    assert.throws(() => deriveCkeyVkey(broken), /浏览器指纹/);
  });
});

describe("Wasm 模块解析", () => {
  test("魔数与版本校验", () => {
    assert.throws(
      () =>
        new WasmModule(new Uint8Array([0x00, 0x61, 0x73, 0x00, 1, 0, 0, 0])),
      /魔数/,
    );
    assert.throws(
      () =>
        new WasmModule(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 2, 0, 0, 0])),
      /版本/,
    );
  });

  test("没有 run 导出时回退到第一个定义函数并调用宿主回调", () => {
    const module = new WasmModule(
      moduleBytes(
        // Type: env.auth(i32,i32,i32,i32)->() 与 (i32)->()
        section(1, [2, 0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 0, 0x60, 1, 0x7f, 0]),
        // Import: env.auth
        section(2, [1, ...nameBytes("env"), ...nameBytes("auth"), 0, 0]),
        // Function: 1 个定义函数，签名 #1
        section(3, [1, 1]),
        // Export: 空（故意不导出 run）
        section(7, [0]),
        // Code: i32.const 256/4/300/2; call 0; end
        section(
          10,
          [
            1, 14, 0, 0x41, 0x80, 0x02, 0x41, 0x04, 0x41, 0xac, 0x02, 0x41,
            0x02, 0x10, 0x00, 0x0b,
          ],
        ),
        // Data: 在偏移 256 写入 "ABCD"
        section(11, [1, 0, 0x41, 0x80, 0x02, 0x0b, 4, 0x41, 0x42, 0x43, 0x44]),
      ),
    );
    assert.equal(module.numImportedFuncs, 1);
    assert.equal(module.runFuncIdx, -1);
    assert.equal(module.exportFunc("run"), null);

    const calls: number[][] = [];
    run(module, 123, (ckeyPtr, ckeyLen, valuePtr, valueLen) => {
      calls.push([ckeyPtr, ckeyLen, valuePtr, valueLen]);
    });

    assert.deepEqual(calls, [[256, 4, 300, 2]]);
    assert.equal(String.fromCharCode(...module.memory.slice(256, 260)), "ABCD");
  });

  test("死循环会被指令步数上限截断", () => {
    const module = new WasmModule(
      moduleBytes(
        section(1, [1, 0x60, 0, 0]),
        section(3, [1, 0]),
        section(7, [1, ...nameBytes("run"), 0, 0]),
        // 函数体：loop (void) br 0 end end —— 永不退出
        section(10, [1, 7, 0, 0x03, 0x40, 0x0c, 0x00, 0x0b, 0x0b]),
      ),
    );
    // 用很小的预算验证截断逻辑（默认预算 50M 步，真实脚本只需数万步）
    const interpreter = new MiniInterpreter(module, () => {}, 1000);
    assert.throws(
      () => interpreter.invoke(0, []),
      /wasm trap: 执行步数超过上限 1000/,
    );
  });

  test("不支持的指令会立即报错", () => {
    const module = new WasmModule(
      moduleBytes(
        section(1, [1, 0x60, 0, 0]),
        section(3, [1, 0]),
        section(7, [1, ...nameBytes("run"), 0, 0]),
        // 函数体：f32.const（当前引擎不支持）
        section(10, [1, 7, 0, 0x43, 0, 0, 0, 0, 0x0b]),
      ),
    );
    assert.equal(module.exportFunc("run"), 0);
    const interpreter = new MiniInterpreter(module, () => {});
    assert.throws(() => interpreter.invoke(0, []), /不支持的 Wasm 指令 0x43/);
  });
});

describe("i32 解释器（V8 差分语料）", () => {
  const module = new WasmModule(
    new Uint8Array(readFileSync(fixture("i32-corpus.wasm"))),
  );
  const interpreter = new MiniInterpreter(module, () => {
    throw new Error("语料不应调用导入函数");
  });

  function exportIndex(name: string): number {
    const index = module.exportFunc(name);
    if (index === null) throw new Error(`语料缺少导出 ${name}`);
    return index;
  }

  test("每个非空、非 # 行都与 V8 期望一致", () => {
    const rows = readFileSync(fixture("i32-corpus.tsv"), "utf8")
      .split("\n")
      .map((line: string) => line.replace(/\r$/, ""))
      .filter(
        (line: string) => line.trim().length > 0 && !line.startsWith("#"),
      );

    let checked = 0;
    let traps = 0;
    for (const row of rows) {
      const [name, rawArgs, expected] = row.split("\t");
      const args = rawArgs === "" ? [] : rawArgs.split(",").map(Number);
      const funcIdx = exportIndex(name);

      let actual: string;
      try {
        const results = interpreter.invoke(funcIdx, args);
        actual = results.length > 0 ? String(results[0]) : "void";
      } catch (error) {
        if (!(error instanceof WasmTrapError)) throw error;
        traps++;
        actual = "trap";
      }

      assert.equal(actual, expected, `${name}(${args.join(",")})`);
      checked++;
    }

    console.log(`i32 语料：checked=${checked} traps=${traps}`);
    assert.ok(checked > 900, `用例数异常: ${checked}`);
    assert.ok(traps > 0, `trap 用例数异常: ${traps}`);
    assert.equal(checked, rows.length);
  });

  test("trap 消息与 Kotlin 版一致", () => {
    assert.throws(
      () => interpreter.invoke(exportIndex("trap_unreachable"), []),
      /wasm trap: unreachable/,
    );
    assert.throws(
      () => interpreter.invoke(exportIndex("bin_div_s"), [1, 0]),
      /wasm trap: integer divide by zero/,
    );
    assert.throws(
      () => interpreter.invoke(exportIndex("bin_div_s"), [-2147483648, -1]),
      /wasm trap: integer overflow/,
    );
    assert.throws(
      () => interpreter.invoke(exportIndex("mem_load8"), [65536]),
      /wasm trap: out of bounds memory access/,
    );
    assert.throws(
      () => interpreter.invoke(exportIndex("mem_store8_readback"), [-1, 1]),
      /wasm trap: out of bounds memory access/,
    );
  });
});

/** 无符号 LEB128 编码，用来拼测试用 Wasm 模块。 */
function uleb(value: number): number[] {
  const out: number[] = [];
  let rest = value;
  do {
    let byte = rest & 0x7f;
    rest >>>= 7;
    if (rest !== 0) byte |= 0x80;
    out.push(byte);
  } while (rest !== 0);
  return out;
}

/** 一个 Wasm 段：id + 长度 + 负载。 */
function section(id: number, payload: number[]): number[] {
  return [id, ...uleb(payload.length), ...payload];
}

/** 拼出带魔数和版本的完整模块字节。 */
function moduleBytes(...sections: number[][]): Uint8Array {
  return new Uint8Array([
    0x00,
    0x61,
    0x73,
    0x6d,
    0x01,
    0x00,
    0x00,
    0x00,
    ...sections.flat(),
  ]);
}

/** Wasm 名字编码：长度 + ASCII 字节。 */
function nameBytes(name: string): number[] {
  return [...uleb(name.length), ...Array.from(name, (c) => c.charCodeAt(0))];
}
