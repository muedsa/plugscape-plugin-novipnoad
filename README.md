# plugscape-plugin-novipnoad

NO视频的 [Plugscape](https://github.com/muedsa/plugscape) 媒体源插件。

## 功能

- **插件首页**：解析站点首页的「本月热门」、电影、剧集、动画等栏目，卡片带封面与防盗链请求头。
- **分类目录**：支持「电影 / 剧集 / 动画 / 综艺 / 音乐 / 短片 / 其他」与「时间 / 标题 / 浏览量 / 点赞 / 评论」排序，按站点分页栏翻页。
- **搜索**：`/?s=<关键词>`，参与 Plugscape 聚合搜索；站点搜索不分页。
- **详情**：标题、简介、分类与标签、封面与背景图、单集或多集分集列表、上一页/下一页与关联视频推荐。
- **弹幕**：按作品名与集数匹配弹弹play，动画用 `anime` 库、其余用 `tmdb`；作品名会去掉结尾的 `(2026)`、`(8集全)`、`07-08`、`完结` 等信息。
- **取流**：模拟浏览器完成播放器的「完整性检查」——解析内嵌 Wasm、用迷你解释器计算 `ckey/vkey`，再用 RC4 解密播放信息，得到 HLS/MP4 地址。
- **App 首页渠道**：把首页的各个栏目都做成可订阅渠道（当前 8 个）。

## 开发

需要 pnpm 12.25.1 与 Node.js 24+。

```sh
pnpm install
pnpm run typecheck
pnpm test
pnpm run lint:check   # biome 检查
pnpm run build        # 生成 dist/main.js
pnpm run package      # 生成 dist/plugscape-plugin-novipnoad-1.3.2.zip
```

`@plugscape/sdk` 与 `@plugscape/testing` 来自 GitHub Packages，首次安装需要具有 `read:packages` 权限的 `NODE_AUTH_TOKEN`。项目 `.npmrc` 只声明了 `@muedsa` 的 registry；pnpm 会忽略仓库级的 token 配置，请把 `//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}` 放进用户级 `.npmrc`，或通过环境变量提供令牌。

构建使用 esbuild 打包为单文件 ESM，只保留 `@plugscape/sdk` 为外部依赖；HTML 解析与选择器查询交给宿主提供的 `dom` 能力，产物不含第三方解析库。

### 测试

测试使用 [vitest](https://vitest.dev)，所有用例跑在 Node 环境，网络请求全部由 `@plugscape/testing` 的模拟宿主应答：

```sh
pnpm test                              # 全部用例（vitest run）
pnpm test:watch                        # 监听模式
pnpm exec vitest run test/wasm.test.ts # 只跑完整性检查的黄金用例
```

覆盖范围：

- **首页 / 搜索 / 目录 / 渠道 / 详情**：用 `@plugscape/testing` 的模拟宿主回放 2026-12-01 抓取的站点结构，断言选择器、图片请求头、分页游标与推荐行。
- **取流**：把线上完整性检查脚本（`test/fixtures/integrity-v4.js`）内嵌进模拟的 `/v1/` 页面，真实运行 Wasm 解释器与解密流程，断言 `ckey` 与 jsapi 请求参数。
- **黄金值**：v4 / v5 与 v6–v13 多份现场脚本的指纹、`ckey` 与 `vkey`；v6 起是随机标识符的 XOR 字符串表 + k25 动态指纹（画布、CSS、location、原型链），后续样本还覆盖了 flex / grid + CSS 变量、`#id` / 属性 / `:nth-child` 选择器与变化的 vkey 长度。
- **Wasm 解释器**：`test/fixtures/i32-corpus.wasm` 与 V8 差分语料（1000+ 用例，含 trap），逐条比对；另覆盖 v6 需要的 i64 子集与 `br_table`。
- **播放信息解密**：`decryptJson` 经宿主 `binary.transform` 的 Base64 → RC4 → UTF-8 → JSON 回环，以及密钥派生、非法 Base64 与错误 host 的失败路径。
- **日志**：地址脱敏（`loggableUrl`）、消息清洗（`scrubUrls`）与截断，另有「日志不含 `pkey`/`vid`/播放地址」的回归断言。

## 安装

1. 构建并打包：`pnpm run package`。
2. 在 Plugscape 打开「插件源 → 安装插件」，选择 `dist/plugscape-plugin-novipnoad-1.3.2.zip`。
3. 启用插件后可「进入」查看插件首页，或在应用首页「管理渠道」订阅首页的栏目。

同一插件 ID 安装更高版本即可更新，收藏和观看记录会保留。
