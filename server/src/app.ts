import express from "express";
import path from "node:path";
import { config } from "./config";
import { addClient, publishEvent } from "./events/broker";
import { logger, maskSecret } from "./logger";
import { shouldSurfaceHit } from "./quality";
import { getPollingSettings, scanKeywords, scanScopes, startScheduler, updatePollingSettings } from "./scanner";
import { readCollection, writeCollection } from "./storage/jsonStore";
import type { Keyword, MonitorKind, Scope } from "./types";
import { applyProfileToKeyword, enrichKeywordProfile } from "./intelligence";
import { createId, nowIso } from "./utils";

const app = express();

app.use(express.json({ limit: "1mb" }));

app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "http://127.0.0.1:5173");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
});

app.get("/api/health", async (_req, res) => {
  const polling = await getPollingSettings();
  res.json({
    ok: true,
    aiProvider: "deepseek",
    aiConfigured: Boolean(config.deepSeekApiKey),
    model: config.deepSeekModel,
    keywordPollMinutes: polling.keywordMinutes,
    scopePollMinutes: polling.scopeMinutes,
    polling
  });
});

app.get("/api/settings/polling", async (_req, res) => {
  res.json(await getPollingSettings());
});

app.put("/api/settings/polling", async (req, res) => {
  res.json(
    await updatePollingSettings({
      enabled: typeof req.body?.enabled === "boolean" ? req.body.enabled : undefined,
      keywordMinutes: req.body?.keywordMinutes,
      scopeMinutes: req.body?.scopeMinutes
    })
  );
});

app.get("/api/keywords", async (_req, res) => {
  res.json(await readCollection("keywords"));
});

app.post("/api/keywords", async (req, res) => {
  const text = String(req.body?.text ?? "").trim();
  if (!text) {
    res.status(400).json({ error: "关键词不能为空" });
    return;
  }
  const requestedKind = normalizeMonitorKind(req.body?.kind);
  const keywords = await readCollection("keywords");
  const existing = keywords.find((item) => item.text.toLowerCase() === text.toLowerCase());
  if (existing) {
    res.status(200).json(existing);
    return;
  }
  const profile = await enrichKeywordProfile({ text, requestedKind });
  const keyword: Keyword = {
    id: createId("kw", text),
    text,
    note: typeof req.body?.note === "string" ? req.body.note : undefined,
    status: "active",
    createdAt: nowIso()
  };
  const enriched = applyProfileToKeyword(keyword, profile);
  await writeCollection("keywords", [enriched, ...keywords]);
  res.status(201).json(enriched);
});

app.put("/api/keywords/:id", async (req, res) => {
  const keywords = await readCollection("keywords");
  const index = keywords.findIndex((keyword) => keyword.id === req.params.id);
  if (index < 0) {
    res.status(404).json({ error: "关键词不存在" });
    return;
  }
  const current = keywords[index];
  const auto = req.body?.kind === "auto";
  const requestedKind = auto ? undefined : normalizeMonitorKind(req.body?.kind);
  const profile = await enrichKeywordProfile({
    text: current.text,
    requestedKind: auto ? undefined : requestedKind ?? current.kind
  });
  const updated = applyProfileToKeyword({ ...current, kind: auto ? undefined : requestedKind ?? current.kind }, profile);
  const next = [...keywords];
  next[index] = updated;
  await writeCollection("keywords", next);
  res.json(updated);
});

app.delete("/api/keywords/:id", async (req, res) => {
  const keywords = await readCollection("keywords");
  await writeCollection(
    "keywords",
    keywords.filter((keyword) => keyword.id !== req.params.id)
  );
  res.json({ ok: true });
});

app.get("/api/scopes", async (_req, res) => {
  res.json(await readCollection("scopes"));
});

app.post("/api/scopes", async (req, res) => {
  const text = String(req.body?.text ?? "").trim();
  if (!text) {
    res.status(400).json({ error: "热点范围不能为空" });
    return;
  }
  const scopes = await readCollection("scopes");
  const scope: Scope = {
    id: createId("scope", text),
    text,
    note: typeof req.body?.note === "string" ? req.body.note : undefined,
    status: "active",
    createdAt: nowIso()
  };
  if (!scopes.some((item) => item.text.toLowerCase() === text.toLowerCase())) {
    await writeCollection("scopes", [scope, ...scopes]);
  }
  res.status(201).json(scope);
});

app.delete("/api/scopes/:id", async (req, res) => {
  const scopes = await readCollection("scopes");
  await writeCollection(
    "scopes",
    scopes.filter((scope) => scope.id !== req.params.id)
  );
  res.json({ ok: true });
});

app.post("/api/scan/keywords", async (req, res) => {
  try {
    res.json(await scanKeywords(typeof req.body?.id === "string" ? req.body.id : undefined));
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "关键词扫描失败" });
  }
});

app.post("/api/scan/scopes", async (req, res) => {
  try {
    res.json(await scanScopes(typeof req.body?.id === "string" ? req.body.id : undefined));
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "热点扫描失败" });
  }
});

app.get("/api/hits", async (_req, res) => {
  const hits = await readCollection("hits");
  res.json(hits.filter((hit) => shouldSurfaceHit(hit)));
});

app.get("/api/hotspots", async (_req, res) => {
  res.json(await readCollection("hotspots"));
});

app.get("/api/events", async (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();
  const remove = addClient(res);
  req.on("close", remove);
});

app.get("/api/events/history", async (_req, res) => {
  res.json(await readCollection("events"));
});

app.get("/api/diagnostics/scans", async (_req, res) => {
  const diagnostics = await readCollection("diagnostics");
  res.json(diagnostics.slice(0, 30));
});

const dist = path.join(process.cwd(), "dist");
app.use(express.static(dist));
app.use((_req, res) => {
  res.sendFile(path.join(dist, "index.html"));
});

app.listen(config.port, () => {
  void startScheduler();
  void publishEvent({
    id: createId("evt"),
    type: "scan",
    title: "服务已启动",
    message: `AI 热点监控服务运行在 ${config.port}`,
    createdAt: nowIso()
  });
  logger.info("server", `AI Hot Monitor API listening on http://127.0.0.1:${config.port}`);
  logger.info("config", "AI provider loaded", {
    provider: "deepseek",
    model: config.deepSeekModel,
    apiKey: maskSecret(config.deepSeekApiKey),
    firecrawlApiKey: maskSecret(config.firecrawlApiKey),
    keywordPollMinutes: config.keywordPollMinutes,
    scopePollMinutes: config.scopePollMinutes
  });
});

function normalizeMonitorKind(value: unknown): MonitorKind | undefined {
  return value === "topic" || value === "creator" || value === "brand" || value === "project" ? value : undefined;
}
