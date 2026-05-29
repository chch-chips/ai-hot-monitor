# AI 热点监控工具技术方案

日期：2026-05-27

## 架构

使用单个本地 Node 项目，同时包含 TypeScript 后端和 Vite React 前端。

- 运行时：Node.js 24 LTS
- 前端：Vite、React、TypeScript
- 后端：Express 5、TypeScript
- AI 服务：DeepSeek 官方 Chat Completions API
- 持久化：`data/` 目录下的本地 JSON 文件
- 持久日志：`logs/app-YYYY-MM-DD.log` 和 `logs/app-YYYY-MM-DD.jsonl`
- 通知：浏览器 Notification API + Server-Sent Events
- 开发模式：Vite 开发服务器将 `/api` 和 `/events` 代理到后端
- 可选数据源：Google News、Bing News、百度搜索、CSDN 搜索，统一通过 Firecrawl 抓取层获取页面内容

第一版采用本地优先设计。理想运行方式是：执行 `npm install`，配置本地 `.env`，然后通过 `npm run dev` 启动。

## 建议目录结构

```text
.
|-- docs/
|-- data/
|-- server/
|   |-- src/
|   |   |-- app.ts
|   |   |-- config.ts
|   |   |-- storage/
|   |   |-- sources/
|   |   |-- ai/
|   |   |-- scheduler/
|   |   `-- routes/
|   `-- tsconfig.json
|-- src/
|   |-- components/
|   |-- hooks/
|   |-- lib/
|   |-- styles/
|   |-- App.tsx
|   `-- main.tsx
|-- skills/
|   `-- hot-monitor/
|-- package.json
|-- vite.config.ts
|-- tsconfig.json
`-- .env.example
```

## 后端设计

Express 提供 JSON API 和 SSE 事件流。

- `GET /api/health`
- `GET /api/keywords`
- `POST /api/keywords`
- `DELETE /api/keywords/:id`
- `GET /api/scopes`
- `POST /api/scopes`
- `DELETE /api/scopes/:id`
- `POST /api/scan/keywords`
- `POST /api/scan/scopes`
- `GET /api/hits`
- `GET /api/hotspots`
- `GET /api/settings/polling`
- `PUT /api/settings/polling`
- `GET /api/events`

后端核心模块：

- 配置模块读取 `.env` 并应用默认值。
- 存储模块读写 JSON 文件，满足个人本地应用的可靠性需求。
- 来源适配器将不同公开来源的结果统一转换为 `CandidateItem`。
- Firecrawl 抓取层负责新增搜索源的页面抓取，不直接使用 Google/Bing/百度/CSDN 官方付费 API。
- DeepSeek AI 模块使用 JSON Output 评估候选内容。
- 日志模块同时写控制台和 `logs/` 目录，按天追加记录，不因服务重启覆盖历史日志。
- 调度器默认每 5 分钟运行关键词扫描，每 30 分钟运行热点范围扫描。
- 轮询设置保存在 `data/polling.json`，支持运行中关闭轮询或调整关键词、热点范围的分钟级周期，更新后立即重启后端定时器。
- SSE 事件模块将命中结果和热点事件推送到已连接的浏览器。

## 持久日志

系统会在 `logs/` 目录下按天写入两类日志：

- `app-YYYY-MM-DD.log`：面向人工查看的详细文本日志，适合直接打开排查。
- `app-YYYY-MM-DD.jsonl`：一行一个 JSON 事件，适合后续用脚本检索和统计。

日志采用追加写入，不会因为 Node 服务重启而覆盖。抓取链路会记录以下信息：

- 每次扫描的 `scanId`、扫描类型、目标关键词或热点范围。
- 各个来源返回的候选内容，包括搜索 URL、标题、URL、来源类型、作者、发布时间、摘要片段和热度指标。
- 同 URL 候选的合并过程，包括保留的最佳代表、合并后的热度指标和完整来源证据。
- 超出候选上限等采集阶段丢弃原因。
- DeepSeek AI 评估结果，包括相关性、真实性、置信度、热度、风险标签、摘要和证据。
- 质量过滤原因，例如低 star、HN 讨论不足、低置信度、低热度、风险标签拦截等。
- 最终保存结果、重复命中更新结果、热点聚合保存结果。
- 通知决策，包括是否通知，以及未通知的具体原因。

## Firecrawl 驱动搜索源

新增的搜索源不使用各平台官方付费 API Key，而是通过 `FIRECRAWL_API_KEY` 调用 Firecrawl `v2/scrape` 抓取搜索结果页面，再解析为统一候选：

- `Google News via Firecrawl`
- `Google News CN via Firecrawl`
- `Bing News via Firecrawl`
- `Baidu Search via Firecrawl`
- `CSDN Search via Firecrawl`

这些来源均为 best-effort：单个来源抓取失败、页面结构变化或被反爬时，只记录 warning，不阻塞其他来源。候选会先按来源权威、新鲜度、标题相关性、内容完整度和热度指标排序，再进入 AI 评估。

## AI 评估

AI 层只在后端调用 DeepSeek Chat Completions。前端永远不接触 API Key。

输入：

- 关键词或热点范围
- 候选内容标题、URL、来源、作者、发布时间、摘要
- 来源类别和可信度提示

期望结构化输出：

- `isRelevant`：是否相关
- `isLikelyAuthentic`：是否大概率真实
- `confidence`：置信度，范围 0 到 1
- `hotnessScore`：热度评分，范围 0 到 100
- `riskFlags`：风险标签数组
- `summary`：中文短摘要
- `evidence`：证据数组
- `recommendedNotification`：是否建议通知

只有当 `recommendedNotification` 为真、`isRelevant` 为真、`isLikelyAuthentic` 为真，并且置信度超过阈值时，应用才触发通知。

## 质量过滤

第一版采用严格过滤策略，后端只保存和返回值得用户关注的高质量信号。

- 误导、假消息、谣言、未证实、冒充、标题党、低可信、诈骗、垃圾信息、无关内容直接过滤，不进入 Web 列表。
- Web 列表平衡模式默认要求 `confidence >= 0.68` 且 `hotnessScore >= 55`。
- 浏览器通知默认要求 `confidence >= 0.82` 且 `hotnessScore >= 80`。
- GitHub 仓库默认至少 `stars >= 100` 才进入列表，至少 `stars >= 500` 才允许通知；官方组织仓库可绕过 star 展示门槛。
- Hacker News 等社区来源默认至少需要 `points >= 30` 或 `comments >= 10`，否则视为讨论热度不足。
- 默认只展示最近 7 天内容；官方来源可放宽到 30 天。
- AI 评估失败的候选只写入日志和 warning，不保存到前端列表。
- 同 URL 候选不会直接丢弃，而是合并为一个候选组；系统保留热度更高、来源更权威或信息更完整的代表候选，并把其他标题、作者、来源和热度指标作为来源证据一起交给 AI 评估。
- 默认每个关键词最多保留 `48` 条候选进入候选池，最多 `24` 条进入 AI 评估。

## 前端设计

Web UI 应该是一个真正可用的监控工作台，而不是营销落地页。

布局：

- 左侧：关键词和热点范围配置。
- 中间：雷达式热点信息流和排序后的热点列表。
- 右侧：选中条目的证据、AI 判断、来源链接和风险标签。
- 移动端：内容改为纵向堆叠，并保留顶部状态操作区。

视觉方向：

- 采用有辨识度的“信号监控室”风格。
- 避免通用 SaaS 卡片堆叠式营销布局。
- 使用紧凑、易扫描的信息面板和清晰的状态文字。
- 顶部状态区提供轮询设置按钮，展开后可关闭定时轮询并分别调整关键词和热点范围的轮询间隔。
- 支持键盘焦点、可见标签，并尽量保证触控目标不小于 44px。

## 交付阶段

1. 文档和 API 调研。
2. Web MVP：后端、DeepSeek 接入、UI、浏览器通知。
3. Web 验证：mock 模式和真实 DeepSeek 模式。
4. 用户验收 Web 版本。
5. 在 `skills/hot-monitor/` 下创建 Agent Skill。

Agent Skill 必须等 Web 版本功能验收后再开始开发。

## 2026-05-29 搜索源增强方案

本轮优化保留严格过滤策略，但增强候选获取能力，避免只有 GitHub 和少量官方 RSS 生效。

- Firecrawl 不再只抓取搜索结果页的 `markdown`。Google News、Bing News、百度搜索、CSDN 搜索会通过 Firecrawl `v2/scrape` 同时请求 `markdown`、`html`、`links` 三种格式，并分别解析候选链接。
- 新增 `Firecrawl Web Search`，通过 Firecrawl `v2/search` 从查询词直接发现近期网页候选，作为搜索结果页抓取为空时的补充。
- 对部分垂直关键词增加官方/高权威搜索源：Claude/Anthropic 使用 Anthropic 官方新闻和 Claude 文档；MindSpeed/昇腾/MindSpore 使用 MindSpeed Gitee、昇腾官网、MindSpore 官网；智谱/Zhipu/GLM/BigModel 使用智谱官网和 BigModel 官网。
- 暂不实现“创作者动态源”。`程序员鱼皮` 这类人物/创作者监控后续如果要做，应单独设计监控模式，不混入重大 AI 新闻过滤规则。

## 2026-05-29 扫描诊断

新增 `data/diagnostics.json`，每次关键词或范围扫描都会记录一条诊断数据：

- 每个来源是否成功、搜索 URL 或查询语句、返回候选数量。
- Firecrawl 抓取页的 `markdownLength`、`htmlLength`、`linksCount`，用于判断是来源无结果还是解析失败。
- AI 实际评估数量、最终保存数量。
- 被过滤原因聚合，例如低星 GitHub、低相关、低热度、风险标签等。
- 最近诊断通过 `GET /api/diagnostics/scans` 返回，并在 Web 页面底部“扫描诊断”区域展示。
