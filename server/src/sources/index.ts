import Parser from "rss-parser";
import { XMLParser } from "fast-xml-parser";
import type { CandidateEvidence, CandidateItem, CandidateSourceType, MonitorKind, SourceFetchReport } from "../types";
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

type CollectCandidatesOptions = {
  targetKind?: MonitorKind;
  canonicalName?: string;
  aliases?: string[];
};

function describeError(error: unknown) {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? `; cause: ${error.cause.message}` : "";
  return `${error.message}${cause}`;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function summarizeCandidate(candidate: CandidateItem) {
  return {
    id: candidate.id,
    source: candidate.source,
    sourceType: candidate.sourceType,
    eventType: candidate.eventType,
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
    eventType: candidate.eventType,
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
    (metrics.forks ?? 0) / 20 +
    (metrics.views ?? 0) / 2000 +
    (metrics.likes ?? 0) / 100 +
    (metrics.comments ?? 0) * 2
  );
}

const dayMs = 24 * 60 * 60 * 1000;
const githubNewRepoWindowDays = 30;
const githubReleaseWindowDays = 14;

function daysAgoIso(days: number) {
  return new Date(Date.now() - days * dayMs).toISOString();
}

function ageDaysFromIso(value?: string) {
  const time = value ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) return Number.POSITIVE_INFINITY;
  return Math.max(0, (Date.now() - time) / dayMs);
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
  if (left?.views !== undefined || right?.views !== undefined) {
    merged.views = Math.max(left?.views ?? 0, right?.views ?? 0);
  }
  if (left?.likes !== undefined || right?.likes !== undefined) {
    merged.likes = Math.max(left?.likes ?? 0, right?.likes ?? 0);
  }
  if (left?.comments !== undefined || right?.comments !== undefined) {
    merged.comments = Math.max(left?.comments ?? 0, right?.comments ?? 0);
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
    (evidence.metrics?.forks ?? 0) / 20 +
    (evidence.metrics?.views ?? 0) / 2000 +
    (evidence.metrics?.likes ?? 0) / 100 +
    (evidence.metrics?.comments ?? 0) * 2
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
  let response: Response;
  try {
    response = await withTimeout(`GET ${url}`, (signal) => fetch(url, {
      signal,
      headers: {
        "User-Agent": "AI-Hot-Monitor/0.1",
        ...headers
      }
    }));
  } catch (error) {
    throw new Error(`GET ${url} failed: ${describeError(error)}`);
  }
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`);
  }
  return (await response.json()) as T;
}

async function fetchText(url: string): Promise<string> {
  let response: Response;
  try {
    response = await withTimeout(`GET ${url}`, (signal) => fetch(url, {
      signal,
      headers: {
        "User-Agent": "AI-Hot-Monitor/0.1"
      }
    }));
  } catch (error) {
    throw new Error(`GET ${url} failed: ${describeError(error)}`);
  }
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`);
  }
  return response.text();
}

async function fetchJsonWithRetry<T>(url: string, headers: Record<string, string> = {}, attempts = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fetchJson<T>(url, headers);
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        logger.warn("sources", `Retrying GET ${url}`, { attempt, error: describeError(error) });
        await sleep(550 * attempt);
      }
    }
  }
  throw new Error(`GET ${url} failed after ${attempts} attempts: ${describeError(lastError)}`);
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

async function firecrawlScrapeUrl(url: string, source: string, scanHint: string, waitForMs = 3000) {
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
      waitFor: waitForMs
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
    const path = parsed.pathname.toLowerCase();
    if (/\.(png|jpg|jpeg|gif|svg|webp|ico|css|js)$/i.test(parsed.pathname)) return false;
    if (host.includes("baike.baidu.com") || host.includes("baike.sogou.com")) return false;
    if (source.includes("Google News")) return host.includes("news.google.") || host.includes("google.") || !host.includes("accounts.google.");
    if (source.includes("Bing News")) return !host.includes("go.microsoft.com") && !host.includes("account.microsoft.com");
    if (source.includes("Baidu")) {
      if (host === "cache.baidu.com") return false;
      if (host === "www.baidu.com" && (path === "/" || path === "/s")) return false;
      return host.includes("baidu.com") || host.includes("baijiahao.baidu.com");
    }
    if (source.includes("Sogou")) {
      if (host.includes("account.sogou.com") || host.includes("pic.sogou.com")) return false;
      if (host === "www.sogou.com" && (path === "/web" || path === "/sogou")) return false;
      return true;
    }
    if (source.includes("CSDN")) return host.includes("csdn.net");
    return true;
  } catch {
    return false;
  }
}

function isNoisySearchResult(input: { source: string; title: string; url: string; context?: string }) {
  let parsed: URL;
  try {
    parsed = new URL(input.url);
  } catch {
    return true;
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();
  const title = normalizeSearchText(input.title).replace(/\*/g, "").trim();
  const context = normalizeSearchText(input.context ?? "");
  const genericTitles = new Set([
    "top stories",
    "most fresh",
    "sports",
    "u.s.",
    "world",
    "entertainment",
    "science",
    "technology",
    "创作中心"
  ]);

  if (genericTitles.has(title)) return true;
  if (host.includes("baike.baidu.com") || host.includes("baike.sogou.com") || host === "e.baidu.com" || host === "top.baidu.com") return true;
  const appDownloadNoise = ["app下载", "最新版", "安卓版", "官方版", "免费安装下载", "豌豆荚", "k73游戏之家", "5577安卓网", "安粉丝网"];
  if (appDownloadNoise.some((token) => title.includes(token))) return true;

  if (input.source.includes("Bing News")) {
    if (title.includes("we didn't find any results")) return true;
    if (host === "www.bing.com" && (path === "/news" || path.startsWith("/news/search"))) return true;
  }

  if (input.source.includes("Baidu")) {
    if (title.includes("百度快照") || title.includes("百度首页") || title.includes("去网页搜")) return true;
    if (host === "cache.baidu.com") return true;
    if (host === "www.baidu.com" && (path === "/" || path === "/s")) return true;
    if (context.includes("百度快照") && host === "www.baidu.com") return true;
  }

  if (input.source.includes("Sogou")) {
    if (title.includes("搜狗搜索") || title.includes("搜狗首页")) return true;
    if (host === "www.sogou.com" && (path === "/web" || path === "/sogou")) return true;
  }

  return false;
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

const weakSearchTerms = new Set(["ai", "llm", "news", "latest", "update"]);

function normalizeSearchText(text: string) {
  return stripTags(text).toLowerCase().replace(/\s+/g, " ").trim();
}

function searchTerms(query: string) {
  const compact = query.toLowerCase().replace(/\s+/g, "");
  const terms = query
    .toLowerCase()
    .split(/[\s,，。；;:：\\|"'`()[\]{}<>]+/)
    .map((term) => term.trim())
    .filter((term) => term.length >= 2 && !weakSearchTerms.has(term));
  if (compact.length >= 2 && !weakSearchTerms.has(compact)) terms.unshift(compact);
  return Array.from(new Set(terms));
}

function cjkBoundaryTerms(query: string) {
  const compact = query.replace(/\s+/g, "");
  if (!/^[\u3400-\u9fff]+$/u.test(compact) || compact.length < 4) return [];
  return Array.from(new Set([compact.slice(0, 2).toLowerCase(), compact.slice(-2).toLowerCase()]));
}

function isQueryRelevantResult(query: string, title?: string, excerpt?: string) {
  const terms = searchTerms(query);
  if (terms.length === 0) return true;
  const text = normalizeSearchText(`${title ?? ""} ${excerpt ?? ""}`);
  const compactText = text.replace(/\s+/g, "");
  if (terms.some((term) => text.includes(term) || compactText.includes(term))) return true;
  const boundaryTerms = cjkBoundaryTerms(query);
  return boundaryTerms.length > 0 && boundaryTerms.every((term) => text.includes(term) || compactText.includes(term));
}

function addCandidateIfUseful(input: {
  candidates: CandidateItem[];
  seen: Set<string>;
  source: string;
  sourceType: CandidateSourceType;
  query: string;
  baseUrl: string;
  title?: string;
  href?: string;
  context?: string;
}) {
  const title = stripTags(input.title ?? "").slice(0, 180);
  const url = input.href ? resolveResultUrl(input.baseUrl, input.href) : "";
  if (!title || title.length < 4 || !url || input.seen.has(url) || !isLikelyResultLink(input.source, url)) return;
  if (/^(more|更多|images|videos|settings|sign in|登录|百度一下|网页|资讯|图片)$/i.test(title)) return;
  if (isNoisySearchResult({ source: input.source, title, url, context: input.context })) return;
  if (!isQueryRelevantResult(input.query, title, input.context)) return;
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
  query: string;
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
        query: input.query,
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
  query: string;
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
      query: input.query,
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
  query: string;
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
      query: input.query,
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
  const data = await fetchJsonWithRetry<{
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

function numberFromBilibiliMetric(value: unknown) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value !== "string") return 0;
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized === "--") return 0;
  const numeric = Number(normalized.replace(/[,，]/g, "").replace(/[万w]/i, ""));
  if (!Number.isFinite(numeric)) return 0;
  if (/[万w]/i.test(normalized)) return Math.round(numeric * 10_000);
  return numeric;
}

const bilibiliSearch: SourceAdapter = async (query) => {
  const url = `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(query)}&order=pubdate&page=1&page_size=12`;
  const data = await fetchJson<{
    code?: number;
    message?: string;
    data?: {
      result?: Array<{
        bvid?: string;
        arcurl?: string;
        title?: string;
        description?: string;
        author?: string;
        pubdate?: number;
        play?: number | string;
        video_review?: number | string;
        like?: number | string;
      }>;
    };
  }>(url, {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36",
    Referer: "https://search.bilibili.com/",
    Origin: "https://search.bilibili.com",
    Cookie: "buvid3=ai-hot-monitor; b_nut=1"
  });

  if (data.code !== 0) {
    throw new Error(`Bilibili search failed: ${data.message ?? data.code ?? "unknown error"}`);
  }

  const items = data.data?.result ?? [];
  const candidates = items
    .filter((item) => item.bvid && item.title)
    .filter((item) => isQueryRelevantResult(query, item.title, `${item.description ?? ""} ${item.author ?? ""}`))
    .slice(0, config.firecrawlSearchLimit)
    .map((item) =>
      makeCandidate({
        source: "Bilibili Search",
        sourceType: "community",
        title: stripTags(item.title ?? "Untitled").slice(0, 180),
        url: item.arcurl || `https://www.bilibili.com/video/${item.bvid}`,
        excerpt: stripTags(item.description ?? item.title ?? "").slice(0, 500),
        author: item.author,
        publishedAt: item.pubdate ? new Date(item.pubdate * 1000).toISOString() : undefined,
        metrics: {
          views: numberFromBilibiliMetric(item.play),
          comments: numberFromBilibiliMetric(item.video_review),
          likes: numberFromBilibiliMetric(item.like)
        }
      })
    );

  logger.info("sources", "Bilibili Search returned candidates", {
    query,
    fetchedCount: items.length,
    returnedCount: candidates.length,
    candidates: candidates.map(summarizeCandidate)
  });

  return {
    candidates,
    report: {
      status: "ok",
      request: url,
      fetchedCount: items.length,
      returnedCount: candidates.length
    }
  };
};

async function latestGithubRelease(fullName: string) {
  try {
    return await fetchJson<{
      html_url?: string;
      tag_name?: string;
      name?: string;
      body?: string;
      published_at?: string;
    }>(`https://api.github.com/repos/${fullName}/releases/latest`, {
      Accept: "application/vnd.github+json"
    });
  } catch (error) {
    logger.info("sources", "GitHub latest release unavailable", { repo: fullName, error: describeError(error) });
    return undefined;
  }
}

type GithubRepo = {
  full_name: string;
  html_url: string;
  description?: string;
  created_at?: string;
  updated_at?: string;
  pushed_at?: string;
  owner?: { login?: string };
  stargazers_count?: number;
  forks_count?: number;
};

async function githubRepoSearch(searchQuery: string, sort: "stars" | "updated", perPage = 8) {
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(searchQuery)}&sort=${sort}&order=desc&per_page=${perPage}`;
  const data = await fetchJson<{ items: GithubRepo[] }>(url, {
    Accept: "application/vnd.github+json"
  });
  return { url, items: data.items };
}

const githubSearch: SourceAdapter = async (query) => {
  const createdSince = daysAgoIso(githubNewRepoWindowDays).slice(0, 10);
  const [newRepoSearch, releaseRepoSearch] = await Promise.all([
    githubRepoSearch(`${query} in:name,description created:>=${createdSince}`, "stars"),
    githubRepoSearch(`${query} in:name,description`, "stars")
  ]);
  const repoMap = new Map<string, { repo: GithubRepo; source: "new_repo_search" | "release_search" | "both" }>();
  for (const repo of newRepoSearch.items) {
    repoMap.set(repo.full_name, { repo, source: "new_repo_search" });
  }
  for (const repo of releaseRepoSearch.items) {
    const existing = repoMap.get(repo.full_name);
    repoMap.set(repo.full_name, { repo, source: existing ? "both" : "release_search" });
  }

  const candidates: CandidateItem[] = [];
  const releaseRepos: GithubRepo[] = [];
  for (const { repo, source } of repoMap.values()) {
    const stars = repo.stargazers_count ?? 0;
    const forks = repo.forks_count ?? 0;
    const createdAgeDays = ageDaysFromIso(repo.created_at);
    if (source !== "release_search" && createdAgeDays <= githubNewRepoWindowDays) {
      candidates.push(
        makeCandidate({
          source: "GitHub Search",
          sourceType: "code",
          eventType: "github_new_repo",
          title: `${repo.full_name} new repo (${stars} stars)`,
          url: repo.html_url,
          excerpt: [
            repo.description,
            `GitHub repository created ${repo.created_at ?? "recently"}.`,
            `Latest push: ${repo.pushed_at ?? repo.updated_at ?? "unknown"}.`
          ].filter(Boolean).join(" "),
          author: repo.owner?.login,
          publishedAt: repo.created_at,
          metrics: {
            stars,
            forks
          }
        })
      );
      continue;
    }

    if (source === "new_repo_search") continue;
    releaseRepos.push(repo);
  }

  const releaseResults = await Promise.all(
    releaseRepos.map(async (repo) => ({
      repo,
      release: await latestGithubRelease(repo.full_name)
    }))
  );
  for (const { repo, release } of releaseResults) {
    if (!release) continue;
    const publishedAgeDays = ageDaysFromIso(release.published_at);
    if (publishedAgeDays > githubReleaseWindowDays) continue;
    const stars = repo.stargazers_count ?? 0;
    const forks = repo.forks_count ?? 0;
    candidates.push(
      makeCandidate({
        source: "GitHub Search",
        sourceType: "code",
        eventType: "github_release",
        title: `${repo.full_name} ${release.tag_name ?? "release"} (${stars} stars)`,
        url: release.html_url ?? repo.html_url,
        excerpt: [
          release.name ? `Release: ${release.name}.` : undefined,
          release.body?.replace(/\s+/g, " ").trim().slice(0, 360),
          repo.description,
          `Published at ${release.published_at}.`
        ].filter(Boolean).join(" "),
        author: repo.owner?.login,
        publishedAt: release.published_at,
        metrics: {
          stars,
          forks
        }
      })
    );
  }
  logger.info("sources", "GitHub Search filtered repository updates into news-like events", {
    query,
    fetchedCount: repoMap.size,
    returnedCount: candidates.length,
    ignoredUpdateCount: repoMap.size - candidates.length,
    candidates: candidates.map(summarizeCandidate)
  });
  return {
    candidates,
    report: {
      status: "ok",
      request: `${newRepoSearch.url} | ${releaseRepoSearch.url}`,
      fetchedCount: repoMap.size,
      returnedCount: candidates.length
    }
  };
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

function hasCJK(text: string) {
  return /[\u3400-\u9fff\u4e00-\u9fff]/u.test(text);
}

function searchUrlAdapters(query: string) {
  const encoded = encodeURIComponent(query);
  const isCJK = hasCJK(query);

  const googleNews: Array<{
    name: string;
    url: string;
    sourceType: CandidateSourceType;
    waitForMs?: number;
  }> = isCJK
    ? [
        {
          name: "Google News CN via Firecrawl",
          url: `https://news.google.com/search?q=${encoded}&hl=zh-CN&gl=CN&ceid=CN:zh-Hans`,
          sourceType: "unknown" as const,
          waitForMs: 6000
        }
      ]
    : [
        {
          name: "Google News via Firecrawl",
          url: `https://news.google.com/search?q=${encoded}&hl=en-US&gl=US&ceid=US:en`,
          sourceType: "unknown" as const
        },
        {
          name: "Google News CN via Firecrawl",
          url: `https://news.google.com/search?q=${encoded}&hl=zh-CN&gl=CN&ceid=CN:zh-Hans`,
          sourceType: "unknown" as const
        }
      ];

  const bingNewsUrl = isCJK
    ? `https://www.bing.com/news/search?q=${encoded}&qft=interval%3D%227%22&form=YFNR&setlang=zh-cn&cc=cn`
    : `https://www.bing.com/news/search?q=${encoded}&qft=interval%3D%227%22&form=YFNR`;

  return [
    ...googleNews,
    {
      name: "Bing News via Firecrawl",
      url: bingNewsUrl,
      sourceType: "unknown" as const
    },
    {
      name: "Baidu Search via Firecrawl",
      url: `https://www.baidu.com/s?wd=${encoded}&tn=news`,
      sourceType: "unknown" as const,
      waitForMs: 6000
    },
    {
      name: "Sogou WeChat via Firecrawl",
      url: `https://weixin.sogou.com/weixin?type=2&query=${encoded}&ie=utf8&s_from=input&_sug_=n&_sug_type_=&gpc=1m`,
      sourceType: "community" as const,
      waitForMs: 4000
    },
    {
      name: "Sogou WeChat Account via Firecrawl",
      url: `https://weixin.sogou.com/weixin?type=1&query=${encoded}&ie=utf8&s_from=input&_sug_=n&_sug_type_=&gpc=1m`,
      sourceType: "community" as const,
      waitForMs: 4000
    },
    {
      name: "Sogou Search via Firecrawl",
      url: `https://www.sogou.com/web?query=${encoded}&gpc=1m`,
      sourceType: "unknown" as const,
      waitForMs: 4000
    }
  ];
}

function queryMatches(query: string, patterns: RegExp[]) {
  return patterns.some((pattern) => pattern.test(query));
}

function firecrawlSearchAdapters(query: string) {
  const isCJK = hasCJK(query);
  const webSearchQuery = isCJK ? query : `${query} AI news latest update`;

  const adaptersToUse: Array<{ name: string; run: SourceAdapter }> = [
    {
      name: "Firecrawl Web Search",
      run: firecrawlSearchAdapter("Firecrawl Web Search", () => webSearchQuery, "unknown")
    },
    {
      name: "CSDN Site Search",
      run: firecrawlSearchAdapter("CSDN Site Search", (value) => `site:csdn.net ${value}`, "community")
    },
    {
      name: "Juejin Site Search",
      run: firecrawlSearchAdapter("Juejin Site Search", (value) => `site:juejin.cn ${value}`, "community")
    },
    {
      name: "InfoQ CN Site Search",
      run: firecrawlSearchAdapter("InfoQ CN Site Search", (value) => `site:infoq.cn ${value}`, "community")
    },
    {
      name: "InfoQ Global Site Search",
      run: firecrawlSearchAdapter("InfoQ Global Site Search", (value) => `site:infoq.com ${value}`, "community")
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

function firecrawlSearchPageAdapter(
  name: string,
  url: string,
  sourceType: CandidateSourceType,
  options: { waitForMs?: number } = {}
): SourceAdapter {
  return async (query) => {
    if (!config.firecrawlApiKey) return firecrawlMissingResult(name, query);
    let scraped: Awaited<ReturnType<typeof firecrawlScrapeUrl>>;
    try {
      scraped = await firecrawlScrapeUrl(url, name, query, options.waitForMs);
    } catch (error) {
      if (name.includes("Sogou")) {
        const detail = describeError(error);
        logger.warn("sources", `${name} unstable during Firecrawl scrape`, { query, url, error: detail });
        return {
          candidates: [],
          report: {
            status: "failed",
            request: url,
            fetchedCount: 0,
            returnedCount: 0,
            error: `Sogou source unstable: ${detail}`
          }
        };
      }
      throw error;
    }
    const seen = new Set<string>();
    const markdownCandidates = extractMarkdownSearchResults({
      markdown: scraped.markdown,
      baseUrl: url,
      source: name,
      sourceType,
      query,
      limit: config.firecrawlSearchLimit
    });
    for (const candidate of markdownCandidates) seen.add(normalizeUrl(candidate.url));
    const linkCandidates = extractLinkFormatResults({
      links: scraped.links ?? [],
      baseUrl: url,
      source: name,
      sourceType,
      query,
      limit: Math.max(0, config.firecrawlSearchLimit - markdownCandidates.length),
      initialSeen: seen
    });
    for (const candidate of linkCandidates) seen.add(normalizeUrl(candidate.url));
    const htmlCandidates = extractHtmlSearchResults({
      html: scraped.html,
      baseUrl: url,
      source: name,
      sourceType,
      query,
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
    if (candidates.length === 0 && (scraped.markdown.length > 5000 || scraped.html.length > 20000 || (scraped.links?.length ?? 0) > 20)) {
      logger.warn("sources", `${name} has substantial page data but parsed 0 candidates — likely page structure mismatch or all links filtered`, {
        query,
        url,
        markdownLength: scraped.markdown.length,
        htmlLength: scraped.html.length,
        linksCount: scraped.links?.length ?? 0,
        markdownPreview: scraped.markdown.slice(0, 600),
        linkSample: (scraped.links ?? []).slice(0, 10).map((link) =>
          typeof link === "string" ? link : `${link.url ?? link.href ?? ""} | ${link.title ?? link.text ?? ""}`
        )
      });
    }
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
    const rawItems = firecrawlDataItems(result.data).slice(0, config.firecrawlSearchLimit);
    const items = rawItems.filter((item) =>
      isQueryRelevantResult(
        query,
        item.title ?? item.metadata?.title,
        item.description ?? item.metadata?.description ?? item.markdown ?? item.content
      )
    );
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
      rawCount: rawItems.length,
      relevantCount: items.length,
      candidates: candidates.map(summarizeCandidate)
    });
    return {
      candidates,
      report: {
        status: "ok",
        searchQuery,
        fetchedCount: rawItems.length,
        returnedCount: candidates.length
      }
    };
  };
}

function sourcePriority(source: string) {
  if (source.includes("Official") || source.includes("OpenAI") || source.includes("Google AI") || source.includes("Hugging Face")) return 90;
  if (source.includes("Google News")) return 82;
  if (source.includes("Bing News")) return 78;
  if (source.includes("Sogou WeChat")) return 74;
  if (source.includes("Baidu")) return 70;
  if (source.includes("Bilibili")) return 69;
  if (source.includes("Hacker News")) return 68;
  if (source.includes("Sogou")) return 66;
  if (source.includes("InfoQ")) return 64;
  if (source.includes("Juejin")) return 62;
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

function candidateKey(candidate: CandidateItem) {
  return normalizeUrl(candidate.url);
}

function countCandidatesBySource(candidates: CandidateItem[]) {
  const counts = new Map<string, number>();
  for (const candidate of candidates) {
    counts.set(candidate.source, (counts.get(candidate.source) ?? 0) + 1);
  }
  return counts;
}

function selectBalancedEvaluationCandidates(query: string, sorted: CandidateItem[]) {
  const evaluationLimit = Math.min(config.maxAiEvaluationsPerQuery, sorted.length);

  const grouped = new Map<string, CandidateItem[]>();
  for (const candidate of sorted) {
    const group = grouped.get(candidate.source) ?? [];
    group.push(candidate);
    grouped.set(candidate.source, group);
  }

  const sourceOrder = Array.from(grouped.entries())
    .map(([source, candidates]) => ({ source, score: candidateSortScore(query, candidates[0]) }))
    .sort((left, right) => right.score - left.score)
    .map((item) => item.source);

  const selected: CandidateItem[] = [];
  const selectedKeys = new Set<string>();

  const addCandidate = (candidate: CandidateItem) => {
    if (selected.length >= evaluationLimit) return false;
    const key = candidateKey(candidate);
    if (selectedKeys.has(key)) return false;
    selected.push(candidate);
    selectedKeys.add(key);
    return true;
  };

  // Phase 1: guarantee 1 slot per source (diversity floor)
  for (const source of sourceOrder) {
    const candidate = grouped.get(source)?.[0];
    if (candidate) addCandidate(candidate);
    if (selected.length >= evaluationLimit) return selected;
  }

  // Phase 2: all remaining candidates compete by global score, no per-source cap
  for (const candidate of sorted) {
    if (selected.length >= evaluationLimit) break;
    addCandidate(candidate);
  }

  return selected;
}

function orderCandidatesForEvaluation(query: string, sorted: CandidateItem[]) {
  const balanced = selectBalancedEvaluationCandidates(query, sorted);
  const balancedKeys = new Set(balanced.map(candidateKey));
  return [...balanced, ...sorted.filter((candidate) => !balancedKeys.has(candidateKey(candidate)))];
}

function applyCandidateFlowStats(
  reports: SourceFetchReport[],
  evaluatedCandidates: CandidateItem[],
  skippedByEvaluationLimit: CandidateItem[],
  skippedByCandidateLimit: CandidateItem[]
) {
  const evaluatedCounts = countCandidatesBySource(evaluatedCandidates);
  const evaluationSkipCounts = countCandidatesBySource(skippedByEvaluationLimit);
  const candidateSkipCounts = countCandidatesBySource(skippedByCandidateLimit);
  return reports.map((report) => ({
    ...report,
    selectedForEvaluationCount: evaluatedCounts.get(report.source) ?? 0,
    skippedByEvaluationLimit: evaluationSkipCounts.get(report.source) ?? 0,
    skippedByCandidateLimit: candidateSkipCounts.get(report.source) ?? 0,
    savedCount: report.savedCount ?? 0
  }));
}

const adapters: Array<{ name: string; run: SourceAdapter }> = [
  { name: "Hacker News", run: hackerNews },
  { name: "Bilibili Search", run: bilibiliSearch },
  { name: "GitHub Search", run: githubSearch },
  { name: "arXiv", run: arxivSearch },
  { name: "Official RSS", run: officialRss }
];

function sourceAllowedForTarget(source: string, query: string, options: CollectCandidatesOptions) {
  const isCJK = hasCJK(query);
  if (!options.targetKind) return true;

  if (options.targetKind === "creator" && isCJK) {
    return [
      "Bilibili Search",
      "GitHub Search",
      "Sogou WeChat via Firecrawl",
      "Sogou WeChat Account via Firecrawl",
      "Sogou Search via Firecrawl",
      "Firecrawl Web Search",
      "CSDN Site Search",
      "Juejin Site Search"
    ].includes(source);
  }

  if (options.targetKind === "project" && isCJK) {
    return [
      "Bilibili Search",
      "GitHub Search",
      "Baidu Search via Firecrawl",
      "Sogou WeChat via Firecrawl",
      "Sogou WeChat Account via Firecrawl",
      "Sogou Search via Firecrawl",
      "Firecrawl Web Search",
      "CSDN Site Search",
      "Juejin Site Search",
      "InfoQ CN Site Search"
    ].includes(source);
  }

  return true;
}

function skippedSourceReport(source: string, query: string, options: CollectCandidatesOptions): SourceFetchReport {
  return {
    source,
    query,
    status: "skipped",
    fetchedCount: 0,
    returnedCount: 0,
    selectedForEvaluationCount: 0,
    skippedByEvaluationLimit: 0,
    skippedByCandidateLimit: 0,
    savedCount: 0,
    error: `Skipped by ${options.targetKind ?? "default"} source strategy`
  };
}

export async function collectCandidates(query: string, scanId?: string, options: CollectCandidatesOptions = {}) {
  logger.info("sources", `Collecting candidates for "${query}"`, { scanId, query });
  const firecrawlAdapters = searchUrlAdapters(query).map((item) => ({
    name: item.name,
    run: firecrawlSearchPageAdapter(item.name, item.url, item.sourceType, { waitForMs: item.waitForMs })
  }));
  const allAdapters = [...adapters, ...firecrawlAdapters, ...firecrawlSearchAdapters(query)];
  const activeAdapters = allAdapters.filter((adapter) => sourceAllowedForTarget(adapter.name, query, options));
  const skippedAdapters = allAdapters.filter((adapter) => !sourceAllowedForTarget(adapter.name, query, options));
  const settled = await Promise.allSettled(activeAdapters.map((adapter) => adapter.run(query)));
  const warnings: string[] = [];
  const sourceReports: SourceFetchReport[] = skippedAdapters.map((adapter) => skippedSourceReport(adapter.name, query, options));
  const candidateMap = new Map<string, CandidateItem>();
  const candidates: CandidateItem[] = [];

  if (skippedAdapters.length) {
    logger.info("sources", "Skipped low-yield sources for target strategy", {
      scanId,
      query,
      targetKind: options.targetKind,
      skippedSources: skippedAdapters.map((adapter) => adapter.name)
    });
  }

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
  const ordered = orderCandidatesForEvaluation(query, sorted);
  const selected = ordered.slice(0, config.maxCandidatesPerQuery);
  const evaluatedCandidates = selected.slice(0, config.maxAiEvaluationsPerQuery);
  const skippedByEvaluationLimit = selected.slice(config.maxAiEvaluationsPerQuery);
  const overflow = ordered.slice(config.maxCandidatesPerQuery);
  const reportsWithFlowStats = applyCandidateFlowStats(sourceReports, evaluatedCandidates, skippedByEvaluationLimit, overflow);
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
    topCandidates: evaluatedCandidates.map((candidate) => ({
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
    sourceFlow: reportsWithFlowStats.map((report) => ({
      source: report.source,
      returned: report.returnedCount,
      selectedForEvaluation: report.selectedForEvaluationCount,
      skippedByEvaluationLimit: report.skippedByEvaluationLimit,
      skippedByCandidateLimit: report.skippedByCandidateLimit
    })),
    candidates: selected.map(summarizeCandidate)
  });

  return {
    candidates: selected,
    warnings,
    sourceReports: reportsWithFlowStats
  };
}
