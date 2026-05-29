import {
  Activity,
  Bell,
  BellRing,
  CircleAlert,
  Clock3,
  ExternalLink,
  Flame,
  Gauge,
  Loader2,
  Plus,
  Radar,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Telescope,
  Trash2,
  Zap
} from "lucide-react";
import { motion, useScroll, useTransform } from "motion/react";
import { type CSSProperties, type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./lib/api";
import { cn } from "./lib/utils";
import type { Health, Hit, Hotspot, Keyword, MonitorEvent, ScanDiagnostic, Scope } from "./types";

type NoticeState = NotificationPermission | "unsupported";
type SectionId = "hotspots" | "monitoring" | "timeline";

const sections: Array<{ id: SectionId; label: string; hint: string; icon: typeof Flame }> = [
  { id: "hotspots", label: "Hotspots", hint: "热点新闻", icon: Flame },
  { id: "monitoring", label: "Monitoring", hint: "监控词", icon: Search },
  { id: "timeline", label: "Timeline", hint: "事件时间线", icon: Clock3 }
];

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

function Spotlight() {
  return (
    <div className="spotlight" aria-hidden="true">
      <motion.span
        className="spotlight-core"
        animate={{ x: [-120, 90, -120], opacity: [0.5, 0.78, 0.5] }}
        transition={{ duration: 9, repeat: Infinity, ease: "easeInOut" }}
      />
      <motion.span
        className="spotlight-soft"
        animate={{ x: [100, -50, 100], y: [-30, 26, -30], opacity: [0.28, 0.54, 0.28] }}
        transition={{ duration: 12, repeat: Infinity, ease: "easeInOut" }}
      />
    </div>
  );
}

function BackgroundBeams() {
  return (
    <div className="beam-field" aria-hidden="true">
      <span />
      <span />
      <span />
      <span />
    </div>
  );
}

function Meteors() {
  return (
    <div className="meteors" aria-hidden="true">
      {Array.from({ length: 11 }).map((_, index) => (
        <span key={index} style={{ "--delay": `${index * 1.25}s`, "--left": `${6 + index * 9}%` } as CSSProperties} />
      ))}
    </div>
  );
}

function SectionHeader({
  eyebrow,
  title,
  description,
  children
}: {
  eyebrow: string;
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <div className="section-header">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {children}
    </div>
  );
}

function StatTile({ label, value, icon: Icon }: { label: string; value: string | number; icon: typeof Activity }) {
  return (
    <motion.div className="stat-tile aurora-card" whileHover={{ y: -4 }} transition={{ duration: 0.2 }}>
      <Icon size={18} />
      <strong>{value}</strong>
      <span>{label}</span>
    </motion.div>
  );
}

function ScoreOrb({ value }: { value: number }) {
  return <span className={cn("score-orb", scoreTone(value))}>{Math.round(value)}</span>;
}

function EmptyState({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [keywords, setKeywords] = useState<Keyword[]>([]);
  const [scopes, setScopes] = useState<Scope[]>([]);
  const [hits, setHits] = useState<Hit[]>([]);
  const [hotspots, setHotspots] = useState<Hotspot[]>([]);
  const [events, setEvents] = useState<MonitorEvent[]>([]);
  const [diagnostics, setDiagnostics] = useState<ScanDiagnostic[]>([]);
  const [activeSection, setActiveSection] = useState<SectionId>("hotspots");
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
  const heroRef = useRef<HTMLElement | null>(null);
  const sectionRefs = useRef<Record<SectionId, HTMLElement | null>>({
    hotspots: null,
    monitoring: null,
    timeline: null
  });

  const { scrollY } = useScroll();
  const heroScale = useTransform(scrollY, [0, 120, 440], [1, 0.72, 0.145]);
  const heroX = useTransform(scrollY, [0, 440], ["0vw", "-38vw"]);
  const heroY = useTransform(scrollY, [0, 440], ["0vh", "-42vh"]);
  const heroOpacity = useTransform(scrollY, [0, 340, 470], [1, 0.88, 0]);
  const navLogoOpacity = useTransform(scrollY, [260, 420], [0, 1]);
  const navLogoX = useTransform(scrollY, [260, 420], [-10, 0]);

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

  useEffect(() => {
    const onScroll = () => {
      const probe = window.scrollY + 150;
      for (let index = sections.length - 1; index >= 0; index -= 1) {
        const section = sections[index];
        const node = sectionRefs.current[section.id];
        if (node && node.offsetTop <= probe) {
          setActiveSection(section.id);
          return;
        }
      }
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const selectedHit = useMemo(
    () => hits.find((hit) => hit.id === selectedHitId) ?? hits[0],
    [hits, selectedHitId]
  );

  const averageHeat = useMemo(() => {
    if (!hits.length) return 0;
    return Math.round(hits.reduce((sum, hit) => sum + hit.evaluation.hotnessScore, 0) / hits.length);
  }, [hits]);

  const trustedHits = useMemo(
    () => hits.filter((hit) => hit.evaluation.confidence >= 0.82 && hit.evaluation.isLikelyAuthentic).length,
    [hits]
  );

  const latestDiagnostic = diagnostics[0];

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

  const scrollToSection = (id: SectionId) => {
    sectionRefs.current[id]?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const renderKeywordChips = (items: Keyword[]) => (
    <div className="chip-stack">
      {items.length === 0 && <EmptyState>还没有监控词。添加一个你真正在意的 AI 方向，然后手动扫描。</EmptyState>}
      {items.map((keyword) => (
        <motion.span className="chip" key={keyword.id} layout>
          <span>
            {keyword.text}
            <small>{dateTime(keyword.lastScannedAt)}</small>
          </span>
          <button aria-label={`删除监控词 ${keyword.text}`} onClick={() => api.deleteKeyword(keyword.id).then(refresh)}>
            <Trash2 size={15} />
          </button>
        </motion.span>
      ))}
    </div>
  );

  const renderScopeChips = (items: Scope[]) => (
    <div className="chip-stack">
      {items.length === 0 && <EmptyState>还没有热点范围。比如 “AI 编程” 可以用来聚合趋势。</EmptyState>}
      {items.map((scope) => (
        <motion.span className="chip scope" key={scope.id} layout>
          <span>
            {scope.text}
            <small>{dateTime(scope.lastScannedAt)}</small>
          </span>
          <button aria-label={`删除热点范围 ${scope.text}`} onClick={() => api.deleteScope(scope.id).then(refresh)}>
            <Trash2 size={15} />
          </button>
        </motion.span>
      ))}
    </div>
  );

  return (
    <main className="app-shell">
      <Spotlight />
      <BackgroundBeams />
      <Meteors />

      <header className="top-nav" aria-label="主菜单">
        <button className="nav-brand" onClick={() => heroRef.current?.scrollIntoView({ behavior: "smooth" })} aria-label="回到顶部">
          <motion.span style={{ opacity: navLogoOpacity, x: navLogoX }}>Hotspot AI</motion.span>
        </button>
        <nav className="nav-links">
          {sections.map((section) => {
            const Icon = section.icon;
            return (
              <button
                key={section.id}
                className={cn("nav-link", activeSection === section.id && "active")}
                onClick={() => scrollToSection(section.id)}
                aria-current={activeSection === section.id ? "page" : undefined}
              >
                <Icon size={17} />
                <span>
                  <strong>{section.label}</strong>
                  <small>{section.hint}</small>
                </span>
              </button>
            );
          })}
        </nav>
        <div className="nav-actions">
          <button className="icon-button" onClick={() => setShowPolling((value) => !value)} aria-label="展开轮询设置">
            <SlidersHorizontal size={18} />
          </button>
          <button className="icon-button" onClick={requestNotice} aria-label="请求浏览器通知权限">
            {notice === "granted" ? <BellRing size={18} /> : <Bell size={18} />}
          </button>
        </div>
      </header>

      <section className="hero-shell" ref={heroRef} aria-label="Hotspot AI">
        <div className="hero-aura" aria-hidden="true" />
        <motion.div
          className="hero-title-wrap"
          style={{ scale: heroScale, x: heroX, y: heroY, opacity: heroOpacity }}
          transition={{ type: "spring", stiffness: 120, damping: 26 }}
        >
          <p className="hero-eyebrow">
            <span aria-hidden="true" />
            AI Hot Monitor
          </p>
          <h1 className="hero-title">Hotspot AI</h1>
          <p className="hero-subtitle">只留下值得行动的 AI 信号。</p>
        </motion.div>

        <div className="hero-command">
          <div className="status-dock">
            <span className={cn("pill", health?.aiConfigured ? "ok" : "warn")}>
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
            {latestDiagnostic && (
              <span className="pill muted">
                <Telescope size={16} />
                最近保存 {latestDiagnostic.savedHits}
              </span>
            )}
          </div>
          <div className="hero-actions">
            <button className="btn-primary" onClick={() => runScan("keywords")} disabled={loading}>
              {loading ? <Loader2 className="spin" size={17} /> : <Zap size={17} />}
              立即扫描
            </button>
            <button className="btn-ghost" onClick={() => scrollToSection("hotspots")}>
              进入工作台
            </button>
          </div>
        </div>
      </section>

      {showPolling && (
        <motion.section className="floating-polling" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }}>
          <div className="polling-toggle">
            <span>
              <strong>快速轮询设置</strong>
              <small>{pollingEnabled ? "自动扫描正在运行" : "自动扫描已暂停"}</small>
            </span>
            <button
              type="button"
              className={cn("toggle", pollingEnabled && "on")}
              onClick={() => setPollingEnabled((value) => !value)}
              aria-pressed={pollingEnabled}
            >
              {pollingEnabled ? "开" : "关"}
            </button>
          </div>
          <div className="polling-grid">
            <label>
              监控词分钟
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
          <button className="btn-primary save-polling" type="button" onClick={savePolling} disabled={pollingSaving}>
            {pollingSaving ? <Loader2 className="spin" size={17} /> : <SlidersHorizontal size={17} />}
            保存
          </button>
        </motion.section>
      )}

      {error && (
        <div className="notice" role="alert">
          <CircleAlert size={18} />
          <span>{error}</span>
        </div>
      )}

      <section
        className="workspace-section"
        ref={(node) => {
          sectionRefs.current.hotspots = node;
        }}
      >
        <div className="stats-grid">
          <StatTile label="命中信号" value={hits.length} icon={Zap} />
          <StatTile label="平均热度" value={averageHeat} icon={Gauge} />
          <StatTile label="高可信命中" value={trustedHits} icon={ShieldCheck} />
          <StatTile label="热点聚合" value={hotspots.length} icon={Radar} />
        </div>

        <div className="news-grid">
          <section className="surface feed-surface" aria-label="热点新闻列表">
            <SectionHeader eyebrow="Signal Feed" title="热点新闻" description="AI 过滤后的高价值变化，按热度和可信度进入你的视野。">
              <Flame size={20} />
            </SectionHeader>
            <div className="hit-list">
              {hits.length === 0 && <EmptyState>还没有命中。添加监控词后点击扫描，第一束信号会出现在这里。</EmptyState>}
              {hits.map((hit) => (
                <motion.button
                  className={cn("hit-card aurora-card", selectedHit?.id === hit.id && "selected")}
                  key={hit.id}
                  onClick={() => setSelectedHitId(hit.id)}
                  whileHover={{ y: -2 }}
                  whileTap={{ scale: 0.99 }}
                >
                  <ScoreOrb value={hit.evaluation.hotnessScore} />
                  <span className="hit-body">
                    <strong>{hit.candidate.title}</strong>
                    <span>{hit.evaluation.summary}</span>
                    <small>
                      {hit.query} · {hit.candidate.source} · {dateTime(hit.createdAt)}
                    </small>
                  </span>
                </motion.button>
              ))}
            </div>
          </section>

          <aside className="surface detail-surface" aria-label="热点详情">
            <SectionHeader eyebrow="Evidence" title="判定详情" description="摘要、证据、风险和原始来源留在同一个视野里。">
              <Telescope size={20} />
            </SectionHeader>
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
                        <a href={item.url} target="_blank" rel="noreferrer" key={`${item.source}-${item.title}-${index}`}>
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
                <a href={selectedHit.candidate.url} target="_blank" rel="noreferrer" className="source-link btn-primary">
                  打开来源 <ExternalLink size={16} />
                </a>
              </article>
            ) : (
              <EmptyState>选择一条命中查看 AI 判定、证据和风险。</EmptyState>
            )}
          </aside>
        </div>
      </section>

      <section
        className="workspace-section"
        ref={(node) => {
          sectionRefs.current.monitoring = node;
        }}
      >
        <div className="monitor-grid">
          <section className="surface input-surface">
            <SectionHeader eyebrow="Monitoring" title="监控词与热点范围" description="把你关心的 AI 方向沉淀成长期信号源。">
              <Search size={20} />
            </SectionHeader>

            <form onSubmit={submitKeyword} className="input-row">
              <label htmlFor="keyword">监控词</label>
              <div className="input-action">
                <input
                  id="keyword"
                  value={keywordText}
                  onChange={(event) => setKeywordText(event.target.value)}
                  placeholder="OpenAI 模型更新"
                />
                <button className="btn-primary" aria-label="添加监控词">
                  <Plus size={18} />
                </button>
              </div>
            </form>
            {renderKeywordChips(keywords)}

            <form onSubmit={submitScope} className="input-row">
              <label htmlFor="scope">热点范围</label>
              <div className="input-action">
                <input
                  id="scope"
                  value={scopeText}
                  onChange={(event) => setScopeText(event.target.value)}
                  placeholder="AI 编程"
                />
                <button className="btn-primary" aria-label="添加热点范围">
                  <Plus size={18} />
                </button>
              </div>
            </form>
            {renderScopeChips(scopes)}
          </section>

          <section className="surface action-surface">
            <SectionHeader eyebrow="Cadence" title="轮询与扫描" description="自动扫描可以安静运行，手动扫描用于立刻确认变化。">
              <SlidersHorizontal size={20} />
            </SectionHeader>

            <div className="scan-actions">
              <button className="btn-primary" onClick={() => runScan("keywords")} disabled={loading}>
                {loading ? <Loader2 className="spin" size={17} /> : <RefreshCw size={17} />}
                扫描监控词
              </button>
              <button className="btn-primary" onClick={() => runScan("scopes")} disabled={loading}>
                {loading ? <Loader2 className="spin" size={17} /> : <Radar size={17} />}
                聚合热点
              </button>
            </div>

            <div className="polling-panel" aria-label="定时轮询设置">
              <div className="polling-toggle">
                <span>
                  <strong>定时轮询</strong>
                  <small>{pollingEnabled ? "后台会按周期自动扫描" : "只保留手动扫描"}</small>
                </span>
                <button
                  type="button"
                  className={cn("toggle", pollingEnabled && "on")}
                  onClick={() => setPollingEnabled((value) => !value)}
                  aria-pressed={pollingEnabled}
                >
                  {pollingEnabled ? "开" : "关"}
                </button>
              </div>
              <div className="polling-grid">
                <label>
                  监控词分钟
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
              <button className="btn-primary save-polling" type="button" onClick={savePolling} disabled={pollingSaving}>
                {pollingSaving ? <Loader2 className="spin" size={17} /> : <SlidersHorizontal size={17} />}
                保存节奏
              </button>
            </div>

            <div className="quiet-note">
              <Sparkles size={18} />
              <p>低质量候选不会进入主列表，但仍会留在扫描诊断和日志中，方便你判断来源是否需要调整。</p>
            </div>
          </section>
        </div>
      </section>

      <section
        className="workspace-section last-section"
        ref={(node) => {
          sectionRefs.current.timeline = node;
        }}
      >
        <div className="timeline-grid">
          <section className="surface event-surface">
            <SectionHeader eyebrow="Timeline" title="事件时间线" description="命中、热点、警告和扫描状态按时间保留。">
              <Activity size={20} />
            </SectionHeader>
            <div className="events">
              {events.length === 0 && <EmptyState>还没有事件。扫描后这里会记录命中、热点、警告和扫描状态。</EmptyState>}
              {events.slice(0, 18).map((event) => (
                <article key={event.id} className={cn("event-item", event.type)}>
                  <span>{dateTime(event.createdAt)}</span>
                  <strong>{event.title}</strong>
                  <p>{event.message}</p>
                </article>
              ))}
            </div>
          </section>

          <aside className="side-stack">
            <section className="surface hotspot-surface">
              <SectionHeader eyebrow="Radar" title="热点雷达" description="范围扫描聚合出的趋势会汇总在这里。">
                <Radar size={20} />
              </SectionHeader>
              <div className="hotspots">
                {hotspots.length === 0 && <EmptyState>还没有聚合热点。</EmptyState>}
                {hotspots.map((hotspot) => (
                  <article key={hotspot.id} className="hotspot aurora-card">
                    <ScoreOrb value={hotspot.score} />
                    <div>
                      <strong>{hotspot.title}</strong>
                      <p>{hotspot.summary}</p>
                      <small>
                        {hotspot.scope} · {hotspot.sources.length} 个来源
                      </small>
                    </div>
                  </article>
                ))}
              </div>
            </section>

            <section className="surface diagnostic-surface">
              <SectionHeader eyebrow="Diagnostics" title="扫描诊断" description="用来判断来源抓取、AI 评估和过滤是否正常。">
                <Telescope size={20} />
              </SectionHeader>
              <div className="diagnostics">
                {diagnostics.length === 0 && <EmptyState>还没有诊断记录。手动扫描后这里会显示来源抓取和过滤情况。</EmptyState>}
                {diagnostics.slice(0, 5).map((diagnostic) => (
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
                        <span
                          className={source.status === "failed" ? "source-failed" : source.returnedCount > 0 ? "source-ok" : ""}
                          key={`${diagnostic.id}-${source.source}`}
                        >
                          {source.source}: {source.returnedCount}
                        </span>
                      ))}
                    </div>
                    {diagnostic.filtered.length > 0 && (
                      <p className="filter-summary">
                        {diagnostic.filtered.slice(0, 3).map((item) => `${item.reason} x ${item.count}`).join(" / ")}
                      </p>
                    )}
                    {diagnostic.warnings.length > 0 && <p className="filter-summary warn-text">{diagnostic.warnings[0]}</p>}
                  </article>
                ))}
              </div>
            </section>
          </aside>
        </div>
      </section>
    </main>
  );
}
