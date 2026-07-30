import { evaluateCandidate } from "./ai/deepSeek";
import { publishEvent } from "./events/broker";
import { collectCandidates } from "./sources";
import { readCollection, writeCollection } from "./storage/jsonStore";
import type { CandidateItem, Hit, Hotspot, Keyword, PollingSettings, ScanDiagnostic, ScanResult, Scope, SourceFetchReport } from "./types";
import { config } from "./config";
import { createId, normalizeUrl, nowIso } from "./utils";
import { logger } from "./logger";
import { hitSurfaceBlockReason, notificationBlockReason, shouldNotifyHit, shouldSurfaceHit } from "./quality";
import {
  applyProfileToKeyword,
  discoverAccountsFromCandidates,
  enrichKeywordProfile,
  mergeAccounts,
  profileFromKeyword,
  profileIsFresh,
  type MonitorProfile
} from "./intelligence";

function isNotifiedHit(hit: Hit) {
  return shouldNotifyHit(hit);
}

function summarizeHitForLog(hit: Hit) {
  return {
    id: hit.id,
    query: hit.query,
    notified: hit.notified,
    candidate: {
      id: hit.candidate.id,
      source: hit.candidate.source,
      sourceType: hit.candidate.sourceType,
      title: hit.candidate.title,
      url: hit.candidate.url,
      author: hit.candidate.author,
      publishedAt: hit.candidate.publishedAt,
      metrics: hit.candidate.metrics
    },
    sourceEvidence: hit.candidate.sourceEvidence,
    evaluation: hit.evaluation
  };
}

async function saveHit(hit: Hit, scanId?: string) {
  const hits = await readCollection("hits");
  const existingIndex = hits.findIndex(
    (item) => item.candidate.url === hit.candidate.url && item.query.toLowerCase() === hit.query.toLowerCase()
  );

  if (existingIndex >= 0) {
    const previous = hits[existingIndex];
    const updated: Hit = {
      ...previous,
      candidate: hit.candidate,
      evaluation: hit.evaluation,
      createdAt: hit.createdAt,
      notified: previous.notified || hit.notified
    };
    const next = [updated, ...hits.filter((_, index) => index !== existingIndex)].slice(0, 500);
    await writeCollection("hits", next);
    logger.info("storage", `Updated existing hit "${hit.candidate.title}"`, {
      scanId,
      query: hit.query,
      confidence: hit.evaluation.confidence,
      hotnessScore: hit.evaluation.hotnessScore,
      notify: hit.evaluation.recommendedNotification,
      hit: summarizeHitForLog(updated)
    });
    return true;
  }

  await writeCollection("hits", [hit, ...hits].slice(0, 500));
  logger.info("storage", `Saved new hit "${hit.candidate.title}"`, {
    scanId,
    query: hit.query,
    confidence: hit.evaluation.confidence,
    hotnessScore: hit.evaluation.hotnessScore,
    notify: hit.evaluation.recommendedNotification,
    hit: summarizeHitForLog(hit)
  });
  if (hit.notified) {
    logger.info("notify", `Publishing notification event for "${hit.candidate.title}"`, {
      scanId,
      hit: summarizeHitForLog(hit)
    });
    await publishEvent({
      id: createId("evt"),
      type: "hit",
      title: `命中：${hit.query}`,
      message: hit.evaluation.summary,
      createdAt: nowIso(),
      payload: hit
    });
  }
  return true;
}

async function saveDiagnostic(diagnostic: ScanDiagnostic) {
  const diagnostics = await readCollection("diagnostics");
  await writeCollection("diagnostics", [diagnostic, ...diagnostics].slice(0, 120));
  logger.info("diagnostics", `Saved scan diagnostic for "${diagnostic.query}"`, {
    scanId: diagnostic.scanId,
    query: diagnostic.query,
    sourceCount: diagnostic.sources.length,
    candidateCount: diagnostic.candidateCount,
    evaluatedCount: diagnostic.evaluatedCount,
    savedHits: diagnostic.savedHits,
    filtered: diagnostic.filtered
  });
}

function incrementReason(reasons: Map<string, number>, reason: string) {
  reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
}

function reasonList(reasons: Map<string, number>) {
  return Array.from(reasons.entries())
    .map(([reason, count]) => ({ reason, count }))
    .sort((left, right) => right.count - left.count || left.reason.localeCompare(right.reason));
}

function attachSavedCountsToSources(sources: ScanDiagnostic["sources"], saved: Hit[]) {
  const savedCounts = new Map<string, number>();
  for (const hit of saved) {
    savedCounts.set(hit.candidate.source, (savedCounts.get(hit.candidate.source) ?? 0) + 1);
  }
  return sources.map((source) => ({
    ...source,
    savedCount: savedCounts.get(source.source) ?? 0
  }));
}

async function ensureKeywordProfile(keyword: Keyword) {
  if (profileIsFresh(keyword)) return profileFromKeyword(keyword);
  const profile = await enrichKeywordProfile({ text: keyword.text, requestedKind: keyword.kind });
  Object.assign(keyword, applyProfileToKeyword(keyword, profile));
  return profileFromKeyword(keyword);
}

function scanQueriesForProfile(keyword: Keyword, profile: MonitorProfile) {
  const seen = new Set<string>();
  const queries = [keyword.text, ...profile.expandedQueries.sort((a, b) => b.weight - a.weight).map((item) => item.text)]
    .map((query) => query.trim())
    .filter((query) => {
      const key = query.toLowerCase();
      if (!query || seen.has(key)) return false;
      if (isRiskyCreatorQuery(keyword.text, profile, query)) return false;
      seen.add(key);
      return true;
    });
  return queries.slice(0, Math.max(1, config.maxScanQueriesPerKeyword));
}

function isRiskyCreatorQuery(keywordText: string, profile: MonitorProfile, query: string) {
  if (profile.kind !== "creator") return false;
  if (query.trim().toLowerCase() === keywordText.trim().toLowerCase()) return false;
  const compact = query.replace(/\s+/g, "");
  const canonical = profile.canonicalName.replace(/\s+/g, "");
  if (compact.includes(canonical)) return false;
  if (/^[\u3400-\u9fff]{1,2}$/u.test(compact)) return true;
  return false;
}

function mergeCandidateResults(results: Array<{ candidates: CandidateItem[]; sourceReports: SourceFetchReport[]; warnings: string[] }>) {
  const seen = new Set<string>();
  const candidates: CandidateItem[] = [];
  const sourceReports: SourceFetchReport[] = [];
  const warnings: string[] = [];

  for (const result of results) {
    sourceReports.push(...result.sourceReports);
    warnings.push(...result.warnings);
  }

  for (let round = 0; candidates.length < config.maxCandidatesPerQuery; round += 1) {
    let addedThisRound = false;
    for (const result of results) {
      const candidate = result.candidates[round];
      if (!candidate) continue;
      const key = normalizeUrl(candidate.url);
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push(candidate);
      addedThisRound = true;
      if (candidates.length >= config.maxCandidatesPerQuery) break;
    }
    if (!addedThisRound) break;
  }

  return {
    candidates,
    sourceReports,
    warnings
  };
}

async function collectForKeyword(keyword: Keyword, profile: MonitorProfile, scanId: string) {
  const queries = scanQueriesForProfile(keyword, profile);
  const results = [];
  for (const query of queries) {
    logger.info("scanner", `Collecting expanded query "${query}" for "${keyword.text}"`, {
      scanId,
      keyword: keyword.text,
      query,
      kind: profile.kind
    });
    results.push(await collectCandidates(query, scanId, {
      targetKind: profile.kind,
      canonicalName: profile.canonicalName,
      aliases: profile.aliases
    }));
  }
  return mergeCandidateResults(results);
}

async function evaluateForQuery(
  query: string,
  candidates: CandidateItem[],
  link: Partial<Pick<Hit, "keywordId" | "scopeId">>,
  scanId?: string,
  profile?: MonitorProfile
) {
  const saved: Hit[] = [];
  const warnings: string[] = [];
  const filteredReasons = new Map<string, number>();
  let evaluatedCount = 0;

  const evaluationLimit = config.maxAiEvaluationsPerQuery;
  logger.info("scanner", `Evaluating ${Math.min(candidates.length, evaluationLimit)} candidates for "${query}"`, {
    scanId,
    query,
    candidateCount: candidates.length,
    evaluatedLimit: evaluationLimit
  });
  for (const candidate of candidates.slice(0, evaluationLimit)) {
    try {
      const evaluation = await evaluateCandidate(query, candidate, profile ? {
        kind: profile.kind,
        canonicalName: profile.canonicalName,
        aliases: profile.aliases
      } : undefined);
      evaluatedCount += 1;
      logger.info("ai", `Evaluated "${candidate.title}"`, {
        scanId,
        query,
        targetKind: profile?.kind,
        targetName: profile?.canonicalName,
        targetAliases: profile?.aliases,
        candidate,
        evaluation,
        relevant: evaluation.isRelevant,
        authentic: evaluation.isLikelyAuthentic,
        confidence: evaluation.confidence,
        hotnessScore: evaluation.hotnessScore,
        notify: evaluation.recommendedNotification
      });
      if (!evaluation.isRelevant && evaluation.confidence < 0.45) {
        incrementReason(filteredReasons, "AI marked not relevant with very low confidence");
        logger.info("quality", `Filtered candidate "${candidate.title}" before hit creation`, {
          scanId,
          query,
          reason: "AI marked not relevant with very low confidence",
          candidate,
          evaluation
        });
        continue;
      }
      const hit: Hit = {
        id: createId("hit", `${query}:${candidate.url}`),
        query,
        targetKind: profile?.kind,
        targetName: profile?.canonicalName,
        targetAliases: profile?.aliases,
        candidate,
        evaluation,
        createdAt: nowIso(),
        notified: false,
        ...link
      };
      hit.notified = isNotifiedHit(hit);
      const notifyBlock = notificationBlockReason(hit);
      logger.info("notify", `Notification decision for "${candidate.title}"`, {
        scanId,
        query,
        notified: hit.notified,
        reason: notifyBlock || "passed notification rules",
        hit: summarizeHitForLog(hit)
      });
      const blockReason = hitSurfaceBlockReason(hit);
      if (blockReason) {
        incrementReason(filteredReasons, blockReason);
        logger.info("quality", `Filtered candidate "${candidate.title}"`, {
          scanId,
          query,
          reason: blockReason,
          source: candidate.source,
          sourceType: candidate.sourceType,
          metrics: candidate.metrics,
          riskFlags: evaluation.riskFlags,
          confidence: evaluation.confidence,
          hotnessScore: evaluation.hotnessScore
        });
        continue;
      }
      if (await saveHit(hit, scanId)) saved.push(hit);
    } catch (error) {
      logger.warn("ai", `Evaluation failed for "${candidate.title}"`, {
        scanId,
        query,
        candidate,
        error: error instanceof Error ? error.message : error
      });
      warnings.push(`${candidate.source} / ${candidate.title}: ${error instanceof Error ? error.message : "AI 评估失败"}`);
    }
  }

  return { saved, warnings, evaluatedCount, filtered: reasonList(filteredReasons) };
}

export async function scanKeywords(keywordId?: string): Promise<ScanResult> {
  const scanId = createId("scan", `keywords:${keywordId ?? "all"}:${Date.now()}`);
  const keywords = await readCollection("keywords");
  const targets = keywords.filter((keyword) => keyword.status === "active" && (!keywordId || keyword.id === keywordId));
  const warnings: string[] = [];
  let scanned = 0;
  let savedHits = 0;

  logger.info("scanner", `Keyword scan started`, { scanId, targetCount: targets.length, keywordId, targets });
  for (const keyword of targets) {
    const startedAt = nowIso();
    const profile = await ensureKeywordProfile(keyword);
    const collected = await collectForKeyword(keyword, profile, scanId);
    const discoveredAccounts = discoverAccountsFromCandidates(collected.candidates, profile);
    if (discoveredAccounts.length) {
      keyword.discoveredAccounts = mergeAccounts(keyword.discoveredAccounts ?? [], discoveredAccounts);
      keyword.lastDiscoveredAt = nowIso();
      profile.discoveredAccounts = keyword.discoveredAccounts;
    }
    warnings.push(...collected.warnings);
    scanned += collected.candidates.length;
    const evaluated = await evaluateForQuery(keyword.text, collected.candidates, { keywordId: keyword.id }, scanId, profile);
    warnings.push(...evaluated.warnings);
    savedHits += evaluated.saved.length;
    keyword.lastScannedAt = nowIso();
    await saveDiagnostic({
      id: createId("diag", `${scanId}:${keyword.id}`),
      scanId,
      kind: "keywords",
      query: keyword.text,
      targetId: keyword.id,
      targetKind: profile.kind,
      expandedQueries: profile.expandedQueries,
      discoveredAccounts: keyword.discoveredAccounts ?? profile.discoveredAccounts,
      startedAt,
      finishedAt: nowIso(),
      candidateCount: collected.candidates.length,
      evaluatedCount: evaluated.evaluatedCount,
      savedHits: evaluated.saved.length,
      warnings: [...collected.warnings, ...evaluated.warnings],
      sources: attachSavedCountsToSources(collected.sourceReports, evaluated.saved),
      filtered: evaluated.filtered
    });
  }

  await writeCollection("keywords", keywords);
  await publishEvent({
    id: createId("evt"),
    type: "scan",
    title: "关键词扫描完成",
    message: `扫描 ${targets.length} 个关键词，新增 ${savedHits} 条命中`,
    createdAt: nowIso(),
    payload: { scanned, savedHits, warnings }
  });
  logger.info("scanner", `Keyword scan finished`, { scanId, scanned, savedHits, warnings: warnings.length, warningMessages: warnings });
  return { scanned, savedHits, warnings };
}

function buildHotspot(scope: Scope, hits: Hit[]): Hotspot | null {
  const qualified = hits
    .filter((hit) => hit.scopeId === scope.id)
    .filter((hit) => shouldSurfaceHit(hit))
    .sort((a, b) => b.evaluation.hotnessScore - a.evaluation.hotnessScore)
    .slice(0, 5);

  if (qualified.length === 0) return null;
  const top = qualified[0];
  const score = Math.round(
    qualified.reduce((sum, hit) => sum + hit.evaluation.hotnessScore, 0) / qualified.length
  );

  return {
    id: createId("hot", `${scope.id}:${top.candidate.url}:${Date.now()}`),
    scopeId: scope.id,
    scope: scope.text,
    title: top.candidate.title,
    summary: qualified.map((hit) => hit.evaluation.summary).join(" / ").slice(0, 260),
    score,
    sources: qualified.map((hit) => hit.candidate),
    riskFlags: Array.from(new Set(qualified.flatMap((hit) => hit.evaluation.riskFlags))).slice(0, 8),
    createdAt: nowIso()
  };
}

export async function scanScopes(scopeId?: string): Promise<ScanResult> {
  const scanId = createId("scan", `scopes:${scopeId ?? "all"}:${Date.now()}`);
  const scopes = await readCollection("scopes");
  const targets = scopes.filter((scope) => scope.status === "active" && (!scopeId || scope.id === scopeId));
  const warnings: string[] = [];
  let scanned = 0;
  let savedHits = 0;

  logger.info("scanner", `Scope scan started`, { scanId, targetCount: targets.length, scopeId, targets });
  for (const scope of targets) {
    const startedAt = nowIso();
    const collected = await collectCandidates(scope.text, scanId);
    warnings.push(...collected.warnings);
    scanned += collected.candidates.length;
    const evaluated = await evaluateForQuery(scope.text, collected.candidates, { scopeId: scope.id }, scanId);
    warnings.push(...evaluated.warnings);
    savedHits += evaluated.saved.length;
    scope.lastScannedAt = nowIso();
    await saveDiagnostic({
      id: createId("diag", `${scanId}:${scope.id}`),
      scanId,
      kind: "scopes",
      query: scope.text,
      targetId: scope.id,
      startedAt,
      finishedAt: nowIso(),
      candidateCount: collected.candidates.length,
      evaluatedCount: evaluated.evaluatedCount,
      savedHits: evaluated.saved.length,
      warnings: [...collected.warnings, ...evaluated.warnings],
      sources: attachSavedCountsToSources(collected.sourceReports, evaluated.saved),
      filtered: evaluated.filtered
    });

    const allHits = await readCollection("hits");
    const hotspot = buildHotspot(scope, allHits);
    if (hotspot) {
      const hotspots = await readCollection("hotspots");
      await writeCollection("hotspots", [hotspot, ...hotspots].slice(0, 200));
      logger.info("storage", `Saved hotspot "${hotspot.title}"`, { scanId, hotspot });
      await publishEvent({
        id: createId("evt"),
        type: "hotspot",
        title: `热点：${scope.text}`,
        message: hotspot.summary,
        createdAt: nowIso(),
        payload: hotspot
      });
    }
  }

  await writeCollection("scopes", scopes);
  await publishEvent({
    id: createId("evt"),
    type: "scan",
    title: "热点范围扫描完成",
    message: `扫描 ${targets.length} 个范围，新增 ${savedHits} 条候选命中`,
    createdAt: nowIso(),
    payload: { scanned, savedHits, warnings }
  });
  logger.info("scanner", `Scope scan finished`, { scanId, scanned, savedHits, warnings: warnings.length, warningMessages: warnings });
  return { scanned, savedHits, warnings };
}

let keywordTimer: NodeJS.Timeout | undefined;
let scopeTimer: NodeJS.Timeout | undefined;

function defaultPollingSettings(): PollingSettings {
  return {
    enabled: true,
    keywordMinutes: config.keywordPollMinutes,
    scopeMinutes: config.scopePollMinutes,
    updatedAt: nowIso()
  };
}

export async function getPollingSettings(): Promise<PollingSettings> {
  const stored = await readCollection("polling");
  return {
    ...defaultPollingSettings(),
    ...stored
  };
}

export async function updatePollingSettings(input: Partial<PollingSettings>): Promise<PollingSettings> {
  const current = await getPollingSettings();
  const next: PollingSettings = {
    enabled: typeof input.enabled === "boolean" ? input.enabled : current.enabled,
    keywordMinutes: normalizeMinutes(input.keywordMinutes, current.keywordMinutes),
    scopeMinutes: normalizeMinutes(input.scopeMinutes, current.scopeMinutes),
    updatedAt: nowIso()
  };
  await writeCollection("polling", next);
  await restartScheduler();
  await publishEvent({
    id: createId("evt"),
    type: "scan",
    title: "轮询设置已更新",
    message: next.enabled
      ? `关键词 ${next.keywordMinutes} 分钟，热点 ${next.scopeMinutes} 分钟`
      : "定时轮询已关闭",
    createdAt: nowIso(),
    payload: next
  });
  return next;
}

export async function startScheduler() {
  await restartScheduler();
}

async function restartScheduler() {
  if (keywordTimer) clearInterval(keywordTimer);
  if (scopeTimer) clearInterval(scopeTimer);
  keywordTimer = undefined;
  scopeTimer = undefined;

  const settings = await getPollingSettings();
  if (!settings.enabled) {
    logger.info("scheduler", "Polling scheduler disabled", settings);
    return;
  }

  logger.info("scheduler", "Polling scheduler enabled", settings);
  keywordTimer = setInterval(() => {
    void scanKeywords().catch((error) => {
      void publishEvent({
        id: createId("evt"),
        type: "warning",
        title: "关键词定时扫描失败",
        message: error instanceof Error ? error.message : "未知错误",
        createdAt: nowIso()
      });
    });
  }, settings.keywordMinutes * 60 * 1000);

  scopeTimer = setInterval(() => {
    void scanScopes().catch((error) => {
      void publishEvent({
        id: createId("evt"),
        type: "warning",
        title: "热点定时扫描失败",
        message: error instanceof Error ? error.message : "未知错误",
        createdAt: nowIso()
      });
    });
  }, settings.scopeMinutes * 60 * 1000);
}

function normalizeMinutes(value: unknown, fallback: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(1440, Math.round(parsed)));
}
