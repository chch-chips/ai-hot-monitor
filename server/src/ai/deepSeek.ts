import https from "node:https";
import { z } from "zod";
import { config } from "../config";
import { logger } from "../logger";
import type { AiEvaluation, CandidateItem, MonitorKind } from "../types";
import { clamp } from "../utils";

const evaluationSchema = z.object({
  isRelevant: z.boolean(),
  isLikelyAuthentic: z.boolean(),
  confidence: z.number(),
  hotnessScore: z.number(),
  riskFlags: z.array(z.string()),
  summary: z.string(),
  evidence: z.array(z.string()),
  recommendedNotification: z.boolean()
});

const allowedRiskFlags = [
  "none",
  "misinformation",
  "misleading",
  "rumor",
  "unverified",
  "impersonation",
  "clickbait",
  "low_credibility",
  "spam",
  "off_topic",
  "low_importance",
  "low_heat",
  "low_github_signal",
  "old_news",
  "duplicate"
];

const fallbackEvaluation = (query: string, candidate: CandidateItem): AiEvaluation => {
  const text = `${candidate.title} ${candidate.excerpt ?? ""}`.toLowerCase();
  const relevant = query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .some((token) => text.includes(token));
  const officialBoost = candidate.sourceType === "official" ? 0.18 : 0;
  const codeBoost = candidate.sourceType === "code" ? 0.08 : 0;
  const confidence = clamp((relevant ? 0.55 : 0.25) + officialBoost + codeBoost, 0, 0.9);

  return {
    isRelevant: relevant,
    isLikelyAuthentic: candidate.sourceType !== "unknown",
    confidence,
    hotnessScore: Math.round(confidence * 100),
    riskFlags: config.deepSeekApiKey ? ["none"] : ["unverified"],
    summary: `${candidate.title}. ${candidate.excerpt ? candidate.excerpt.slice(0, 120) : "No summary available."}`,
    evidence: [`Source: ${candidate.source}`, `Matched query: ${query}`],
    recommendedNotification: relevant && confidence >= config.notifyConfidenceThreshold
  };
};

const jsonInstruction = {
  isRelevant: "boolean. True only if the candidate is genuinely about the monitored topic, not merely keyword stuffing.",
  isLikelyAuthentic: "boolean. False for fake, unverified, impersonation, rumor, or suspicious claims.",
  confidence: "number from 0 to 1.",
  hotnessScore: "number from 0 to 100. Score major official releases/news high; score small repos or weak discussions low.",
  riskFlags: `array of strings. Use only these values: ${allowedRiskFlags.join(", ")}. Use ["none"] only when no risk exists.`,
  summary: "short Chinese summary for a busy user.",
  evidence: "array of concise evidence strings, including source credibility and concrete signals.",
  recommendedNotification:
    "boolean. True only for major, credible, timely AI product/model/tool/news changes. False for low-heat repos, misleading, unverified, spam, clickbait, or off-topic items."
};

type EvaluationContext = {
  kind?: MonitorKind;
  canonicalName?: string;
  aliases?: string[];
};

function evaluationGoal(context?: EvaluationContext) {
  if (context?.kind === "creator") {
    return [
      "CRITICAL: You are evaluating a CREATOR monitor. The candidate must be CONTENT BY the creator, not merely content that mentions or references them.",
      "Check the candidate.author field carefully. If the author name does NOT match the monitored creator name (or their known aliases), this is almost certainly NOT their content — mark isRelevant=false.",
      "Common FALSE POSITIVE patterns to REJECT:",
      "- YouTube/social media videos that mention the creator in recommendations, sidebar, or description but are made by someone else",
      "- Articles that quote or cite the creator but are written by other people",
      "- Search results that match the creator's name in metadata tags but the actual content is unrelated",
      "ONLY accept when you are confident the content ORIGINATES from the creator themselves (their channel, their account, their repo, their interview).",
      "Genuine creator posts, videos, articles, repos, and talks may be surfaced even when they are not major AI industry news."
    ].join(" ");
  }
  if (context?.kind === "brand") {
    return [
      "Evaluate whether this candidate is a credible update, official mention, product change, market signal, or important discussion about the monitored brand/product.",
      "Reward official sources, exact brand matches, key people, product names, and high-signal ecosystem news.",
      "Reject generic keyword matches that only contain split words or unrelated navigation/tutorial noise."
    ].join(" ");
  }
  if (context?.kind === "project") {
    return [
      "Evaluate whether this candidate is a credible update about the monitored project, repository, release, ecosystem, issue, integration, or usage change.",
      "Reward official repos, releases, changelogs, and concrete technical updates."
    ].join(" ");
  }
  return "Evaluate whether this candidate deserves to appear in an AI hot-news monitor.";
}

export async function evaluateCandidate(query: string, candidate: CandidateItem, context?: EvaluationContext): Promise<AiEvaluation> {
  if (!config.deepSeekApiKey) {
    logger.warn("ai", "DEEPSEEK_API_KEY is missing; using local heuristic evaluation");
    return fallbackEvaluation(query, candidate);
  }

  let response: Response;

  try {
    logger.info("ai", `Calling DeepSeek model ${config.deepSeekModel} for "${candidate.title}"`);
    response = await postDeepSeek({
      model: config.deepSeekModel,
      messages: [
        {
          role: "system",
          content: [
            "You are a strict signal evaluator for a monitoring product.",
            "The product goal is to save user attention: only credible, timely, useful changes should be surfaced.",
            "Apply the monitored target kind carefully. Do not reward keyword stuffing, split-word matches, rumors, misleading claims, spam, or low-importance content.",
            "Return exactly one valid JSON object. Do not return Markdown."
          ].join(" ")
        },
        {
          role: "user",
          content: JSON.stringify(
            {
              task: evaluationGoal(context),
              outputJsonShape: jsonInstruction,
              monitoredTopic: query,
              targetKind: context?.kind ?? "topic",
              canonicalName: context?.canonicalName,
              aliases: context?.aliases ?? [],
              candidate
            },
            null,
            2
          )
        }
      ],
      temperature: 0.1,
      max_tokens: 900,
      response_format: {
        type: "json_object"
      }
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`DeepSeek network request failed: ${reason}. Check network, proxy, API key, or model ${config.deepSeekModel}.`);
  }

  if (!response.ok) {
    const body = await response.text();
    logger.warn("ai", `DeepSeek HTTP error ${response.status}`, body.slice(0, 300));
    throw new Error(`DeepSeek call failed: ${response.status} ${response.statusText} ${body.slice(0, 300)}`);
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
    error?: { message?: string };
  };

  if (data.error?.message) {
    throw new Error(`DeepSeek returned error: ${data.error.message}`);
  }

  const content = data.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("DeepSeek returned empty content");
  }

  logger.info("ai", "DeepSeek response received", { contentLength: content.length });
  const parsed = evaluationSchema.parse(JSON.parse(content));
  const riskFlags = parsed.riskFlags.filter((flag) => flag !== "none");
  return {
    ...parsed,
    confidence: clamp(parsed.confidence, 0, 1),
    hotnessScore: clamp(parsed.hotnessScore, 0, 100),
    riskFlags
  };
}

async function postDeepSeek(body: unknown): Promise<Response> {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        hostname: "api.deepseek.com",
        path: "/chat/completions",
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.deepSeekApiKey}`,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload)
        }
      },
      (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        incoming.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve(
            new Response(text, {
              status: incoming.statusCode ?? 500,
              statusText: incoming.statusMessage,
              headers: incoming.headers as HeadersInit
            })
          );
        });
      }
    );

    request.setTimeout(30_000, () => {
      request.destroy(new Error("DeepSeek request timed out"));
    });
    request.on("error", reject);
    request.write(payload);
    request.end();
  });
}
