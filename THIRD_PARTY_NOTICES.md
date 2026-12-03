# 第三方组件声明

`dist/main.js` 由本仓库源码经 esbuild 打包而成，**不包含第三方代码**：

- `@plugscape/sdk` 由宿主插件运行时提供，不随插件分发；
- HTML 解析与 CSS 选择器查询使用宿主提供的 `dom` 能力（`dom.extract` / `http.fetchDom`），插件不再自带解析库。

## 开发与测试依赖

测试用 `node-html-parser`（MIT License，Copyright 2019 Tao Qiufeng）模拟宿主 DOM，仅存在于开发依赖中，不会进入 `dist/`，也不随插件分发。
