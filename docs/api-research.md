# API Research Notes

> 状态：旧版来源调研。
>
> 下一版优先接入 AI HOT v1、官方 RSS 和 GitHub Release。Firecrawl 降级为按需兜底，不再对每个扩展词广播调用。

最后更新：2026-06-02

## 目的

本文记录项目依赖的外部 API、SDK 和公开来源规则。它不是更新日志，而是实现依据。

## DeepSeek Chat Completions

DeepSeek 提供兼容 OpenAI Chat Completions 的接口：

- Base URL：`https://api.deepseek.com`
- 主要模型：`deepseek-chat`
- 请求格式：`messages`、`model`、`temperature` 等字段。
- 鉴权：`Authorization: Bearer <DEEPSEEK_API_KEY>`。

项目使用 DeepSeek 做两件事：

- 生成监控画像：分类 `topic`、`creator`、`brand`、`project`，并输出扩展词。
- 评估候选内容：输出是否值得保存、置信度、理由和分类。

实现要求：

- Prompt 明确要求返回 JSON。
- 后端必须容忍模型返回代码块、额外说明或字段缺失。
- AI 不可用时使用规则兜底，保证扫描链路不断。

## Firecrawl

Firecrawl 在项目中承担两种角色：

- `search`：开放式网页搜索，用于扩大候选集。
- `scrape`：抓取已知搜索页或垂直站点页面，并解析主要内容。

### Search

适用场景：

- 不知道具体来源页。
- 需要跨站搜索技术文章、新闻、讨论或项目动态。
- 需要按扩展词扩大搜索范围。

实现要求：

- 限制每个查询返回数量，避免单轮扫描成本失控。
- 对 URL、标题和来源做去重。
- Search 返回的候选仍需经过 AI 和质量过滤。

### Scrape

适用场景：

- 搜索页或垂直站点 URL 已知。
- 需要抓 Google News、Bing、Baidu、Sogou 微信、Sogou 账号页等页面。
- 页面结构稳定，能从标题、链接、摘要或时间字段提取候选。

实现要求：

- 抓取失败不能中断整轮扫描。
- 每个来源要记录诊断信息。
- 搜索结果页本身不能作为最终命中保存。

## Sogou 微信

Sogou 微信是公众号公开内容的重要来源。

项目使用两个方向：

- 微信文章搜索：适合找某个关键词或公众号名下的文章。
- 微信账号搜索：适合发现公众号账号、主页和名称变体。

实现要求：

- 创作者类关键词优先使用 Sogou 微信。
- 候选需要提取标题、链接、摘要、发布时间和账号线索。
- 账号搜索结果用于更新 `discoveredAccounts`，不直接当作热点内容保存。

## Bilibili

Bilibili 用于创作者视频、频道和技术视频内容。

实现方向：

- 搜索接口返回视频候选。
- 候选字段包括标题、URL、发布时间、播放数、弹幕、评论和作者信息。
- 创作者类关键词需要关注作者名、频道名和标题的匹配关系。

实现要求：

- 视频发布时间参与新鲜度过滤。
- 热度信号不能替代相关性判断。
- 对教程、评测、发布会解读等内容，AI 可以按对象类型判断价值。

## GitHub Search

GitHub 用于开源项目动态。

项目关注：

- 新仓库。
- release 或 changelog 线索。
- star、fork、更新时间等热度信号。
- 与项目关键词或扩展词高度相关的仓库。

实现要求：

- 不能只因仓库 star 高就保存旧仓库。
- 项目类关键词优先保留 release、生态变化、重要 issue 或高质量教程。

## Hacker News

Hacker News 使用 Algolia API：

- `https://hn.algolia.com/api/v1/search_by_date`

实现要求：

- 使用标题、URL、points、comments、created_at 等字段。
- 对没有明显相关性的高分讨论仍需过滤。

## arXiv

arXiv 用于论文动态。

实现要求：

- 解析 Atom feed。
- 使用论文发布时间参与新鲜度过滤。
- 论文标题和摘要必须与监控对象相关。

## RSS

RSS 是稳定来源的基础能力。

实现要求：

- 用户可配置 RSS URL。
- 系统解析 item 的标题、链接、摘要和发布时间。
- RSS 失败只记录诊断，不中断扫描。

## 国内网页搜索

国内关键词需要同时使用中文搜索和垂直站点：

- Baidu。
- Bing 中文结果。
- Sogou 网页。
- CSDN。
- 掘金。
- InfoQ。

实现要求：

- 中文关键词不要只依赖英文新闻源。
- 搜索页、下载页、百科页和导航页必须过滤。
- 页面发布时间无法提取时，要降低保存优先级。

## Vite

前端使用 Vite 提供开发服务和生产构建：

- `npm run dev`：启动开发服务。
- `npm run build`：生成 `dist/`。

实现要求：

- 前端 API 通过代理或同源配置访问后端。
- 构建产物由后端静态服务托管。

## Express 和 SSE

后端使用 Express 提供 HTTP API，并使用 Server-Sent Events 推送扫描状态。

实现要求：

- SSE 事件包含扫描开始、候选数量、保存结果和错误。
- 前端断线后可以通过历史事件接口补状态。
- API 返回 JSON，错误也保持结构化。

## 接入原则

- 外部来源不可信，所有候选都要经过去重、AI 评估和质量过滤。
- 来源失败要进入诊断，而不是让整轮扫描失败。
- 扩展词用于扩大召回，不能绕过最终质量判断。
- 创作者、品牌、项目和普通主题要使用不同检索策略。
