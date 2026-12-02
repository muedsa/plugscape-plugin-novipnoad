import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // 测试全部通过 @plugscape/testing 的模拟宿主运行，不需要浏览器环境。
    environment: "node",
    include: ["test/**/*.test.ts"],
    // 取流用例要跑一次真实 Wasm，给足超时。
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
