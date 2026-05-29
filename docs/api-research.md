# API 调研记录

日期：2026-05-27

本文档记录实现前使用的 API 和框架调研。项目在编写集成代码时，必须优先参考 MCP 或官方文档，而不是依赖记忆。

## MCP 调研

已使用 Context7 MCP 解析并查询 DeepSeek、Vite 和 Express 的当前文档。

解析到的文档目标：

- DeepSeek API：`/websites/api-docs_deepseek_zh-cn`
- Vite：`/websites/vite_dev`
- Express 5：`/websites/expressjs_en_5`

MCP 返回了以下有用结果：

- DeepSeek API 使用 OpenAI-compatible Chat Completions。
- DeepSeek base URL 为 `https://api.deepseek.com`。
- DeepSeek API Key 使用 `DEEPSEEK_API_KEY`。
- DeepSeek V4 Flash 模型 ID 为 `deepseek-v4-flash`。
- DeepSeek JSON Output 使用 `response_format: { "type": "json_object" }`。
- Vite 默认 npm scripts。
- Vite 开发代理配置。
- Vite 环境变量类型补充方式。
- Express 5 基础应用创建和 JSON 响应方式。

## DeepSeek 接入

官方文档：

- API 文档：https://api-docs.deepseek.com/zh-cn
- Chat Completion：https://api-docs.deepseek.com/zh-cn/api/create-chat-completion
- JSON Output：https://api-docs.deepseek.com/zh-cn/guides/json_mode
- 模型和价格：https://api-docs.deepseek.com/zh-cn/quick_start/pricing

接口地址：

```text
POST https://api.deepseek.com/chat/completions
```

必需请求头：

```http
Authorization: Bearer <DEEPSEEK_API_KEY>
Content-Type: application/json
```

MVP 后端使用 Node 原生 `https.request` 直接调用 DeepSeek，减少 SDK 抽象层，并确保 API Key 只存在服务端。

## DeepSeek JSON 输出

DeepSeek JSON Output 当前使用：

```json
{
  "response_format": {
    "type": "json_object"
  }
}
```

DeepSeek 文档要求 prompt 中明确说明需要输出 JSON。项目会在 system prompt 中要求“只输出合法 JSON 对象，不要输出 Markdown”，并在 user prompt 中给出期望字段说明。

期望 AI 输出结构：

```json
{
  "isRelevant": true,
  "isLikelyAuthentic": true,
  "confidence": 0.86,
  "hotnessScore": 78,
  "riskFlags": [],
  "summary": "中文短摘要",
  "evidence": ["证据 1", "证据 2"],
  "recommendedNotification": true
}
```

实现注意事项：

- API Key 只能保存在服务端。
- 模型从 `DEEPSEEK_MODEL` 读取。
- 默认模型：`deepseek-v4-flash`。
- 如果 DeepSeek 返回非 JSON 或字段缺失，后端使用 Zod 校验失败并记录为 AI 评估错误。
- 非 2xx 响应应转换为结构化后端错误。
- 单条候选 AI 评估失败时，不中断整次扫描；系统会降级保留候选，并标记“AI 评估失败”。

## Firecrawl 抓取 API

日期：2026-05-28

通过 Context7 查询 Firecrawl 官方文档，确认当前 Search 和 Scrape 接入方式：

- Endpoint：`POST https://api.firecrawl.dev/v2/search`
- Endpoint：`POST https://api.firecrawl.dev/v2/scrape`
- 鉴权：`Authorization: Bearer <FIRECRAWL_API_KEY>`
- Search 请求体核心字段：
  - `query`：搜索关键词。
  - `limit`：返回数量。
  - `sources`：可指定 `{ type: "web" }`、`{ type: "news" }` 等来源。
- 响应结构包含 `success` 和 `data.web` / `data.news`，每条结果通常包含 `title`、`url`、`description` 等字段。
- Scrape 请求体核心字段：
  - `url`：需要抓取的页面 URL。
  - `formats`：输出格式，例如 `["markdown"]` 或 `["markdown", "html"]`。
- Scrape 响应结构包含 `success` 和 `data.markdown`、`data.html`、`data.metadata`。

项目实现：

- 新增 `FIRECRAWL_API_KEY` 和 `FIRECRAWL_SEARCH_LIMIT`。
- 未配置 API Key 时跳过 Firecrawl 驱动的扩展来源，不影响其他来源扫描。
- Google News、Bing News、百度搜索、CSDN 搜索均通过 Firecrawl `v2/scrape` 抓取页面，再解析为 `CandidateItem`。
- 不使用 Google/Bing/百度/CSDN 官方付费 API Key。

## Vite 接入

官方文档：

- Guide：https://vite.dev/guide/
- Backend integration：https://vite.dev/guide/backend-integration
- Env and mode：https://vite.dev/guide/env-and-mode

MCP 确认的默认脚本：

```json
{
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "preview": "vite preview"
  }
}
```

项目使用自定义脚本同时运行前端和后端：

```json
{
  "dev": "concurrently \"npm:dev:server\" \"npm:dev:web\"",
  "dev:web": "vite",
  "dev:server": "tsx watch server/src/app.ts",
  "build": "tsc --noEmit && vite build"
}
```

开发代理：

```ts
server: {
  proxy: {
    "/api": "http://localhost:8787"
  }
}
```

只有需要暴露给浏览器的变量才使用 `VITE_` 前缀。`DEEPSEEK_API_KEY` 绝不能暴露给 Vite 客户端代码。

## Express 5 接入

官方文档：

- Express 5 API：https://expressjs.com/en/5x/api.html
- Routing：https://expressjs.com/en/guide/routing.html
- Error handling：https://expressjs.com/en/guide/error-handling.html

MCP 已确认：

- 使用 `express()` 创建应用。
- 使用 `app.get` 等路由方法定义接口。
- 使用 `res.json()` 返回 JSON 响应。

SSE 接口需要设置：

```http
Content-Type: text/event-stream
Cache-Control: no-cache
Connection: keep-alive
```

服务端应在连接建立后发送初始事件，并在请求关闭时移除客户端。

## 外部数据来源

第一版优先使用公开、低接入成本的数据源：

- OpenAI 博客 RSS 或官方新闻页面。
- Anthropic 新闻页面或可用 RSS。
- Google AI Blog。
- Hacker News Algolia API。
- GitHub 针对 AI 编程主题的搜索或 release feed。
- arXiv API。
- Hugging Face 博客和模型动态页面，视接入可行性而定。
- Google News、Bing News、百度搜索、CSDN 搜索，统一通过 Firecrawl 抓取层补充近期新闻和中文技术内容。

来源适配器应支持降级处理。单个来源失败时，只产生告警事件，不应导致整个扫描失败。

## 2026-05-29 Firecrawl Search / Scrape 复核

本次通过 Context7 查询 Firecrawl 官方文档，确认当前推荐边界：

- 当输入是查询词、需要发现网页时，优先使用 Search endpoint。
- 当已经有明确 URL、需要抓正文或页面链接时，使用 Scrape endpoint。
- Search 支持 `query`、`limit`、`sources`、`tbs`、`scrapeOptions` 等参数，搜索语法支持 `site:` 等操作符。
- Scrape 支持请求多种输出格式，本项目使用 `["markdown", "html", "links"]` 提高搜索结果页解析成功率。

对应实现调整：

- Google News、Bing News、百度、CSDN 仍作为明确搜索入口，但 Firecrawl 抓取时不再只依赖 markdown。
- 新增 `Firecrawl Web Search`，通过 `POST https://api.firecrawl.dev/v2/search` 为关键词补充网页候选。
- 新增垂直官方查询：Anthropic/Claude、MindSpeed/昇腾/MindSpore、智谱/BigModel。
- 每个来源的 Firecrawl 请求结果会写入扫描诊断，包括搜索语句、抓取 URL、返回数量、markdown/html/links 长度和错误信息。
