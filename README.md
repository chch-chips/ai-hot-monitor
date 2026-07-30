# AI Hot Monitor

个人 AI 情报雷达。它关注的不是“今天有多少新闻”，而是“你关心的对象发生了什么变化”。

## 项目状态

仓库正在从旧版抓取实验重构为混合来源架构。

- 当前代码：可运行的 Web MVP，但存在成本、并发、数据质量和可维护性问题。
- 下一版方向：AI HOT 公共信息池 + 官方源 + 用户来源 + 个性化情报层。
- 当前原则：不复制 AI HOT，不继续扩张脆弱的搜索页抓取。

先读：

- `docs/product-direction.md`：产品定位、混合架构、技术价值和路线图。
- `docs/README.md`：文档索引。

## 当前代码具备

- 管理关键词和轮询设置。
- 自动判断监控对象是主题、创作者、品牌还是项目。
- 自动扩展检索词，例如 `英伟达` 扩展出 `NVIDIA`、`黄仁勋`、`CUDA` 等方向。
- 对创作者词优先抓账号内容，例如公众号、B 站和账号搜索结果。
- 手动扫描前，可以选择本次只扫描哪些关键词。
- 保存命中时记录来源、发布时间、AI 理由、置信度和质量分。
- 用扫描诊断解释召回不足、AI 拒绝或质量过滤的原因。

## 旧版来源模型

系统混合结构化 API、搜索页抓取和开放网页搜索：

- RSS feeds。
- Hacker News Algolia search。
- GitHub repository search。
- arXiv Atom search。
- Bilibili search。
- Firecrawl Search。
- Firecrawl Scrape：Google News、Bing、Baidu、Sogou 微信文章、Sogou 微信账号、Sogou 网页。

这套来源模型保留用于评估和迁移，不再作为下一版架构目标。

下一版优先使用：

- AI HOT API / RSS。
- 官方 RSS 和 Newsroom。
- GitHub Release。
- 用户自定义来源。
- 搜索与 Firecrawl 只做兜底。

## 环境要求

- Node.js 18+
- `DEEPSEEK_API_KEY`：用于画像生成和 AI 评分。
- `FIRECRAWL_API_KEY`：用于网页搜索和抓取来源。

复制环境变量模板：

```bash
cp .env.example .env
```

缺少密钥的来源会被跳过，并写入扫描诊断。

## 本地运行

```bash
npm install
npm run dev
```

默认地址：

- 后端：`http://127.0.0.1:8787`
- 前端：Vite 会打印实际端口，通常是 `http://127.0.0.1:5173`

## 构建

```bash
npm run build
```

该命令会检查前后端 TypeScript，并构建前端产物。后端仍通过 `tsx` 运行源码。

## 关键文件

- `src/App.tsx`：主 React 应用。
- `src/lib/api.ts`：前端 API client。
- `server/src/app.ts`：Express routes 和静态托管。
- `server/src/intelligence.ts`：关键词画像和检索扩展。
- `server/src/scanner.ts`：扫描编排。
- `server/src/sources/index.ts`：来源适配器。
- `server/src/ai/deepSeek.ts`：DeepSeek 集成。
- `server/src/quality.ts`：最终保存门槛。
- `docs/requirements.md`：产品需求。
- `docs/technical-plan.md`：技术方案。
- `docs/api-research.md`：外部 API 和来源调研。
- `docs/troubleshooting.md`：扫描效果排查。
- `docs/acceptance-checklist.md`：验收清单。
- `docs/product-direction.md`：下一版唯一方向基线。
