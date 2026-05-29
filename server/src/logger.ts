import fs from "node:fs";
import path from "node:path";
import util from "node:util";

type LogLevel = "INFO" | "WARN" | "ERROR";

const logDir = path.resolve(process.env.LOG_DIR ?? "logs");
const time = () => new Date().toLocaleString("zh-CN", { hour12: false });
const isoTime = () => new Date().toISOString();
const day = () => new Date().toISOString().slice(0, 10);

function normalizeMeta(value: unknown): unknown {
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      stack: value.stack
    };
  }
  return value;
}

function redactSensitive(key: string, value: unknown) {
  if (/api[_-]?key|authorization|token|secret|password/i.test(key)) {
    if (typeof value === "string" && value.includes("...") && /\(\d+ chars\)$/.test(value)) return value;
    return typeof value === "string" ? maskSecret(value) : "***";
  }
  return value;
}

function inspectMeta(meta: unknown) {
  return util.inspect(normalizeMeta(meta), {
    colors: false,
    depth: 8,
    compact: false,
    breakLength: 140
  });
}

function toJsonLine(record: { timestamp: string; level: LogLevel; scope: string; message: string; meta?: unknown }) {
  return JSON.stringify(record, redactSensitive);
}

function appendPersistentLog(level: LogLevel, scope: string, message: string, meta?: unknown) {
  try {
    fs.mkdirSync(logDir, { recursive: true });
    const timestamp = isoTime();
    const normalizedMeta = normalizeMeta(meta);
    const base = `${timestamp} [${level}] [${scope}] ${message}`;
    const humanLine = meta === undefined ? base : `${base}\n${inspectMeta(normalizedMeta)}`;
    fs.appendFileSync(path.join(logDir, `app-${day()}.log`), `${humanLine}\n`, "utf8");
    fs.appendFileSync(
      path.join(logDir, `app-${day()}.jsonl`),
      `${toJsonLine({ timestamp, level, scope, message, meta: normalizedMeta })}\n`,
      "utf8"
    );
  } catch (error) {
    console.error("[logger] Failed to write persistent log", error);
  }
}

function write(level: LogLevel, scope: string, message: string, meta?: unknown) {
  const prefix = `[${time()}] [${level}] [${scope}] ${message}`;
  if (meta === undefined) {
    console.log(prefix);
    appendPersistentLog(level, scope, message);
    return;
  }
  console.log(prefix, meta);
  appendPersistentLog(level, scope, message, meta);
}

export const logger = {
  info: (scope: string, message: string, meta?: unknown) => write("INFO", scope, message, meta),
  warn: (scope: string, message: string, meta?: unknown) => write("WARN", scope, message, meta),
  error: (scope: string, message: string, meta?: unknown) => write("ERROR", scope, message, meta)
};

export function maskSecret(value: string) {
  if (!value) return "missing";
  if (value.length <= 8) return "***";
  return `${value.slice(0, 4)}...${value.slice(-4)} (${value.length} chars)`;
}
