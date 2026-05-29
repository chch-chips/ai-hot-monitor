# 验收清单

日期：2026-05-27

## 文档验收

- `docs/requirements.md` 已覆盖用户目标、MVP 范围、用户流程、非目标和成功标准。
- `docs/technical-plan.md` 已覆盖架构、API、数据流、UI 方案和分阶段交付计划。
- `docs/api-research.md` 已记录 DeepSeek、Vite、Express 的 MCP 和官方文档依据。
- 文档中没有提交 API Key 或其他密钥。

## Web MVP 验收

- 应用可以通过文档中的 npm scripts 在本地启动。
- Web UI 可以在浏览器中正常打开。
- 服务启动后会创建并追加写入 `logs/app-YYYY-MM-DD.log` 和 `logs/app-YYYY-MM-DD.jsonl`。
- 日志中能根据同一个 `scanId` 串起来源抓取、AI 评估、质量过滤、保存和通知决策。
- 同 URL 的多个候选会合并来源证据，不会因为先返回的是弱信号就丢掉后续强信号。
- 用户可以添加和删除关键词。
- 用户可以添加和删除热点范围。
- 用户可以手动触发关键词扫描和范围扫描。
- 关键词默认每 5 分钟自动扫描一次。
- 热点范围默认每 30 分钟自动扫描一次。
- 用户可以在页面上关闭定时轮询。
- 用户可以在页面上分别调整关键词扫描和热点范围扫描的轮询间隔。
- 轮询设置保存后立即生效，并且刷新页面后仍能读取到最新设置。
- 用户可以在 UI 中请求浏览器通知权限。
- 高置信度、AI 认可的命中结果会显示在应用内，并且可以触发浏览器通知。
- 可疑、低置信度或低热度内容不会进入 Web 列表。

## AI 接入验收

- `.env.example` 已说明 `DEEPSEEK_API_KEY` 和 `DEEPSEEK_MODEL`。
- DeepSeek API Key 缺失时，前后端显示可读错误。
- DeepSeek API Key 无效时，前后端显示可读错误。
- DeepSeek 请求只从后端发出。
- Firecrawl API Key 未配置时，Google News、Bing News、百度、CSDN 等 Firecrawl 驱动来源会跳过且不影响其他来源。
- Firecrawl API Key 已配置时，日志能看到 Google News、Bing News、百度、CSDN 的抓取 URL、解析数量和失败原因。
- AI 评估使用 DeepSeek JSON Output。
- AI 输出包含相关性、真实性、置信度、热度评分、风险、摘要、证据和通知建议。
- 重复或近似重复候选内容不会反复通知。
- 误导、假消息、谣言、未证实、冒充、标题党、低可信、垃圾信息、低重要性、低热度、无关内容不会进入 Web 列表。
- 低 star GitHub 仓库不会进入 Web 列表，除非属于官方或知名组织。
- 只有高可信、高热度内容才允许浏览器通知。
- AI 评估失败的候选不会保存到前端列表。
- 每条被过滤的候选都会在持久日志中记录过滤原因。

## UI 验收

- 桌面端布局能同时展示配置区、信息流和详情区，并且不像通用落地页。
- 移动端布局没有横向滚动。
- 交互控件有可见标签和焦点状态。
- 触控目标在可行处不小于 44px。
- 加载和错误状态显示在相关操作附近。
- 来源链接会外部打开，并且能和 AI 摘要清楚区分。

## Agent Skill 验收

Agent Skill 必须等 Web MVP 验收通过后再开发。

- 存在 `skills/hot-monitor/SKILL.md`。
- Skill 说明了什么时候应该使用本地热点监控工具。
- Skill 可以通过本地 API 添加关键词。
- Skill 可以通过本地 API 触发扫描。
- Skill 可以读取最新命中结果，并为其他 AI agent 生成摘要。
- Skill 指令保持简洁，不重复整份项目文档。

## 2026-05-29 搜索源增强验收

- 配置 `FIRECRAWL_API_KEY` 后，手动扫描 `claude code`，扫描诊断中应出现 Anthropic Official Search、Claude Docs Search 或 Firecrawl Web Search 的记录。
- 手动扫描 `MindSpeed LLM`，扫描诊断中应出现 MindSpeed Gitee Search、Ascend Official Search、MindSpore Official Search 的记录。
- 手动扫描 `智谱`，扫描诊断中应出现 Zhipu Official Search、BigModel Official Search 的记录。
- Google News、Bing News、百度、CSDN 搜索源即使返回 0，也要在诊断中展示请求信息、返回数量和失败原因。
- Web 主列表仍只展示通过真实性、相关性、热度和风险过滤的内容；低质量候选只出现在日志和诊断中，不进入主列表。
- “程序员鱼皮”暂不作为创作者动态源特殊处理。
