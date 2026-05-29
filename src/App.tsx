import {
  Activity,
  Bell,
  BellRing,
  CircleAlert,
  ExternalLink,
  Flame,
  Loader2,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Telescope,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Zap
} from "lucide-react";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { api } from "./lib/api";
import type { Health, Hit, Hotspot, Keyword, MonitorEvent, ScanDiagnostic, Scope } from "./types";

type NoticeState = NotificationPermission | "unsupported";

const dateTime = (value?: string) => (value ? new Date(value).toLocaleString("zh-CN") : "尚未扫描");

function evidenceMetricText(metrics?: Hit["candidate"]["metrics"]) {
  if (!metrics) return "";
  const parts = [
    typeof metrics.hnPoints === "number" ? `${metrics.hnPoints} points` : "",
    typeof metrics.hnComments === "number" ? `${metrics.hnComments} comments` : "",
    typeof metrics.stars === "number" ? `${metrics.stars} stars` : "",
    typeof metrics.forks === "number" ? `${metrics.forks} forks` : ""
  ].filter(Boolean);
  return parts.join(" / ");
}

function scoreTone(score: number) {
  if (score >= 80) return "hot";
  if (score >= 60) return "warm";
  return "cool";
}

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [keywords, setKeywords] = useState<Keyword[]>([]);
  const [scopes, setScopes] = useState<Scope[]>([]);
  const [hits, setHits] = useState<Hit[]>([]);
  const [hotspots, setHotspots] = useState<Hotspot[]>([]);
  const [events, setEvents] = useState<MonitorEvent[]>([]);
  const [diagnostics, setDiagnostics] = useState<ScanDiagnostic[]>([]);
  const [selectedHitId, setSelectedHitId] = useState<string | null>(null);
  const [keywordText, setKeywordText] = useState("");
  const [scopeText, setScopeText] = useState("");
  const [showPolling, setShowPolling] = useState(false);
  const [pollingEnabled, setPollingEnabled] = useState(true);
  const [keywordMinutes, setKeywordMinutes] = useState(5);
  const [scopeMinutes, setScopeMinutes] = useState(30);
  const [pollingSaving, setPollingSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<NoticeState>(() =>
    "Notification" in window ? Notification.permission : "unsupported"
  );

  const refresh = useCallback(async () => {
    const [nextHealth, nextKeywords, nextScopes, nextHits, nextHotspots, nextEvents, nextDiagnostics] = await Promise.all([
      api.health(),
      api.keywords(),
      api.scopes(),
      api.hits(),
      api.hotspots(),
      api.events(),
      api.diagnostics()
    ]);
    setHealth(nextHealth);
    setKeywords(nextKeywords);
    setScopes(nextScopes);
    setHits(nextHits);
    setHotspots(nextHotspots);
    setEvents(nextEvents);
    setDiagnostics(nextDiagnostics);
    setPollingEnabled(nextHealth.polling.enabled);
    setKeywordMinutes(nextHealth.polling.keywordMinutes);
    setScopeMinutes(nextHealth.polling.scopeMinutes);
    setSelectedHitId((current) => current ?? nextHits[0]?.id ?? null);
  }, []);

  useEffect(() => {
    void refresh().catch((err) => setError(err instanceof Error ? err.message : "加载失败"));
  }, [refresh]);

  useEffect(() => {
    const source = new EventSource("/api/events");
    const onEvent = (event: MessageEvent<string>) => {
      const parsed = JSON.parse(event.data) as MonitorEvent;
      setEvents((current) => [parsed, ...current].slice(0, 80));
      if (parsed.type === "hit" || parsed.type === "hotspot") {
        void refresh();
      }
      if (parsed.type === "hit" && notice === "granted") {
        new Notification(parsed.title, { body: parsed.message });
      }
    };
    source.addEventListener("hit", onEvent);
    source.addEventListener("hotspot", onEvent);
    source.addEventListener("warning", onEvent);
    source.addEventListener("scan", onEvent);
    return () => source.close();
  }, [notice, refresh]);

  const selectedHit = useMemo(
    () => hits.find((hit) => hit.id === selectedHitId) ?? hits[0],
    [hits, selectedHitId]
  );

  const submitKeyword = async (event: FormEvent) => {
    event.preventDefault();
    if (!keywordText.trim()) return;
    setError("");
    const keyword = await api.addKeyword(keywordText.trim());
    setKeywords((current) => [keyword, ...current.filter((item) => item.id !== keyword.id)]);
    setKeywordText("");
  };

  const submitScope = async (event: FormEvent) => {
    event.preventDefault();
    if (!scopeText.trim()) return;
    setError("");
    const scope = await api.addScope(scopeText.trim());
    setScopes((current) => [scope, ...current.filter((item) => item.id !== scope.id)]);
    setScopeText("");
  };

  const runScan = async (type: "keywords" | "scopes") => {
    setLoading(true);
    setError("");
    try {
      const result = type === "keywords" ? await api.scanKeywords() : await api.scanScopes();
      await refresh();
      if (result.warnings.length) {
        setError(result.warnings.slice(0, 2).join("；"));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "扫描失败");
    } finally {
      setLoading(false);
    }
  };

  const requestNotice = async () => {
    if (!("Notification" in window)) {
      setNotice("unsupported");
      return;
    }
    const permission = await Notification.requestPermission();
    setNotice(permission);
  };

  const savePolling = async () => {
    setPollingSaving(true);
    setError("");
    try {
      const next = await api.updatePollingSettings({
        enabled: pollingEnabled,
        keywordMinutes,
        scopeMinutes
      });
      setPollingEnabled(next.enabled);
      setKeywordMinutes(next.keywordMinutes);
      setScopeMinutes(next.scopeMinutes);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "轮询设置保存失败");
    } finally {
      setPollingSaving(false);
    }
  };

  return (
    <main className="shell">
      <section className="topbar" aria-label="系统状态">
        <div>
          <p className="eyebrow">AI Hot Monitor</p>
          <h1>热点信号监控室</h1>
        </div>
        <div className="status-strip">
          <span className={health?.aiConfigured ? "pill ok" : "pill warn"}>
            {health?.aiConfigured ? <ShieldCheck size={16} /> : <CircleAlert size={16} />}
            {health?.aiConfigured ? "DeepSeek 已接入" : "未配置 Key"}
          </span>
          <span className="pill">
            <Activity size={16} />
            {health
              ? health.polling.enabled
                ? `${health.keywordPollMinutes}/${health.scopePollMinutes} 分钟轮询`
                : "轮询已关闭"
              : "加载中"}
          </span>
          <button className="icon-button" onClick={() => setShowPolling((value) => !value)} aria-label="调整定时轮询">
            <SlidersHorizontal size={18} />
          </button>
          <button className="icon-button" onClick={requestNotice} aria-label="请求浏览器通知权限">
            {notice === "granted" ? <BellRing size={18} /> : <Bell size={18} />}
          </button>
        </div>
      </section>

      {error && (
        <div className="notice" role="alert">
          <CircleAlert size={18} />
          <span>{error}</span>
        </div>
      )}

      <section className="workspace">
        <aside className="control-panel" aria-label="监控配置">
          <div className="panel-header">
            <Search size={19} />
            <h2>监控输入</h2>
          </div>

          <form onSubmit={submitKeyword} className="input-row">
            <label htmlFor="keyword">关键词</label>
            <div className="input-action">
              <input
                id="keyword"
                value={keywordText}
                onChange={(event) => setKeywordText(event.target.value)}
                placeholder="OpenAI 模型更新"
              />
              <button aria-label="添加关键词">
                <Plus size={18} />
              </button>
            </div>
          </form>

          <div className="chips">
            {keywords.map((keyword) => (
              <span className="chip" key={keyword.id}>
                <span>
                  {keyword.text}
                  <small>{dateTime(keyword.lastScannedAt)}</small>
                </span>
                <button
                  aria-label={`删除关键词 ${keyword.text}`}
                  onClick={() => api.deleteKeyword(keyword.id).then(refresh)}
                >
                  <Trash2 size={15} />
                </button>
              </span>
            ))}
          </div>

          <form onSubmit={submitScope} className="input-row">
            <label htmlFor="scope">热点范围</label>
            <div className="input-action">
              <input
                id="scope"
                value={scopeText}
                onChange={(event) => setScopeText(event.target.value)}
                placeholder="AI 编程"
              />
              <button aria-label="添加热点范围">
                <Plus size={18} />
              </button>
            </div>
          </form>

          <div className="chips">
            {scopes.map((scope) => (
              <span className="chip scope" key={scope.id}>
                <span>
                  {scope.text}
                  <small>{dateTime(scope.lastScannedAt)}</small>
                </span>
                <button aria-label={`删除范围 ${scope.text}`} onClick={() => api.deleteScope(scope.id).then(refresh)}>
                  <Trash2 size={15} />
                </button>
              </span>
            ))}
          </div>

          <div className="scan-actions">
            <button onClick={() => runScan("keywords")} disabled={loading}>
              {loading ? <Loader2 className="spin" size={17} /> : <RefreshCw size={17} />}
              扫关键词
            </button>
            <button onClick={() => runScan("scopes")} disabled={loading}>
              {loading ? <Loader2 className="spin" size={17} /> : <Radar size={17} />}
              聚热点
            </button>
          </div>

          {showPolling && (
            <div className="polling-panel" aria-label="定时轮询设置">
              <div className="polling-toggle">
                <span>
                  <strong>定时轮询</strong>
                  <small>{pollingEnabled ? "后台会按周期自动扫描" : "只保留手动扫描"}</small>
                </span>
                <button
                  type="button"
                  className={pollingEnabled ? "toggle on" : "toggle"}
                  onClick={() => setPollingEnabled((value) => !value)}
                  aria-pressed={pollingEnabled}
                >
                  {pollingEnabled ? "开" : "关"}
                </button>
              </div>
              <div className="polling-grid">
                <label>
                  关键词分钟
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    value={keywordMinutes}
                    onChange={(event) => setKeywordMinutes(Number(event.target.value))}
                  />
                </label>
                <label>
                  热点分钟
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    value={scopeMinutes}
                    onChange={(event) => setScopeMinutes(Number(event.target.value))}
                  />
                </label>
              </div>
              <button className="save-polling" type="button" onClick={savePolling} disabled={pollingSaving}>
                {pollingSaving ? <Loader2 className="spin" size={17} /> : <SlidersHorizontal size={17} />}
                保存轮询
              </button>
            </div>
          )}
        </aside>

        <section className="feed-panel" aria-label="热点信息流">
          <div className="panel-header spread">
            <div>
              <p className="eyebrow">Signal Feed</p>
              <h2>实时命中</h2>
            </div>
            <Zap size={22} />
          </div>

          <div className="hit-list">
            {hits.length === 0 && <p className="empty">还没有命中。添加关键词后点击扫描，第一束信号就会出现在这里。</p>}
            {hits.map((hit) => (
              <button
                className={`hit-card ${selectedHit?.id === hit.id ? "selected" : ""}`}
                key={hit.id}
                onClick={() => setSelectedHitId(hit.id)}
              >
                <span className={`score ${scoreTone(hit.evaluation.hotnessScore)}`}>
                  {Math.round(hit.evaluation.hotnessScore)}
                </span>
                <span className="hit-body">
                  <strong>{hit.candidate.title}</strong>
                  <span>{hit.evaluation.summary}</span>
                  <small>
                    {hit.query} · {hit.candidate.source} · {dateTime(hit.createdAt)}
                  </small>
                </span>
              </button>
            ))}
          </div>
        </section>

        <aside className="detail-panel" aria-label="热点详情">
          <div className="panel-header spread">
            <div>
              <p className="eyebrow">Evidence</p>
              <h2>判定详情</h2>
            </div>
            <Flame size={22} />
          </div>

          {selectedHit ? (
            <article className="detail">
              <h3>{selectedHit.candidate.title}</h3>
              <p>{selectedHit.evaluation.summary}</p>
              <div className="metric-grid">
                <span>
                  <strong>{Math.round(selectedHit.evaluation.confidence * 100)}%</strong>
                  置信度
                </span>
                <span>
                  <strong>{Math.round(selectedHit.evaluation.hotnessScore)}</strong>
                  热度
                </span>
                <span>
                  <strong>{selectedHit.evaluation.isLikelyAuthentic ? "可信" : "可疑"}</strong>
                  真实性
                </span>
              </div>
              <div className="tags">
                {selectedHit.evaluation.riskFlags.length === 0 ? (
                  <span>暂无风险标签</span>
                ) : (
                  selectedHit.evaluation.riskFlags.map((flag) => <span key={flag}>{flag}</span>)
                )}
              </div>
              <h4>证据</h4>
              <ul>
                {selectedHit.evaluation.evidence.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
              {selectedHit.candidate.sourceEvidence?.length ? (
                <>
                  <h4>来源证据</h4>
                  <div className="source-evidence">
                    {selectedHit.candidate.sourceEvidence.map((item, index) => (
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        key={`${item.source}-${item.title}-${index}`}
                      >
                        <strong>{item.title}</strong>
                        <span>
                          {item.source} · {item.author ?? "未知作者"} · {dateTime(item.publishedAt)}
                        </span>
                        {evidenceMetricText(item.metrics) && <small>{evidenceMetricText(item.metrics)}</small>}
                      </a>
                    ))}
                  </div>
                </>
              ) : null}
              <a href={selectedHit.candidate.url} target="_blank" rel="noreferrer" className="source-link">
                打开来源 <ExternalLink size={16} />
              </a>
            </article>
          ) : (
            <p className="empty">选择一条命中查看 AI 判断、证据和风险。</p>
          )}
        </aside>
      </section>

      <section className="bottom-grid">
        <div className="diagnostic-panel">
          <div className="panel-header">
            <Telescope size={19} />
            <h2>扫描诊断</h2>
          </div>
          {diagnostics.length === 0 ? (
            <p className="empty">还没有诊断记录。手动扫描一次后，这里会显示各来源抓取和过滤情况。</p>
          ) : (
            <div className="diagnostics">
              {diagnostics.slice(0, 4).map((diagnostic) => (
                <article key={diagnostic.id} className="diagnostic">
                  <div className="diagnostic-head">
                    <strong>{diagnostic.query}</strong>
                    <span>{dateTime(diagnostic.finishedAt)}</span>
                  </div>
                  <div className="diagnostic-metrics">
                    <span>候选 {diagnostic.candidateCount}</span>
                    <span>评估 {diagnostic.evaluatedCount}</span>
                    <span>保存 {diagnostic.savedHits}</span>
                  </div>
                  <div className="source-mini">
                    {diagnostic.sources.slice(0, 8).map((source) => (
                      <span className={source.status === "failed" ? "source-failed" : source.returnedCount > 0 ? "source-ok" : ""} key={`${diagnostic.id}-${source.source}`}>
                        {source.source}: {source.returnedCount}
                      </span>
                    ))}
                  </div>
                  {diagnostic.filtered.length > 0 && (
                    <p className="filter-summary">
                      {diagnostic.filtered.slice(0, 3).map((item) => `${item.reason} × ${item.count}`).join(" / ")}
                    </p>
                  )}
                  {diagnostic.warnings.length > 0 && <p className="filter-summary warn-text">{diagnostic.warnings[0]}</p>}
                </article>
              ))}
            </div>
          )}
        </div>

        <div className="hotspot-panel">
          <div className="panel-header">
            <Radar size={19} />
            <h2>热点雷达</h2>
          </div>
          <div className="hotspots">
            {hotspots.length === 0 && <p className="empty">还没有聚合热点。</p>}
            {hotspots.map((hotspot) => (
              <article key={hotspot.id} className="hotspot">
                <span className={`score ${scoreTone(hotspot.score)}`}>{hotspot.score}</span>
                <div>
                  <strong>{hotspot.title}</strong>
                  <p>{hotspot.summary}</p>
                  <small>{hotspot.scope} · {hotspot.sources.length} 个来源</small>
                </div>
              </article>
            ))}
          </div>
        </div>

        <div className="event-panel">
          <div className="panel-header">
            <Activity size={19} />
            <h2>事件时间线</h2>
          </div>
          <div className="events">
            {events.slice(0, 12).map((event) => (
              <article key={event.id}>
                <span>{dateTime(event.createdAt)}</span>
                <strong>{event.title}</strong>
                <p>{event.message}</p>
              </article>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
