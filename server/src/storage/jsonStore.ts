import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "../config";
import type { AppData } from "../types";

const defaults: AppData = {
  keywords: [],
  scopes: [],
  hits: [],
  hotspots: [],
  events: [],
  diagnostics: [],
  polling: {
    enabled: true,
    keywordMinutes: 5,
    scopeMinutes: 30,
    updatedAt: new Date(0).toISOString()
  }
};

const fileMap = {
  keywords: "keywords.json",
  scopes: "scopes.json",
  hits: "hits.json",
  hotspots: "hotspots.json",
  events: "events.json",
  diagnostics: "diagnostics.json",
  polling: "polling.json"
} as const;

type CollectionName = keyof typeof fileMap;

const fileFor = (name: CollectionName) => path.join(process.cwd(), config.dataDir, fileMap[name]);

async function ensureDataDir() {
  await mkdir(path.join(process.cwd(), config.dataDir), { recursive: true });
}

export async function readCollection<T extends CollectionName>(name: T): Promise<AppData[T]> {
  await ensureDataDir();
  try {
    const raw = await readFile(fileFor(name), "utf8");
    return JSON.parse(raw) as AppData[T];
  } catch {
    await writeCollection(name, defaults[name]);
    return defaults[name];
  }
}

export async function writeCollection<T extends CollectionName>(name: T, value: AppData[T]) {
  await ensureDataDir();
  const target = fileFor(name);
  const temp = `${target}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2), "utf8");
  await rename(temp, target);
}

export async function getData(): Promise<AppData> {
  const [keywords, scopes, hits, hotspots, events, polling, diagnostics] = await Promise.all([
    readCollection("keywords"),
    readCollection("scopes"),
    readCollection("hits"),
    readCollection("hotspots"),
    readCollection("events"),
    readCollection("polling"),
    readCollection("diagnostics")
  ]);
  return { keywords, scopes, hits, hotspots, events, polling, diagnostics };
}
