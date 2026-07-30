import dotenv from "dotenv";

dotenv.config({ quiet: true });

const numberFromEnv = (name: string, fallback: number) => {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const config = {
  port: numberFromEnv("PORT", 8787),
  deepSeekApiKey: process.env.DEEPSEEK_API_KEY ?? "",
  deepSeekModel: process.env.DEEPSEEK_MODEL ?? "deepseek-v4-flash",
  firecrawlApiKey: process.env.FIRECRAWL_API_KEY ?? "",
  keywordPollMinutes: numberFromEnv("POLL_KEYWORDS_MINUTES", 5),
  scopePollMinutes: numberFromEnv("POLL_SCOPES_MINUTES", 30),
  firecrawlSearchLimit: numberFromEnv("FIRECRAWL_SEARCH_LIMIT", 8),
  maxExpandedQueriesPerKeyword: numberFromEnv("MAX_EXPANDED_QUERIES_PER_KEYWORD", 8),
  maxScanQueriesPerKeyword: numberFromEnv("MAX_SCAN_QUERIES_PER_KEYWORD", 5),
  maxCandidatesPerQuery: numberFromEnv("MAX_CANDIDATES_PER_QUERY", 48),
  maxAiEvaluationsPerQuery: numberFromEnv("MAX_AI_EVALUATIONS_PER_QUERY", 24),
  sourceFetchTimeoutMs: numberFromEnv("SOURCE_FETCH_TIMEOUT_MS", 25_000),
  notifyConfidenceThreshold: numberFromEnv("NOTIFY_CONFIDENCE_THRESHOLD", 0.82),
  minDisplayConfidence: numberFromEnv("MIN_DISPLAY_CONFIDENCE", 0.68),
  minDisplayHotness: numberFromEnv("MIN_DISPLAY_HOTNESS", 55),
  minNotifyHotness: numberFromEnv("MIN_NOTIFY_HOTNESS", 80),
  minGithubStars: numberFromEnv("MIN_GITHUB_STARS", 100),
  minNotifyGithubStars: numberFromEnv("MIN_NOTIFY_GITHUB_STARS", 500),
  minHnPoints: numberFromEnv("MIN_HN_POINTS", 30),
  minHnComments: numberFromEnv("MIN_HN_COMMENTS", 10),
  maxItemAgeDays: numberFromEnv("MAX_ITEM_AGE_DAYS", 7),
  maxCreatorItemAgeDays: numberFromEnv("MAX_CREATOR_ITEM_AGE_DAYS", 30),
  maxBrandItemAgeDays: numberFromEnv("MAX_BRAND_ITEM_AGE_DAYS", 14),
  maxOfficialItemAgeDays: numberFromEnv("MAX_OFFICIAL_ITEM_AGE_DAYS", 30),
  dataDir: process.env.DATA_DIR ?? "data"
};
