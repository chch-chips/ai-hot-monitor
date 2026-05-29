import { config } from "./config";
import type { CandidateItem, Hit } from "./types";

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

export function candidateQualityBlockReason(candidate: CandidateItem) {
  const ageReason = ageBlockReason(candidate);
  if (ageReason) return ageReason;

  if (candidate.sourceType === "code") {
    const stars = candidate.metrics?.stars ?? 0;
    if (!isOfficialGithubCandidate(candidate) && stars < config.minGithubStars) {
      return `GitHub stars ${stars} < ${config.minGithubStars}`;
    }
    if (!candidate.excerpt?.trim() && !isOfficialGithubCandidate(candidate)) {
      return "GitHub repository has no description";
    }
  }

  if (candidate.sourceType === "community") {
    const points = candidate.metrics?.hnPoints ?? 0;
    const comments = candidate.metrics?.hnComments ?? 0;
    if (points < config.minHnPoints && comments < config.minHnComments) {
      return `HN heat too low: ${points} points, ${comments} comments`;
    }
  }

  return "";
}

export function hitSurfaceBlockReason(hit: Hit) {
  const qualityReason = candidateQualityBlockReason(hit.candidate);
  if (qualityReason) return qualityReason;
  if (!hit.evaluation.isRelevant) return "AI marked not relevant";
  if (!hit.evaluation.isLikelyAuthentic) return "AI marked not authentic";
  if (hasBlockingRisk(hit.evaluation.riskFlags)) return `Blocking risk: ${hit.evaluation.riskFlags.join(", ")}`;
  if (hit.evaluation.confidence < config.minDisplayConfidence) {
    return `Confidence ${hit.evaluation.confidence} < ${config.minDisplayConfidence}`;
  }
  if (hit.evaluation.hotnessScore < config.minDisplayHotness) {
    return `Hotness ${hit.evaluation.hotnessScore} < ${config.minDisplayHotness}`;
  }
  return "";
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

function ageBlockReason(candidate: CandidateItem) {
  const timestamp = candidate.publishedAt ?? candidate.fetchedAt;
  const itemTime = Date.parse(timestamp);
  if (!Number.isFinite(itemTime)) return "";

  const ageDays = (Date.now() - itemTime) / (24 * 60 * 60 * 1000);
  const maxAge = candidate.sourceType === "official" ? config.maxOfficialItemAgeDays : config.maxItemAgeDays;
  if (ageDays > maxAge) {
    return `Item age ${ageDays.toFixed(1)}d > ${maxAge}d`;
  }
  return "";
}

function isOfficialGithubCandidate(candidate: CandidateItem) {
  if (candidate.source !== "GitHub Search") return false;
  const match = candidate.url.match(/github\.com\/([^/]+)/i);
  const owner = match?.[1]?.toLowerCase();
  return Boolean(owner && officialGithubOwners.has(owner));
}
