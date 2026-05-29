import Parser from "rss-parser";
import { XMLParser } from "fast-xml-parser";
import type { CandidateEvidence, CandidateItem, CandidateSourceType, SourceFetchReport } from "../types";
import { createId, normalizeUrl, nowIso } from "../utils";
import { logger } from "../logger";
import { config } from "../config";

const rssParser = new Parser();
const xmlParser = new XMLParser({ ignoreAttributes: false });

type SourceAdapterResult = {
  candidates: CandidateItem[];
  report?: Partial<SourceFetchReport>;
};

type SourceAdapter = (query: string) => Promise<CandidateItem[] | SourceAdapterResult>;

function summarizeCandidate(candidate: CandidateItem) {
  return {
    id: candidate.id,
    source: candidate.source,
    sourceType: candidate.sourceType,
    title: candidate.title,
    url: candidate.url,
    author: candidate.author,
    publishedAt: candidate.publishedAt,
    fetchedAt: candidate.fetchedAt,
    metrics: candidate.metrics,
    excerpt: candidate.excerpt?.slice(0, 500),
    sourceEvidence: candidate.sourceEvidence
  };
}

function evidenceFromCandidate(candidate: CandidateItem): CandidateEvidence {
  return {
    source: candidate.source,
    sourceType: candidate.sourceType,
    title: candidate.title,
    url: candidate.url,
    excerpt: candidate.excerpt,
    author: candidate.author,
    publishedAt: candidate.publishedAt,
    fetchedAt: candidate.fetchedAt,
    metrics: candidate.metrics
  };
}

function evidenceKey(evidence: CandidateEvidence) {
  return [
    evidence.source,
    evidence.title,
    evidence.author ?? "",
    evidence.publishedAt ?? "",
    evidence.metrics?.hnPoints ?? "",
    evidence.metrics?.hnComments ?? "",
    evidence.metrics?.stars ?? "",
    evidence.metrics?.forks ?? ""
  ].join("|");
}

function sourceTypeRank(sourceType: CandidateSourceType) {
  const ranks: Record<CandidateSourceType, number> = {
    official: 6,
    model: 5,
    code: 4,
    paper: 3,
    community: 2,
    unknown: 1
  };
  return ranks[sourceType] ?? 0;
}

function metricHeat(candidate: CandidateItem) {
  const metrics = candidate.metrics;
  if (!metrics) return 0;
  return (
    (metrics.hnPoints ?? 0) +
    (metrics.hnComments ?? 0) * 2 +
    (metrics.stars ?? 0) / 10 +
    (metrics.forks ?? 0) / 20
  );
}

function candidateScore(candidate: CandidateItem) {
  const excerptBonus = Math.min(candidate.excerpt?.length ?? 0, 500) / 100;
  return sourceTypeRank(candidate.sourceType) * 100_000 + metricHeat(candidate) + excerptBonus;
}

function mergeMetrics(left: CandidateItem["metrics"], right: CandidateItem["metrics"]) {
  if (!left && !right) return undefined;
  const merged: NonNullable<CandidateItem["metrics"]> = {};
  if (left?.stars !== undefined || right?.stars !== undefined) {
    merged.stars = Math.max(left?.stars ?? 0, right?.stars ?? 0);
  }
  if (left?.forks !== undefined || right?.forks !== undefined) {
    merged.forks = Math.max(left?.forks ?? 0, right?.forks ?? 0);
  }
  if (left?.hnPoints !== undefined || right?.hnPoints !== undefined) {
    merged.hnPoints = Math.max(left?.hnPoints ?? 0, right?.hnPoints ?? 0);
  }
  if (left?.hnComments !== undefined || right?.hnComments !== undefined) {
    merged.hnComments = Math.max(left?.hnComments ?? 0, right?.hnComments ?? 0);
  }
  return merged;
}

function bestText(current: string | undefined, incoming: string | undefined) {
  if (!incoming) return current;
  if (!current) return incoming;
  return incoming.length > current.length ? incoming : current;
}

function mergeCandidate(existing: CandidateItem, incoming: CandidateItem): CandidateItem {
  const existingEvidence = existing.sourceEvidence ?? [evidenceFromCandidate(existing)];
  const incomingEvidence = incoming.sourceEvidence ?? [evidenceFromCandidate(incoming)];
  const evidenceMap = new Map<string, CandidateEvidence>();
  for (const evidence of [...existingEvidence, ...incomingEvidence]) {
    evidenceMap.set(evidenceKey(evidence), evidence);
  }

  const representative = candidateScore(incoming) > candidateScore(existing) ? incoming : existing;
  const other = representative === incoming ? existing : incoming;
  return {
    ...representative,
    excerpt: bestText(representative.excerpt, other.excerpt),
    metrics: mergeMetrics(existing.metrics, incoming.metrics),
    sourceEvidence: Array.from(evidenceMap.values()).sort((a, b) => evidenceScore(b) - evidenceScore(a))
  };
}

function evidenceScore(evidence: CandidateEvidence) {
  return (
    sourceTypeRank(evidence.sourceType) * 100_000 +
    (evidence.metrics?.hnPoints ?? 0) +
    (evidence.metrics?.hnComments ?? 0) * 2 +
    (evidence.metrics?.stars ?? 0) / 10 +
    (evidence.metrics?.forks ?? 0) / 20
  );
}

function itemId(source: string, url: string) {
  return createId("cand", `${source}:${normalizeUrl(url)}`);
}

function makeCandidate(input: Omit<CandidateItem, "id" | "fetchedAt">): CandidateItem {
  return {
    ...input,
    id: itemId(input.source, input.url),
    url: normalizeUrl(input.url),
    fetchedAt: nowIso()
  };
}

async function withTimeout<T>(label: string, run: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.sourceFetchTimeoutMs);
  try {
    return await run(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`${label} timed out after ${config.sourceFetchTimeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchJson<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
  const response = await withTimeout(`GET ${url}`, (signal) => fetch(url, {
    signal,
    headers: {
      "User-Agent": "AI-Hot-Monitor/0.1",
      ...headers
    }
  }));
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`);
  }
  return (await response.json()) as T;
}

async function fetchText(url: string): Promise<string> {
  const response = await withTimeout(`GET ${url}`, (signal) => fetch(url, {
    signal,
    headers: {
      "User-Agent": "AI-Hot-Monitor/0.1"
    }
  }));
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`);
  }
  return response.text();
}

async function postJson<T>(url: string, body: unknown, headers: Record<string, string>): Promise<T> {
  const response = await withTimeout(`POST ${url}`, (signal) => fetch(url, {
    method: "POST",
    signal,
    headers: {
      "User-Agent": "AI-Hot-Monitor/0.1",
      "Content-Type": "application/json",
      ...headers
    },
    body: JSON.stringify(body)
  }));
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`${response.status} ${response.statusText}${detail ? `: ${detail.slice(0, 300)}` : ""}`);
  }
  return (await response.json()) as T;
}

type FirecrawlScrapeResult = {
  success?: boolean;
  data?: FirecrawlScrapeData;
  error?: string;
};

type FirecrawlScrapeData = {
  markdown?: string;
  html?: string;
  links?: Array<string | { url?: string; href?: string; text?: string; title?: string }>;
  metadata?: {
    title?: string;
    description?: string;
    sourceURL?: string;
    statusCode?: number;
  };
};

type FirecrawlSearchItem = {
  url?: string;
  title?: string;
  description?: string;
  markdown?: string;
  content?: string;
  category?: string;
  metadata?: {
    title?: string;
    description?: string;
    sourceURL?: string;
  };
};

type FirecrawlSearchResult = {
  success?: boolean;
  data?: FirecrawlSearchItem[] | {
    web?: FirecrawlSearchItem[];
    news?: FirecrawlSearchItem[];
  };
  error?: string;
};

function firecrawlMissingResult(source: string, query: string): SourceAdapterResult {
  logger.info("sources", `${source} skipped because FIRECRAWL_API_KEY is missing`, { query });
  return {
    candidates: [],
    report: {
      status: "skipped",
      error: "FIRECRAWL_API_KEY is missing",
      fetchedCount: 0,
      returnedCount: 0
    }
  };
}

function firecrawlDataItems(data: FirecrawlSearchResult["data"]) {
  if (Array.isArray(data)) return data;
  return [...(data?.web ?? []), ...(data?.news ?? [])];
}

async function firecrawlScrapeUrl(url: string, source: string, scanHint: string) {
  if (!config.firecrawlApiKey) {
    logger.info("sources", `${source} skipped because FIRECRAWL_API_KEY is missing`, { url, scanHint });
    return {
      markdown: "",
      html: "",
      links: [] as NonNullable<FirecrawlScrapeData["links"]>,
      metadata: undefined as FirecrawlScrapeData["metadata"]
    };
  }

  const result = await postJson<FirecrawlScrapeResult>(
    "https://api.firecrawl.dev/v2/scrape",
    {
      url,
      formats: ["markdown", "html", "links"],
      waitFor: 3000
    },
    {
      Authorization: `Bearer ${config.firecrawlApiKey}`
    }
  );

  if (result.success === false) {
    throw new Error(result.error ?? `${source} Firecrawl scrape failed`);
  }
  return {
    markdown: result.data?.markdown ?? "",
    html: result.data?.html ?? "",
    links: result.data?.links ?? [],
    metadata: result.data?.metadata
  };
}

function resolveResultUrl(baseUrl: string, href: string) {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("javascript:")) return "";
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return "";
  }
}

function isLikelyResultLink(source: string, url: string) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (/\.(png|jpg|jpeg|gif|svg|webp|ico|css|js)$/i.test(parsed.pathname)) return false;
    if (source.includes("Google News")) return host.includes("news.google.") || host.includes("google.") || !host.includes("accounts.google.");
    if (source.includes("Bing News")) return !host.includes("go.microsoft.com") && !host.includes("account.microsoft.com");
    if (source.includes("Baidu")) return host.includes("baidu.com") || host.includes("baijiahao.baidu.com");
    if (source.includes("CSDN")) return host.includes("csdn.net");
    return true;
  } catch {
    return false;
  }
}

function parseRelativeDate(text: string) {
  const normalized = text.replace(/\s+/g, " ");
  const now = Date.now();
  const hourMatch = normalized.match(/(\d+)\s*(?:hour|hours|小时)\s*(?:ago|前)?/i);
  if (hourMatch) return new Date(now - Number(hourMatch[1]) * 60 * 60 * 1000).toISOString();
  const dayMatch = normalized.match(/(\d+)\s*(?:day|days|天)\s*(?:ago|前)?/i);
  if (dayMatch) return new Date(now - Number(dayMatch[1]) * 24 * 60 * 60 * 1000).toISOString();
  const minuteMatch = normalized.match(/(\d+)\s*(?:minute|minutes|分钟)\s*(?:ago|前)?/i);
  if (minuteMatch) return new Date(now - Number(minuteMatch[1]) * 60 * 1000).toISOString();
  return undefined;
}

function stripTags(text: string) {
  return text
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function addCandidateIfUseful(input: {
  candidates: CandidateItem[];
  seen: Set<string>;
  source: string;
  sourceType: CandidateSourceType;
  baseUrl: string;
  title?: string;
  href?: string;
  context?: string;
}) {
  const title = stripTags(input.title ?? "").slice(0, 180);
  const url = input.href ? resolveResultUrl(input.baseUrl, input.href) : "";
  if (!title || title.length < 4 || !url || input.seen.has(url) || !isLikelyResultLink(input.source, url)) return;
  if (/^(more|更多|images|videos|settings|sign in|登录|百度一下|网页|资讯|图片)$/i.test(title)) return;
  input.seen.add(url);
  input.candidates.push(
    makeCandidate({
      source: input.source,
      sourceType: input.sourceType,
      title,
      url,
      excerpt: stripTags(input.context ?? title).slice(0, 500),
      publishedAt: parseRelativeDate(input.context ?? "")
    })
  );
}

function extractMarkdownSearchResults(input: {
  markdown: string;
  baseUrl: string;
  source: string;
  sourceType: CandidateSourceType;
  limit: number;
}) {
  const lines = input.markdown.split(/\r?\n/);
  const seen = new Set<string>();
  const candidates: CandidateItem[] = [];
  const linkPattern = /\[([^\]]{4,180})\]\(([^)]+)\)/g;

  for (let index = 0; index < lines.length && candidates.length < input.limit; index += 1) {
    const line = lines[index];
    linkPattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = linkPattern.exec(line)) && candidates.length < input.limit) {
      const context = [line, lines[index + 1] ?? "", lines[index + 2] ?? ""].join(" ").replace(/\s+/g, " ").trim();
      addCandidateIfUseful({
        candidates,
        seen,
        source: input.source,
        sourceType: input.sourceType,
        baseUrl: input.baseUrl,
        title: match[1],
        href: match[2],
        context
      });
    }
  }
  return candidates;
}

function extractHtmlSearchResults(input: {
  html: string;
  baseUrl: string;
  source: string;
  sourceType: CandidateSourceType;
  limit: number;
  initialSeen?: Set<string>;
}) {
  const candidates: CandidateItem[] = [];
  const seen = input.initialSeen ?? new Set<string>();
  const anchorPattern = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorPattern.exec(input.html)) && candidates.length < input.limit) {
    const context = stripTags(input.html.slice(Math.max(0, match.index - 260), Math.min(input.html.length, match.index + 900)));
    addCandidateIfUseful({
      candidates,
      seen,
      source: input.source,
      sourceType: input.sourceType,
      baseUrl: input.baseUrl,
      title: match[2],
      href: match[1],
      context
    });
  }
  return candidates;
}

function extractLinkFormatResults(input: {
  links: NonNullable<FirecrawlScrapeData["links"]>;
  baseUrl: string;
  source: string;
  sourceType: CandidateSourceType;
  limit: number;
  initialSeen?: Set<string>;
}) {
  const candidates: CandidateItem[] = [];
  const seen = input.initialSeen ?? new Set<string>();
  for (const link of input.links) {
    if (candidates.length >= input.limit) break;
    const href = typeof link === "string" ? link : link.url ?? link.href;
    const title = typeof link === "string" ? link : link.title ?? link.text ?? link.url ?? link.href;
    addCandidateIfUseful({
      candidates,
      seen,
      source: input.source,
      sourceType: input.sourceType,
      baseUrl: input.baseUrl,
      title,
      href,
      context: title
    });
  }
  return candidates;
}

const hackerNews: SourceAdapter = async (query) => {
  const url = `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=12`;
  const data = await fetchJson<{
    hits: Array<{
      title?: string;
      url?: string;
      author?: string;
      created_at?: string;
      story_text?: string;
      objectID: string;
      points?: number;
      num_comments?: number;
    }>;
  }>(url);
  return data.hits
    .filter((hit) => hit.title && hit.url)
    .map((hit) =>
      makeCandidate({
        source: "Hacker News",
        sourceType: "community",
        title: hit.title ?? "Untitled",
        url: hit.url ?? `https://news.ycombinator.com/item?id=${hit.objectID}`,
        excerpt: hit.story_text,
        author: hit.author,
        publishedAt: hit.created_at,
        metrics: {
          hnPoints: hit.points,
          hnComments: hit.num_comments
        }
      })
    );
};

const githubSearch: SourceAdapter = async (query) => {
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}+in:name,description&sort=updated&order=desc&per_page=8`;
  const data = await fetchJson<{
    items: Array<{
      full_name: string;
      html_url: string;
      description?: string;
      updated_at?: string;
      owner?: { login?: string };
      stargazers_count?: number;
      forks_count?: number;
    }>;
  }>(url);
  return data.items.map((repo) =>
    makeCandidate({
      source: "GitHub Search",
      sourceType: "code",
      title: `${repo.full_name} (${repo.stargazers_count ?? 0} stars)`,
      url: repo.html_url,
      excerpt: repo.description,
      author: repo.owner?.login,
      publishedAt: repo.updated_at,
      metrics: {
        stars: repo.stargazers_count ?? 0,
        forks: repo.forks_count ?? 0
      }
    })
  );
};

const arxivSearch: SourceAdapter = async (query) => {
  const url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&start=0&max_results=8&sortBy=submittedDate&sortOrder=descending`;
  const text = await fetchText(url);
  const data = xmlParser.parse(text) as {
    feed?: {
      entry?: Array<{
        title?: string;
        id?: string;
        summary?: string;
        published?: string;
        author?: { name?: string } | Array<{ name?: string }>;
      }>;
    };
  };
  const entries = Array.isArray(data.feed?.entry)
    ? data.feed.entry
    : data.feed?.entry
      ? [data.feed.entry]
      : [];
  return entries
    .filter((entry) => entry.title && entry.id)
    .map((entry) =>
      makeCandidate({
        source: "arXiv",
        sourceType: "paper",
        title: String(entry.title).replace(/\s+/g, " ").trim(),
        url: String(entry.id),
        excerpt: String(entry.summary ?? "").replace(/\s+/g, " ").trim(),
        author: Array.isArray(entry.author) ? entry.author[0]?.name : entry.author?.name,
        publishedAt: entry.published
      })
    );
};

const rssFeeds = [
  { source: "OpenAI Blog", url: "https://openai.com/news/rss.xml", type: "official" as const },
  { source: "Google AI Blog", url: "https://blog.google/technology/ai/rss/", type: "official" as const },
  { source: "Hugging Face Blog", url: "https://huggingface.co/blog/feed.xml", type: "model" as const }
];

const officialRss: SourceAdapter = async (query) => {
  const feeds = await Promise.allSettled(
    rssFeeds.map(async (feed) => {
      const parsed = await rssParser.parseURL(feed.url);
      return (parsed.items ?? [])
        .filter((item) => {
          const haystack = `${item.title ?? ""} ${item.contentSnippet ?? ""} ${item.content ?? ""}`;
          return haystack.toLowerCase().includes(query.toLowerCase());
        })
        .slice(0, 6)
        .map((item) =>
          makeCandidate({
            source: feed.source,
            sourceType: feed.type,
            title: item.title ?? "Untitled",
            url: item.link ?? feed.url,
            excerpt: item.contentSnippet ?? item.content,
            author: item.creator,
            publishedAt: item.isoDate
          })
        );
    })
  );

  return feeds.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
};

function searchUrlAdapters(query: string) {
  const encoded = encodeURIComponent(query);
  return [
    {
      name: "Google News via Firecrawl",
      url: `https://news.google.com/search?q=${encoded}&hl=en-US&gl=US&ceid=US:en`,
      sourceType: "unknown" as const
    },
    {
      name: "Google News CN via Firecrawl",
      url: `https://news.google.com/search?q=${encoded}&hl=zh-CN&gl=CN&ceid=CN:zh-Hans`,
      sourceType: "unknown" as const
    },
    {
      name: "Bing News via Firecrawl",
      url: `https://www.bing.com/news/search?q=${encoded}&qft=interval%3D%227%22&form=YFNR`,
      sourceType: "unknown" as const
    },
    {
      name: "Baidu Search via Firecrawl",
      url: `https://www.baidu.com/s?wd=${encoded}&tn=news`,
      sourceType: "unknown" as const
    },
    {
      name: "CSDN Search via Firecrawl",
      url: `https://so.csdn.net/so/search?q=${encoded}&t=blog`,
      sourceType: "community" as const
    }
  ];
}

function queryMatches(query: string, patterns: RegExp[]) {
  return patterns.some((pattern) => pattern.test(query));
}

function firecrawlSearchAdapters(query: string) {
  const adaptersToUse: Array<{ name: string; run: SourceAdapter }> = [
    {
      name: "Firecrawl Web Search",
      run: firecrawlSearchAdapter("Firecrawl Web Search", (value) => `${value} AI news latest update`, "unknown")
    }
  ];

  if (queryMatches(query, [/claude/i, /anthropic/i])) {
    adaptersToUse.push(
      {
        name: "Anthropic Official Search",
        run: firecrawlSearchAdapter("Anthropic Official Search", (value) => `site:anthropic.com/news ${value}`, "official")
      },
      {
        name: "Claude Docs Search",
        run: firecrawlSearchAdapter("Claude Docs Search", (value) => `site:docs.anthropic.com ${value}`, "official")
      }
    );
  }

  if (queryMatches(query, [/mindspeed/i, /mindspore/i, /ascend/i, /昇腾/i, /升腾/i])) {
    adaptersToUse.push(
      {
        name: "MindSpeed Gitee Search",
        run: firecrawlSearchAdapter("MindSpeed Gitee Search", (value) => `site:gitee.com/ascend/MindSpeed-LLM ${value}`, "code")
      },
      {
        name: "Ascend Official Search",
        run: firecrawlSearchAdapter("Ascend Official Search", (value) => `site:hiascend.com ${value}`, "official")
      },
      {
        name: "MindSpore Official Search",
        run: firecrawlSearchAdapter("MindSpore Official Search", (value) => `site:mindspore.cn ${value}`, "official")
      }
    );
  }

  if (queryMatches(query, [/智谱/i, /zhipu/i, /\bglm\b/i, /bigmodel/i])) {
    adaptersToUse.push(
      {
        name: "Zhipu Official Search",
        run: firecrawlSearchAdapter("Zhipu Official Search", (value) => `site:zhipuai.cn ${value}`, "official")
      },
      {
        name: "BigModel Official Search",
        run: firecrawlSearchAdapter("BigModel Official Search", (value) => `site:bigmodel.cn ${value}`, "official")
      }
    );
  }

  return adaptersToUse;
}

function firecrawlSearchPageAdapter(name: string, url: string, sourceType: CandidateSourceType): SourceAdapter {
  return async (query) => {
    if (!config.firecrawlApiKey) return firecrawlMissingResult(name, query);
    const scraped = await firecrawlScrapeUrl(url, name, query);
    const seen = new Set<string>();
    const markdownCandidates = extractMarkdownSearchResults({
      markdown: scraped.markdown,
      baseUrl: url,
      source: name,
      sourceType,
      limit: config.firecrawlSearchLimit
    });
    for (const candidate of markdownCandidates) seen.add(normalizeUrl(candidate.url));
    const linkCandidates = extractLinkFormatResults({
      links: scraped.links ?? [],
      baseUrl: url,
      source: name,
      sourceType,
      limit: Math.max(0, config.firecrawlSearchLimit - markdownCandidates.length),
      initialSeen: seen
    });
    for (const candidate of linkCandidates) seen.add(normalizeUrl(candidate.url));
    const htmlCandidates = extractHtmlSearchResults({
      html: scraped.html,
      baseUrl: url,
      source: name,
      sourceType,
      limit: Math.max(0, config.firecrawlSearchLimit - markdownCandidates.length - linkCandidates.length),
      initialSeen: seen
    });
    const candidates = [...markdownCandidates, ...linkCandidates, ...htmlCandidates].slice(0, config.firecrawlSearchLimit);
    logger.info("sources", `${name} parsed ${candidates.length} candidates from Firecrawl scrape`, {
      query,
      url,
      markdownLength: scraped.markdown.length,
      htmlLength: scraped.html.length,
      linksCount: scraped.links?.length ?? 0,
      candidates: candidates.map(summarizeCandidate)
    });
    return {
      candidates,
      report: {
        status: "ok",
        request: url,
        markdownLength: scraped.markdown.length,
        htmlLength: scraped.html.length,
        linksCount: scraped.links?.length ?? 0,
        fetchedCount: candidates.length,
        returnedCount: candidates.length
      }
    };
  };
}

function firecrawlSearchAdapter(name: string, buildQuery: (query: string) => string, sourceType: CandidateSourceType): SourceAdapter {
  return async (query) => {
    if (!config.firecrawlApiKey) return firecrawlMissingResult(name, query);
    const searchQuery = buildQuery(query);
    const result = await postJson<FirecrawlSearchResult>(
      "https://api.firecrawl.dev/v2/search",
      {
        query: searchQuery,
        limit: config.firecrawlSearchLimit,
        sources: [{ type: "web" }],
        tbs: "qdr:w"
      },
      {
        Authorization: `Bearer ${config.firecrawlApiKey}`
      }
    );
    if (result.success === false) {
      throw new Error(result.error ?? `${name} Firecrawl search failed`);
    }
    const items = firecrawlDataItems(result.data).slice(0, config.firecrawlSearchLimit);
    const candidates = items
      .filter((item) => item.url && (item.title || item.metadata?.title))
      .map((item) =>
        makeCandidate({
          source: name,
          sourceType,
          title: item.title ?? item.metadata?.title ?? "Untitled",
          url: item.url ?? item.metadata?.sourceURL ?? "",
          excerpt: item.description ?? item.metadata?.description ?? item.markdown ?? item.content,
          publishedAt: undefined
        })
      );
    logger.info("sources", `${name} returned ${candidates.length} candidates from Firecrawl search`, {
      query,
      searchQuery,
      rawCount: items.length,
      candidates: candidates.map(summarizeCandidate)
    });
    return {
      candidates,
      report: {
        status: "ok",
        searchQuery,
        fetchedCount: items.length,
        returnedCount: candidates.length
      }
    };
  };
}

function sourcePriority(source: string) {
  if (source.includes("Official") || source.includes("OpenAI") || source.includes("Google AI") || source.includes("Hugging Face")) return 90;
  if (source.includes("Google News")) return 82;
  if (source.includes("Bing News")) return 78;
  if (source.includes("Baidu")) return 70;
  if (source.includes("Hacker News")) return 68;
  if (source.includes("CSDN")) return 58;
  if (source.includes("GitHub")) return 55;
  if (source.includes("arXiv")) return 50;
  return 40;
}

function tokenizeQuery(query: string) {
  return query
    .toLowerCase()
    .split(/[\s,，。:：/\\|"'`()[\]{}<>]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2);
}

function candidateSortScore(query: string, candidate: CandidateItem) {
  const haystack = `${candidate.title} ${candidate.excerpt ?? ""}`.toLowerCase();
  const terms = tokenizeQuery(query);
  const relevance = terms.length ? terms.filter((term) => haystack.includes(term)).length / terms.length : 0;
  const publishedAt = candidate.publishedAt ? Date.parse(candidate.publishedAt) : NaN;
  const ageDays = Number.isFinite(publishedAt) ? Math.max(0, (Date.now() - publishedAt) / (24 * 60 * 60 * 1000)) : 7;
  const recency = Math.max(0, 30 - Math.min(ageDays, 30));
  const content = Math.min(candidate.excerpt?.length ?? 0, 500) / 25;
  const evidence = (candidate.sourceEvidence?.length ?? 1) * 3;
  return sourcePriority(candidate.source) + relevance * 35 + recency + metricHeat(candidate) / 10 + content + evidence;
}

function sortCandidates(query: string, candidates: CandidateItem[]) {
  return [...candidates].sort((left, right) => candidateSortScore(query, right) - candidateSortScore(query, left));
}

const adapters: Array<{ name: string; run: SourceAdapter }> = [
  { name: "Hacker News", run: hackerNews },
  { name: "GitHub Search", run: githubSearch },
  { name: "arXiv", run: arxivSearch },
  { name: "Official RSS", run: officialRss }
];

export async function collectCandidates(query: string, scanId?: string) {
  logger.info("sources", `Collecting candidates for "${query}"`, { scanId, query });
  const firecrawlAdapters = searchUrlAdapters(query).map((item) => ({
    name: item.name,
    run: firecrawlSearchPageAdapter(item.name, item.url, item.sourceType)
  }));
  const activeAdapters = [...adapters, ...firecrawlAdapters, ...firecrawlSearchAdapters(query)];
  const settled = await Promise.allSettled(activeAdapters.map((adapter) => adapter.run(query)));
  const warnings: string[] = [];
  const sourceReports: SourceFetchReport[] = [];
  const candidateMap = new Map<string, CandidateItem>();
  const candidates: CandidateItem[] = [];

  settled.forEach((result, index) => {
    const adapter = activeAdapters[index];
    if (result.status === "rejected") {
      const error = result.reason instanceof Error ? result.reason.message : "采集失败";
      warnings.push(`${adapter.name}: ${error}`);
      sourceReports.push({
        source: adapter.name,
        query,
        status: "failed",
        fetchedCount: 0,
        returnedCount: 0,
        error
      });
      logger.warn("sources", `${adapter.name} failed`, {
        scanId,
        query,
        source: adapter.name,
        error: result.reason instanceof Error ? result.reason.message : result.reason
      });
      return;
    }
    const value = Array.isArray(result.value) ? { candidates: result.value } : result.value;
    const report: SourceFetchReport = {
      source: adapter.name,
      query,
      status: value.report?.status ?? "ok",
      sourceType: value.report?.sourceType,
      request: value.report?.request,
      searchQuery: value.report?.searchQuery,
      fetchedCount: value.report?.fetchedCount ?? value.candidates.length,
      returnedCount: value.report?.returnedCount ?? value.candidates.length,
      markdownLength: value.report?.markdownLength,
      htmlLength: value.report?.htmlLength,
      linksCount: value.report?.linksCount,
      error: value.report?.error,
      candidates: value.candidates.map(summarizeCandidate)
    };
    sourceReports.push(report);
    logger.info("sources", `${adapter.name} returned ${value.candidates.length} candidates`, {
      scanId,
      query,
      source: adapter.name,
      report,
      candidates: value.candidates.map(summarizeCandidate)
    });
    for (const candidate of value.candidates) {
      const key = normalizeUrl(candidate.url);
      const existing = candidateMap.get(key);
      if (existing) {
        const merged = mergeCandidate(existing, candidate);
        candidateMap.set(key, merged);
        const candidateIndex = candidates.findIndex((item) => normalizeUrl(item.url) === key);
        if (candidateIndex >= 0) candidates[candidateIndex] = merged;
        logger.info("sources", "Duplicate URL candidate merged", {
          scanId,
          query,
          url: key,
          keptTitle: merged.title,
          keptMetrics: merged.metrics,
          mergedEvidenceCount: merged.sourceEvidence?.length ?? 1,
          incomingCandidate: summarizeCandidate(candidate),
          previousCandidate: summarizeCandidate(existing)
        });
        continue;
      }
      candidateMap.set(key, candidate);
      candidates.push(candidate);
    }
  });

  const sorted = sortCandidates(query, candidates);
  const selected = sorted.slice(0, config.maxCandidatesPerQuery);
  const overflow = sorted.slice(config.maxCandidatesPerQuery);
  if (overflow.length) {
    logger.info("sources", "Candidate overflow skipped after source merge", {
      scanId,
      query,
      skippedCount: overflow.length,
      skippedCandidates: overflow.map(summarizeCandidate)
    });
  }
  logger.info("sources", "Candidates sorted for AI evaluation", {
    scanId,
    query,
    topCandidates: selected.slice(0, config.maxAiEvaluationsPerQuery).map((candidate) => ({
      ...summarizeCandidate(candidate),
      sortScore: candidateSortScore(query, candidate)
    }))
  });
  logger.info("sources", "Candidate collection completed", {
    scanId,
    query,
    uniqueCount: candidates.length,
    returnedCount: selected.length,
    warnings,
    candidates: selected.map(summarizeCandidate)
  });

  return {
    candidates: selected,
    warnings,
    sourceReports
  };
}
