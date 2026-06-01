export type MonitorStatus = "active" | "paused";

export type Keyword = {
  id: string;
  text: string;
  note?: string;
  status: MonitorStatus;
  createdAt: string;
  lastScannedAt?: string;
};

export type Scope = {
  id: string;
  text: string;
  note?: string;
  status: MonitorStatus;
  createdAt: string;
  lastScannedAt?: string;
};

export type CandidateEvidence = {
  source: string;
  sourceType: string;
  title: string;
  url: string;
  excerpt?: string;
  author?: string;
  publishedAt?: string;
  fetchedAt: string;
  metrics?: {
    stars?: number;
    forks?: number;
    hnPoints?: number;
    hnComments?: number;
  };
};

export type CandidateItem = CandidateEvidence & {
  id: string;
  sourceEvidence?: CandidateEvidence[];
};

export type AiEvaluation = {
  isRelevant: boolean;
  isLikelyAuthentic: boolean;
  confidence: number;
  hotnessScore: number;
  riskFlags: string[];
  summary: string;
  evidence: string[];
  recommendedNotification: boolean;
};

export type Hit = {
  id: string;
  keywordId?: string;
  scopeId?: string;
  query: string;
  candidate: CandidateItem;
  evaluation: AiEvaluation;
  createdAt: string;
  notified: boolean;
};

export type Hotspot = {
  id: string;
  scopeId: string;
  scope: string;
  title: string;
  summary: string;
  score: number;
  sources: CandidateItem[];
  riskFlags: string[];
  createdAt: string;
};

export type MonitorEvent = {
  id: string;
  type: "hit" | "hotspot" | "warning" | "scan";
  title: string;
  message: string;
  createdAt: string;
  payload?: unknown;
};

export type PollingSettings = {
  enabled: boolean;
  keywordMinutes: number;
  scopeMinutes: number;
  updatedAt: string;
};

export type SourceFetchReport = {
  source: string;
  sourceType?: string;
  query: string;
  status: "ok" | "failed" | "skipped";
  request?: string;
  searchQuery?: string;
  fetchedCount: number;
  returnedCount: number;
  markdownLength?: number;
  htmlLength?: number;
  linksCount?: number;
  error?: string;
  candidates?: CandidateItem[];
  selectedForEvaluationCount?: number;
  skippedByEvaluationLimit?: number;
  skippedByCandidateLimit?: number;
  savedCount?: number;
};

export type ScanDiagnostic = {
  id: string;
  scanId: string;
  kind: "keywords" | "scopes";
  query: string;
  targetId?: string;
  startedAt: string;
  finishedAt: string;
  candidateCount: number;
  evaluatedCount: number;
  savedHits: number;
  warnings: string[];
  sources: SourceFetchReport[];
  filtered: Array<{
    reason: string;
    count: number;
  }>;
};

export type Health = {
  ok: boolean;
  aiProvider: string;
  aiConfigured: boolean;
  model: string;
  keywordPollMinutes: number;
  scopePollMinutes: number;
  polling: PollingSettings;
};
