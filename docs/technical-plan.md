# AI Hot Monitor Technical Plan

> 状态：旧版抓取架构记录。
>
> 该方案存在无锁轮询、JSON 并发写入、搜索成本失控和文档超前于实现等问题。下一版架构以 `docs/product-direction.md` 为准。

最后更新：2026-06-02

## 架构

项目由前端、后端和本地存储组成：

- 前端：React + Vite，负责关键词管理、扫描控制、命中展示和诊断查看。
- 后端：Node.js + Express，负责 API、SSE、扫描调度、来源聚合、AI 评估和质量过滤。
- 存储：本地 JSON 文件，集中保存关键词、命中、来源配置、扫描诊断和运行状态。

核心目录：

- `src/`：前端应用。
- `server/src/`：后端服务。
- `server/src/sources/`：外部来源适配器。
- `server/src/ai/`：AI 客户端和评估逻辑。
- `data/`：运行期本地数据。
- `docs/`：需求、技术方案、调研和验收资料。

## API

后端提供以下主要接口：

- `GET /api/health`：健康检查。
- `GET /api/summary`：统计摘要。
- `GET /api/keywords`：关键词列表。
- `POST /api/keywords`：新增关键词，并生成监控画像。
- `PUT /api/keywords/:id`：更新关键词，例如修改 `enabled` 或 `kind`，必要时重新生成画像。
- `DELETE /api/keywords/:id`：删除关键词。
- `POST /api/scan/keywords`：手动扫描关键词。请求体可以传 `id`，用于只扫描单个关键词。
- `GET /api/hits`：命中列表。
- `PUT /api/hits/:id`：更新命中状态。
- `GET /api/events`：SSE 实时事件。
- `GET /api/events/history`：历史事件。
- `GET /api/sources`：来源配置。
- `PUT /api/sources/:id`：更新来源配置。
- `GET /api/settings`：读取设置。
- `PUT /api/settings`：更新设置。
- `GET /api/diagnostics/scans`：扫描诊断列表。

## 数据模型

### Keyword

关键词除基础字段外，还维护监控画像：

- `kind`：`topic`、`creator`、`brand`、`project`。
- `canonicalName`：规范名称。
- `aliases`：别名。
- `expandedQueries`：扩展检索词。
- `discoveredAccounts`：发现的账号、频道或主页线索。
- `classificationConfidence`：分类置信度。
- `classificationReason`：分类原因。
- `lastExpandedAt`：扩展词更新时间。
- `lastDiscoveredAt`：账号线索更新时间。

### Hit

命中结果记录：

- 基础内容：标题、URL、来源、摘要、发布时间。
- 判断信息：AI 理由、置信度、热度分、质量分。
- 关联信息：关键词 ID、目标类型、规范名、别名。
- 状态信息：未读、已读、收藏、归档等。

### ScanDiagnostic

扫描诊断记录：

- 本轮扫描的关键词和扩展词。
- 每个来源返回的候选数量。
- 候选被拒绝的原因。
- AI 评估数量和通过数量。
- 质量过滤数量和最终保存数量。
- 错误信息和耗时。

## 后端模块

### `server/src/intelligence.ts`

负责生成和维护监控画像：

- 判断监控对象类型。
- 生成 query extension。
- 维护别名和规范名。
- 为创作者类关键词记录账号发现线索。
- 在 AI 不可用时使用规则兜底。

### `server/src/scanner.ts`

负责扫描主流程：

1. 读取启用的关键词，或读取手动指定的关键词。
2. 确保关键词已有监控画像。
3. 用 `expandedQueries` 和 `discoveredAccounts` 生成查询集合。
4. 调用来源适配器获取候选。
5. 去重并合并相同 URL 或相同标题的候选。
6. 调用 AI 评估候选价值。
7. 调用质量过滤器判断是否保存。
8. 写入命中和诊断。

### `server/src/sources/index.ts`

负责聚合公开来源。来源分三类：

- 结构化 API：RSS、Hacker News、GitHub Search、arXiv、Bilibili。
- Firecrawl Scrape：Google News、Bing、Baidu、Sogou 微信文章、Sogou 微信账号、Sogou 网页。
- Firecrawl Search：普通网页、CSDN、掘金、InfoQ、垂直站点和官方站点。

中文查询会先检测 CJK 字符，再调整来源策略：

- Google News 使用中文地区参数，避免英文入口返回空。
- Bing 追加中文语言和地区参数。
- Baidu、Sogou 和 Sogou 微信使用更长等待时间。
- Firecrawl Search 对中文词直接使用中文 query，不追加英文模板词。

创作者类关键词会优先使用账号和频道方向：

- Sogou 微信文章搜索。
- Sogou 微信账号搜索。
- Bilibili 搜索。
- 已发现账号主页。

品牌和项目类关键词会使用中英文扩展词和垂直来源。

候选选择采用两阶段策略：

1. 每个有效来源至少保留 1 条高分候选，保证来源多样性。
2. 其余候选按全局分数竞争，不使用固定单源上限压掉强来源。

### `server/src/ai/deepSeek.ts`

负责调用 DeepSeek Chat Completions。输出必须是 JSON，便于后端稳定解析。

AI 评估按对象类型调整重点：

- `topic`：是否是该话题下有信息量的内容。
- `creator`：是否来自或直接讨论该创作者、账号或频道。
- `brand`：是否是品牌、公司、产品线或关键人物的有效动态。
- `project`：是否是项目 release、仓库、生态、教程或问题讨论。

Creator 类型必须特别防假阳性：如果内容只是推荐区、侧边栏、相关视频或搜索摘要里提到创作者名，不能当作创作者本人更新保存。

### `server/src/quality.ts`

负责最终保存前的质量门槛：

- 按对象类型使用不同时间窗口。
- 过滤下载页、百科页、搜索页、导航页和低信息量页面。
- 给 GitHub、HN、Bilibili、arXiv 等来源应用专门规则。
- 对品牌词保留精确命中保护，避免过度依赖扩展词。

## 来源策略

### 通用主题

通用主题使用新闻、技术站点、社区和 RSS：

- Google News。
- Bing。
- Baidu。
- Firecrawl Search。
- Hacker News。
- RSS 配置源。

### 创作者和账号

创作者关键词不能只按热点新闻检索。系统应直接寻找账号内容：

- Sogou 微信文章搜索用于公众号文章。
- Sogou 微信账号搜索用于发现公众号主页。
- Bilibili 搜索用于 UP 主视频和频道线索。
- 已发现账号线索会进入后续查询。

### 品牌和公司

品牌关键词使用中英文、关键人物、产品线和技术名：

- `英伟达` 可以扩展为 `NVIDIA`、`Nvidia`、`黄仁勋`、`CUDA`、`Blackwell`、`GeForce`。
- 扩展词用于扩大候选集，但最终仍由 AI 和质量门槛判断是否保存。

### 项目和开源工具

项目关键词使用官方站点、GitHub、release、changelog、教程和社区讨论：

- GitHub 只保存新仓库、release、明显增长的项目或高质量讨论。
- 普通旧仓库不能只因为 star 高而保存。

## 前端

前端页面包含：

- 顶部状态栏：服务状态、扫描状态、数据统计。
- 关键词列表：关键词名称、类型、扩展词、发现账号、启用状态。
- 手动扫描开关：每个关键词都有一个本次扫描开关。
- 扫描按钮：只扫描本次开关开启的关键词。
- 命中列表：展示来源、标题、理由、分数、发布时间。
- 诊断视图：查看扫描过程和过滤原因。
- 来源设置：启用或禁用不同来源。
- 系统设置：轮询间隔、AI 开关、最小分数等。

手动扫描开关只影响手动扫描。自动轮询仍使用关键词自己的 `enabled` 状态。

## 运行和验证

本地启动：

```bash
npm run dev
```

生产构建：

```bash
npm run build
```

常用检查：

```bash
git diff --check
npm run build
```

需要重点验证：

- 新增关键词能生成画像和扩展词。
- 修改关键词类型后会重新生成画像。
- 单个关键词扫描只扫描指定 ID。
- 多关键词手动扫描只扫描前端开关开启的关键词。
- 扫描诊断能解释来源命中和过滤原因。
- `程序员鱼皮` 这类创作者词不会只走普通新闻检索。
- `英伟达` 这类品牌词会使用中英文扩展词。
- `docs/troubleshooting.md` 中的验收关键词能辅助定位召回不足、候选选择和 Creator 假阳性问题。
