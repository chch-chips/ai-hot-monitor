import type { Health, Hit, Hotspot, Keyword, MonitorEvent, MonitorKind, PollingSettings, ScanDiagnostic, Scope } from "../types";

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    headers: {
      "Content-Type": "application/json",
      ...options?.headers
    },
    ...options
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `${response.status} ${response.statusText}`);
  }
  return (await response.json()) as T;
}

export const api = {
  health: () => request<Health>("/api/health"),
  keywords: () => request<Keyword[]>("/api/keywords"),
  scopes: () => request<Scope[]>("/api/scopes"),
  hits: () => request<Hit[]>("/api/hits"),
  hotspots: () => request<Hotspot[]>("/api/hotspots"),
  events: () => request<MonitorEvent[]>("/api/events/history"),
  diagnostics: () => request<ScanDiagnostic[]>("/api/diagnostics/scans"),
  pollingSettings: () => request<PollingSettings>("/api/settings/polling"),
  updatePollingSettings: (settings: Pick<PollingSettings, "enabled" | "keywordMinutes" | "scopeMinutes">) =>
    request<PollingSettings>("/api/settings/polling", {
      method: "PUT",
      body: JSON.stringify(settings)
    }),
  addKeyword: (text: string, kind?: MonitorKind | "auto") =>
    request<Keyword>("/api/keywords", {
      method: "POST",
      body: JSON.stringify({ text, kind: kind === "auto" ? undefined : kind })
    }),
  updateKeyword: (id: string, kind: MonitorKind | "auto") =>
    request<Keyword>(`/api/keywords/${id}`, {
      method: "PUT",
      body: JSON.stringify({ kind })
    }),
  deleteKeyword: (id: string) =>
    request<{ ok: boolean }>(`/api/keywords/${id}`, {
      method: "DELETE"
    }),
  addScope: (text: string) =>
    request<Scope>("/api/scopes", {
      method: "POST",
      body: JSON.stringify({ text })
    }),
  deleteScope: (id: string) =>
    request<{ ok: boolean }>(`/api/scopes/${id}`, {
      method: "DELETE"
    }),
  scanKeywords: (id?: string) =>
    request<{ scanned: number; savedHits: number; warnings: string[] }>("/api/scan/keywords", {
      method: "POST",
      body: JSON.stringify(id ? { id } : {})
    }),
  scanScopes: () =>
    request<{ scanned: number; savedHits: number; warnings: string[] }>("/api/scan/scopes", {
      method: "POST",
      body: JSON.stringify({})
    })
};
