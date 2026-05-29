import crypto from "node:crypto";

export const nowIso = () => new Date().toISOString();

export const createId = (prefix: string, seed?: string) => {
  const hash = crypto
    .createHash("sha1")
    .update(seed ?? `${prefix}:${Date.now()}:${Math.random()}`)
    .digest("hex")
    .slice(0, 12);
  return `${prefix}_${hash}`;
};

export const normalizeUrl = (url: string) => {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    parsed.searchParams.sort();
    return parsed.toString();
  } catch {
    return url.trim();
  }
};

export const includesLoose = (value: string, query: string) =>
  value.toLowerCase().includes(query.toLowerCase());

export const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));
