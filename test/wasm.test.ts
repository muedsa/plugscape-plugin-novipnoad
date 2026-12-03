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

/** 测试资源路径；用 URL 而不是 __dirname，宿主与 Node 都能解析。 */
function fixture(name: string): URL {
  return new URL(`./fixtures/${name}`, import.meta.url);
}

const integrityJs = readFileSync(fixture("integrity-v4.js"), "utf8");
const integrityV5Js = readFileSync(fixture("integrity-v5.js"), "utf8");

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
        // 函数体：memory.size（当前引擎不支持）
        section(10, [1, 4, 0, 0x3f, 0x00, 0x0b]),
      ),
    );
    assert.equal(module.exportFunc("run"), 0);
    const interpreter = new MiniInterpreter(module, () => {});
    assert.throws(
      () => interpreter.invoke(0, []),
      /不支持的 Wasm 指令 0x3f \(memory\.size\)/,
    );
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
