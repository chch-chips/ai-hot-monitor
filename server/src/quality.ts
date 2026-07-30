import { config } from "./config";
import type { CandidateItem, Hit, MonitorKind } from "./types";

const blockingRiskTokens = [
  "misleading",
  "misinformation",
  "fake",
  "false",
  "fabricated",
  "rumor",
  "rumour",
  "unverified",
  "impersonation",
  "clickbait",
  "low_credibility",
  "low credibility",
  "off_topic",
  "off topic",
  "scam",
  "spam",
  "low_importance",
  "low importance",
  "low_heat",
  "low heat",
  "low_github_signal",
  "low github signal",
  "old_news",
  "old news",
  "误导",
  "虚假",
  "假消息",
  "谣言",
  "未证实",
  "冒充",
  "标题党",
  "低可信",
  "诈骗",
  "垃圾",
  "无关"
];

const officialGithubOwners = new Set([
  "openai",
  "anthropic-ai",
  "anthropics",
  "google",
  "google-gemini",
  "google-deepmind",
  "deepseek-ai",
  "huggingface",
  "meta-llama",
  "microsoft",
  "nvidia",
  "ascend"
]);

export function hasBlockingRisk(riskFlags: string[]) {
  return riskFlags.some((flag) => {
    const normalized = flag.toLowerCase().trim();
    return blockingRiskTokens.some((token) => normalized.includes(token));
  });
}

export function candidateQualityBlockReason(candidate: CandidateItem, kind: MonitorKind = "topic") {
  const ageReason = ageBlockReason(candidate, kind);
  if (ageReason) return ageReason;

  if (candidate.sourceType === "code") {
    if (candidate.source === "GitHub Search" && !["github_new_repo", "github_release"].includes(candidate.eventType ?? "")) {
      return "GitHub repo update is not news";
    }
    const stars = candidate.metrics?.stars ?? 0;
    if (!isOfficialGithubCandidate(candidate) && stars < config.minGithubStars) {
      return `GitHub stars ${stars} < ${config.minGithubStars}`;
    }
    if (!candidate.excerpt?.trim() && !isOfficialGithubCandidate(candidate)) {
      return "GitHub repository has no description";
    }
  }

  if (candidate.source === "Hacker News") {
    const points = candidate.metrics?.hnPoints ?? 0;
    const comments = candidate.metrics?.hnComments ?? 0;
    if (points < config.minHnPoints && comments < config.minHnComments) {
      return `HN heat too low: ${points} points, ${comments} comments`;
    }
  }

  return "";
}

export function hitSurfaceBlockReason(hit: Hit) {
  const qualityReason = candidateQualityBlockReason(hit.candidate, hit.targetKind ?? "topic");
  if (qualityReason) return qualityReason;
  const targetReason = targetMatchBlockReason(hit);
  if (targetReason) return targetReason;
  if (!hit.evaluation.isRelevant) return "AI marked not relevant";
  if (!hit.evaluation.isLikelyAuthentic) return "AI marked not authentic";
  if (hasBlockingRisk(hit.evaluation.riskFlags)) return `Blocking risk: ${hit.evaluation.riskFlags.join(", ")}`;
  const minConfidence = displayConfidenceForKind(hit.targetKind ?? "topic");
  if (hit.evaluation.confidence < minConfidence) {
    return `Confidence ${hit.evaluation.confidence} < ${minConfidence}`;
  }
  const minHotness = displayHotnessForKind(hit.targetKind ?? "topic");
  if (hit.evaluation.hotnessScore < minHotness) {
    return `Hotness ${hit.evaluation.hotnessScore} < ${minHotness}`;
  }
  return "";
}

function targetMatchBlockReason(hit: Hit) {
  if (hit.targetKind !== "brand") return "";
  const targetTerms = [hit.targetName, ...(hit.targetAliases ?? [])]
    .filter((term): term is string => Boolean(term && term.trim().length >= 2))
    .map((term) => term.toLowerCase().replace(/\s+/g, ""));
  if (targetTerms.length === 0) return "";
  const text = `${hit.candidate.title} ${hit.candidate.excerpt ?? ""} ${hit.candidate.author ?? ""} ${hit.candidate.url}`
    .toLowerCase()
    .replace(/\s+/g, "");
  if (targetTerms.some((term) => text.includes(term))) return "";
  return `Brand exact match missing: ${hit.targetName ?? hit.query}`;
}

export function shouldSurfaceHit(hit: Hit) {
  return hitSurfaceBlockReason(hit) === "";
}

export function shouldNotifyHit(hit: Hit) {
  return notificationBlockReason(hit) === "";
}

export function notificationBlockReason(hit: Hit) {
  const surfaceReason = hitSurfaceBlockReason(hit);
  if (surfaceReason) return `Not surfaced: ${surfaceReason}`;

  if (hit.candidate.sourceType === "code" && !isOfficialGithubCandidate(hit.candidate)) {
    const stars = hit.candidate.metrics?.stars ?? 0;
    if (stars < config.minNotifyGithubStars) return `GitHub notify stars ${stars} < ${config.minNotifyGithubStars}`;
  }

  if (hit.candidate.sourceType === "paper" && hit.evaluation.hotnessScore < 90) {
    return `Paper hotness ${hit.evaluation.hotnessScore} < 90`;
  }

  if (!hit.evaluation.recommendedNotification) return "AI did not recommend notification";
  if (hit.evaluation.confidence < config.notifyConfidenceThreshold) {
    return `Notify confidence ${hit.evaluation.confidence} < ${config.notifyConfidenceThreshold}`;
  }
  if (hit.evaluation.hotnessScore < config.minNotifyHotness) {
    return `Notify hotness ${hit.evaluation.hotnessScore} < ${config.minNotifyHotness}`;
  }
  return "";
}

function ageBlockReason(candidate: CandidateItem, kind: MonitorKind) {
  const timestamp = candidate.publishedAt ?? candidate.fetchedAt;
  const itemTime = Date.parse(timestamp);
  if (!Number.isFinite(itemTime)) return "";

  const ageDays = (Date.now() - itemTime) / (24 * 60 * 60 * 1000);
  const maxAge =
    candidate.sourceType === "official"
      ? config.maxOfficialItemAgeDays
      : kind === "creator"
        ? config.maxCreatorItemAgeDays
        : kind === "brand" || kind === "project"
          ? config.maxBrandItemAgeDays
          : config.maxItemAgeDays;
  if (ageDays > maxAge) {
    return `Item age ${ageDays.toFixed(1)}d > ${maxAge}d`;
  }
  return "";
}

function displayConfidenceForKind(kind: MonitorKind) {
  if (kind === "creator") return Math.min(config.minDisplayConfidence, 0.62);
  if (kind === "brand" || kind === "project") return Math.min(config.minDisplayConfidence, 0.65);
  return config.minDisplayConfidence;
}

function displayHotnessForKind(kind: MonitorKind) {
  if (kind === "creator") return Math.min(config.minDisplayHotness, 35);
  if (kind === "brand" || kind === "project") return Math.min(config.minDisplayHotness, 50);
  return config.minDisplayHotness;
}

function isOfficialGithubCandidate(candidate: CandidateItem) {
  if (!candidate.source.startsWith("GitHub")) return false;
  const match = candidate.url.match(/github\.com\/([^/]+)/i);
  const owner = match?.[1]?.toLowerCase();
  return Boolean(owner && officialGithubOwners.has(owner));
}
