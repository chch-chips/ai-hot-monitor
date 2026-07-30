import { z } from "zod";
import { config } from "./config";
import { logger } from "./logger";
import type { CandidateItem, DiscoveredAccount, ExpandedQuery, Keyword, MonitorKind } from "./types";
import { nowIso } from "./utils";

const monitorKinds = ["topic", "creator", "brand", "project"] as const;
const queryCategories = ["core", "alias", "person", "product", "technical", "community"] as const;

const expandedQuerySchema = z.object({
  text: z.string(),
  reason: z.string().optional(),
  weight: z.number().optional(),
  category: z.enum(queryCategories).optional()
});

const profileSchema = z.object({
  kind: z.enum(monitorKinds),
  canonicalName: z.string(),
  aliases: z.array(z.string()).optional(),
  confidence: z.number().optional(),
  reason: z.string().optional(),
  expandedQueries: z.array(expandedQuerySchema).optional()
});

export type MonitorProfile = {
  kind: MonitorKind;
  canonicalName: string;
  aliases: string[];
  expandedQueries: ExpandedQuery[];
  discoveredAccounts: DiscoveredAccount[];
  classificationConfidence: number;
  classificationReason: string;
};

type ProfileInput = {
  text: string;
  requestedKind?: MonitorKind;
};

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function normalizeText(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

function addQuery(queries: ExpandedQuery[], seen: Set<string>, query: ExpandedQuery) {
  const text = normalizeText(query.text);
  const key = text.toLowerCase();
  if (!text || seen.has(key)) return;
  seen.add(key);
  queries.push({
    ...query,
    text,
    weight: clamp(query.weight, 0.1, 1)
  });
}

function fallbackKind(text: string): MonitorKind {
  const normalized = text.toLowerCase();
  if (/程序员鱼皮|liyupi|\byupi\b|博主|up主|up 主|频道|公众号|作者|老师|youtuber|主播/.test(normalized)) return "creator";
  if (/编程导航|codefather|ai[-\s]?guide/.test(normalized)) return "project";
  if (/github|langchain|dify|qwen|llama|mcp|sdk|framework|框架|开源项目/.test(normalized)) return "project";
  if (/公司|产品|官网|平台|导航|openai|anthropic|nvidia|英伟达|微软|谷歌|字节|阿里|腾讯/.test(normalized)) return "brand";
  return "topic";
}

function fallbackAliases(text: string) {
  const normalized = text.toLowerCase();
  if (/程序员鱼皮|liyupi|\byupi\b/.test(normalized)) {
    return ["鱼皮", "Yupi", "liyupi", "鱼皮编程", "编程导航"];
  }
  if (/编程导航|codefather/.test(normalized)) {
    return ["codefather", "程序员鱼皮", "鱼皮编程", "编程导航求职指南"];
  }
  if (/ai[-\s]?guide|鱼皮\s*ai\s*导航/i.test(text)) {
    return ["liyupi/ai-guide", "鱼皮 AI 导航", "程序员鱼皮"];
  }
  return [];
}

function fallbackExpandedQueries(text: string, kind: MonitorKind, aliases: string[] = []) {
  const queries: ExpandedQuery[] = [];
  const seen = new Set<string>();
  const base = normalizeText(text);
  addQuery(queries, seen, { text: base, reason: "原始监控词", weight: 1, category: "core" });
  for (const alias of aliases) {
    addQuery(queries, seen, { text: alias, reason: "别名检索", weight: 0.86, category: "alias" });
  }

  const lower = base.toLowerCase();
  if (base.includes("英伟达") || lower.includes("nvidia")) {
    [
      ["NVIDIA", "英文品牌名", "alias"],
      ["Nvidia", "常见大小写写法", "alias"],
      ["黄仁勋 英伟达", "关键人物关联", "person"],
      ["Jensen Huang NVIDIA", "英文关键人物关联", "person"],
      ["NVIDIA AI", "AI 业务关联", "product"],
      ["CUDA update", "核心技术关联", "technical"],
      ["NVIDIA Blackwell", "核心产品线关联", "product"],
      ["英伟达显卡 发布", "中文产品动态", "product"]
    ].forEach(([query, reason, category], index) =>
      addQuery(queries, seen, {
        text: query,
        reason,
        weight: 0.92 - index * 0.03,
        category: category as ExpandedQuery["category"]
      })
    );
  }

  if (base.includes("编程导航") || lower.includes("codefather")) {
    [
      ["codefather", "项目英文标识", "alias"],
      ["程序员鱼皮 编程导航", "创作者与项目关联", "community"],
      ["编程导航 公众号", "公众号内容线索", "community"],
      ["编程导航 求职指南", "核心内容线索", "technical"],
      ["liyupi codefather", "GitHub 仓库线索", "technical"]
    ].forEach(([query, reason, category], index) =>
      addQuery(queries, seen, {
        text: query,
        reason,
        weight: 0.88 - index * 0.04,
        category: category as ExpandedQuery["category"]
      })
    );
  }

  if (base.includes("程序员鱼皮") || lower.includes("liyupi") || lower === "yupi") {
    [
      ["程序员鱼皮 B站", "创作者视频平台", "community"],
      ["程序员鱼皮 公众号", "公众号内容线索", "community"],
      ["程序员鱼皮 编程导航", "创作者项目关联", "community"],
      ["liyupi GitHub", "创作者代码主页", "community"]
    ].forEach(([query, reason, category], index) =>
      addQuery(queries, seen, {
        text: query,
        reason,
        weight: 0.84 - index * 0.04,
        category: category as ExpandedQuery["category"]
      })
    );
  }

  if (/[\u3400-\u9fff]/u.test(base)) {
    addQuery(queries, seen, { text: `${base} 最新`, reason: "中文近期动态", weight: 0.74, category: "community" });
    addQuery(queries, seen, { text: `${base} 公众号`, reason: "公众号线索", weight: 0.72, category: "community" });
  } else {
    addQuery(queries, seen, { text: `${base} latest news`, reason: "英文近期动态", weight: 0.74, category: "community" });
  }

  if (kind === "creator") {
    addQuery(queries, seen, { text: `${base} B站`, reason: "创作者视频平台", weight: 0.78, category: "community" });
    addQuery(queries, seen, { text: `${base} GitHub`, reason: "创作者代码主页", weight: 0.72, category: "community" });
    addQuery(queries, seen, { text: `${base} 掘金`, reason: "中文技术社区", weight: 0.68, category: "community" });
  }

  if (kind === "brand" || kind === "project") {
    addQuery(queries, seen, { text: `${base} 官方`, reason: "官方动态", weight: 0.76, category: "core" });
    addQuery(queries, seen, { text: `${base} release`, reason: "发布和版本动态", weight: 0.68, category: "technical" });
  }

  return queries.slice(0, config.maxExpandedQueriesPerKeyword);
}

function fallbackProfile(input: ProfileInput): MonitorProfile {
  const kind = input.requestedKind ?? fallbackKind(input.text);
  const aliases = Array.from(new Set(fallbackAliases(input.text).map(normalizeText).filter(Boolean)));
  return {
    kind,
    canonicalName: input.text,
    aliases,
    expandedQueries: fallbackExpandedQueries(input.text, kind, aliases),
    discoveredAccounts: [],
    classificationConfidence: input.requestedKind ? 0.95 : 0.45,
    classificationReason: input.requestedKind ? "用户手动指定监控类型" : "AI 不可用时使用本地保守规则"
  };
}

export function profileFromKeyword(keyword: Keyword): MonitorProfile {
  const fallback = fallbackProfile({ text: keyword.text, requestedKind: keyword.kind });
  const aliases = keyword.aliases?.length ? keyword.aliases : fallback.aliases;
  return {
    kind: keyword.kind ?? fallback.kind,
    canonicalName: keyword.canonicalName ?? keyword.text,
    aliases,
    expandedQueries: keyword.expandedQueries?.length
      ? keyword.expandedQueries
      : fallbackExpandedQueries(keyword.text, keyword.kind ?? fallback.kind, aliases),
    discoveredAccounts: keyword.discoveredAccounts ?? [],
    classificationConfidence: keyword.classificationConfidence ?? fallback.classificationConfidence,
    classificationReason: keyword.classificationReason ?? fallback.classificationReason
  };
}

export function profileIsFresh(keyword: Keyword) {
  if (!keyword.kind || !keyword.canonicalName || !keyword.expandedQueries?.length) return false;
  const lastExpandedAt = keyword.lastExpandedAt ? Date.parse(keyword.lastExpandedAt) : 0;
  return Number.isFinite(lastExpandedAt) && Date.now() - lastExpandedAt < 7 * 24 * 60 * 60 * 1000;
}

export async function enrichKeywordProfile(input: ProfileInput): Promise<MonitorProfile> {
  const fallback = fallbackProfile(input);
  if (!config.deepSeekApiKey) return fallback;

  const body = {
    model: config.deepSeekModel,
    messages: [
      {
        role: "system",
        content: [
          "You classify a monitoring target and expand search queries for a hot monitor.",
          "Return exactly one valid JSON object.",
          "kind must be one of topic, creator, brand, project.",
          "Expanded queries should improve recall without drifting off target.",
          "For Chinese brands, include English names, key people, products, and technical terms when clearly relevant.",
          "For creators, include likely handles, account names, and platform-oriented queries."
        ].join(" ")
      },
      {
        role: "user",
        content: JSON.stringify({
          input: input.text,
          requestedKind: input.requestedKind,
          outputShape: {
            kind: "topic | creator | brand | project",
            canonicalName: "canonical display name",
            aliases: ["synonyms, handles, English/Chinese variants"],
            confidence: "0..1",
            reason: "short Chinese reason",
            expandedQueries: [
              {
                text: "query text",
                reason: "why this query helps",
                weight: "0.1..1",
                category: "core | alias | person | product | technical | community"
              }
            ]
          }
        })
      }
    ],
    temperature: 0.2,
    max_tokens: 900,
    response_format: { type: "json_object" }
  };

  try {
    const response = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.deepSeekApiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${(await response.text()).slice(0, 200)}`);
    const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const content = data.choices?.[0]?.message?.content;
    if (!content) throw new Error("empty AI profile response");
    const parsed = profileSchema.parse(JSON.parse(content));
    const kind = input.requestedKind ?? parsed.kind;
    const aliases = Array.from(new Set((parsed.aliases ?? []).map(normalizeText).filter(Boolean))).slice(0, 12);
    const expandedQueries = normalizeExpandedQueries(input.text, kind, aliases, parsed.expandedQueries ?? []);
    return {
      kind,
      canonicalName: normalizeText(parsed.canonicalName) || input.text,
      aliases,
      expandedQueries,
      discoveredAccounts: [],
      classificationConfidence: clamp(parsed.confidence ?? 0.7, 0, 1),
      classificationReason: parsed.reason ?? "AI 已完成监控对象识别和检索扩展"
    };
  } catch (error) {
    logger.warn("ai", "Monitor profile enrichment failed; using fallback profile", {
      text: input.text,
      error: error instanceof Error ? error.message : error
    });
    return fallback;
  }
}

function normalizeExpandedQueries(
  text: string,
  kind: MonitorKind,
  aliases: string[],
  aiQueries: Array<z.infer<typeof expandedQuerySchema>>
) {
  const queries: ExpandedQuery[] = [];
  const seen = new Set<string>();
  addQuery(queries, seen, { text, reason: "原始监控词", weight: 1, category: "core" });
  for (const query of aiQueries) {
    addQuery(queries, seen, {
      text: query.text,
      reason: query.reason ?? "AI 扩展检索词",
      weight: query.weight ?? 0.7,
      category: query.category ?? "community"
    });
  }
  for (const query of fallbackExpandedQueries(text, kind, aliases)) {
    addQuery(queries, seen, query);
  }
  return queries.slice(0, config.maxExpandedQueriesPerKeyword);
}

export function applyProfileToKeyword(keyword: Keyword, profile: MonitorProfile): Keyword {
  return {
    ...keyword,
    kind: profile.kind,
    canonicalName: profile.canonicalName,
    aliases: profile.aliases,
    expandedQueries: profile.expandedQueries,
    discoveredAccounts: mergeAccounts(keyword.discoveredAccounts ?? [], profile.discoveredAccounts),
    classificationConfidence: profile.classificationConfidence,
    classificationReason: profile.classificationReason,
    lastExpandedAt: nowIso()
  };
}

function accountKey(account: DiscoveredAccount) {
  return `${account.platform}:${account.url || account.name}`.toLowerCase();
}

export function mergeAccounts(existing: DiscoveredAccount[], incoming: DiscoveredAccount[]) {
  const map = new Map<string, DiscoveredAccount>();
  for (const account of [...existing, ...incoming]) {
    const key = accountKey(account);
    const previous = map.get(key);
    if (!previous || account.confidence > previous.confidence) map.set(key, account);
  }
  return Array.from(map.values()).sort((left, right) => right.confidence - left.confidence).slice(0, 20);
}

export function discoverAccountsFromCandidates(candidates: CandidateItem[], profile: MonitorProfile): DiscoveredAccount[] {
  if (profile.kind !== "creator") return [];
  const accounts: DiscoveredAccount[] = [];
  const targetTerms = accountMatchTerms(profile);

  for (const candidate of candidates) {
    let platform = "";
    try {
      const host = new URL(candidate.url).hostname.toLowerCase();
      if (host.includes("bilibili.com")) platform = "bilibili";
      else if (host.includes("github.com")) platform = "github";
      else if (host.includes("juejin.cn")) platform = "juejin";
      else if (host.includes("csdn.net")) platform = "csdn";
      else if (host.includes("cnblogs.com")) platform = "cnblogs";
      else if (host.includes("weixin") || host.includes("qq.com")) platform = "wechat";
      else if (host.includes("youtube.com")) platform = "youtube";
      else if (host.includes("x.com") || host.includes("twitter.com")) platform = "x";
    } catch {
      platform = "";
    }
    if (!platform) continue;

    const title = normalizeAccountText(candidate.title);
    const excerpt = normalizeAccountText(candidate.excerpt ?? "");
    const author = normalizeAccountText(candidate.author ?? "");
    const text = `${title} ${excerpt} ${author}`;
    const authorMatches = Boolean(author && targetTerms.some((term) => author === term || author.includes(term) || term.includes(author)));
    const accountSearchMatches = candidate.source.includes("Sogou WeChat Account") && targetTerms.some((term) => text.includes(term));
    if (!authorMatches && !accountSearchMatches) continue;

    accounts.push({
      platform,
      name: candidate.author || profile.canonicalName,
      url: candidate.url,
      confidence: authorMatches ? 0.86 : 0.66,
      lastFetchedAt: nowIso()
    });
  }

  return mergeAccounts([], accounts);
}

function normalizeAccountText(value: string) {
  return normalizeText(value).toLowerCase().replace(/\s+/g, "");
}

function accountMatchTerms(profile: MonitorProfile) {
  const terms = [profile.canonicalName, ...profile.aliases].map(normalizeAccountText).filter((term) => term.length >= 2);
  if (terms.includes("程序员鱼皮") || terms.includes("yupi")) {
    terms.push("liyupi");
  }
  return Array.from(new Set(terms));
}
