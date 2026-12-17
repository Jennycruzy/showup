import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { RateLimit } from "./limits.js";

/** What a host gets from a public Luma event page: enough to fill the new-event form. */
export interface ImportedEvent {
  title: string;
  start: number;
  end: number | null;
  place: string;
  source: string;
}

const HOSTS = new Set(["lu.ma", "luma.com", "www.luma.com"]);
const MAX_BYTES = 2_000_000;

/** The page address, only when it is a public Luma event page; null for anything else. */
export function lumaUrl(input: string): URL | null {
  let url: URL;
  try {
    url = new URL(input.trim().startsWith("http") ? input.trim() : `https://${input.trim()}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !HOSTS.has(url.hostname) || url.port || url.username || url.password) return null;
  const slug = url.pathname.replace(/^\/+|\/+$/g, "");
  if (!/^[A-Za-z0-9_-]{3,80}$/.test(slug)) return null;
  return new URL(`https://luma.com/${slug}`);
}

type Json = unknown;

function findEvent(o: Json, depth = 0): Record<string, unknown> | null {
  if (depth > 12 || o === null || typeof o !== "object") return null;
  if (!Array.isArray(o)) {
    const r = o as Record<string, unknown>;
    if (typeof r.name === "string" && typeof r.start_at === "string") return r;
  }
  for (const v of Array.isArray(o) ? o : Object.values(o)) {
    const found = findEvent(v, depth + 1);
    if (found) return found;
  }
  return null;
}

function placeOf(ev: Record<string, unknown>): string {
  const geo = (ev.geo_address_info ?? {}) as Record<string, unknown>;
  for (const v of [geo.address, geo.city_state, geo.city, ev.location_type === "online" ? "Online" : undefined]) {
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, 120);
  }
  return "";
}

/** Reads the event from the page's own data. Null when the page holds no event. */
export function parseLumaPage(html: string, source: string): ImportedEvent | null {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!m) return null;
  let data: Json;
  try {
    data = JSON.parse(m[1]!);
  } catch {
    return null;
  }
  const ev = findEvent(data);
  if (!ev) return null;
  const start = Date.parse(String(ev.start_at));
  if (!Number.isFinite(start)) return null;
  const end = typeof ev.end_at === "string" ? Date.parse(ev.end_at) : NaN;
  const title = String(ev.name).replace(/\s+/g, " ").trim().slice(0, 120);
  if (!title) return null;
  return { title, start, end: Number.isFinite(end) ? end : null, place: placeOf(ev), source };
}

export type PageFetch = (url: URL) => Promise<string>;

/** Fetches a Luma page: one host only, no redirects elsewhere, a time limit and a size limit. */
export const fetchLumaPage: PageFetch = async (url) => {
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(8000), headers: { "user-agent": "Mozilla/5.0 (compatible; SHOWUP event import)", accept: "text/html" } });
  if (res.status !== 200) throw new Error(`status ${res.status}`);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES) throw new Error("page too big");
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error("page too big");
  return text;
};

const COULD_NOT = "Couldn't read this page. Fill in the form yourself.";

/** POST /api/import/luma { url }: the title, start and place of a public Luma event, to fill the new-event form. */
export function registerLumaImport(app: FastifyInstance, options: { fetchPage?: PageFetch; perHour?: number; now?: () => number } = {}): void {
  const limit = new RateLimit(options.perHour ?? 30, 3600_000, options.now);
  const fetchPage = options.fetchPage ?? fetchLumaPage;
  app.post("/api/import/luma", async (req, reply) => {
    const body = z.object({ url: z.string().max(300) }).safeParse(req.body);
    const url = body.success ? lumaUrl(body.data.url) : null;
    if (!url) return reply.code(400).send({ error: "BAD_REQUEST", message: "Paste the link of a public Luma event, like https://luma.com/abc123." });
    if (!limit.hit(req.ip)) return reply.code(429).send({ error: "TOO_MANY", message: "Too many imports from here. Try again in an hour." });
    let html: string;
    try {
      html = await fetchPage(url);
    } catch {
      return reply.code(422).send({ error: "NOT_READ", message: COULD_NOT });
    }
    const ev = parseLumaPage(html, url.toString());
    if (!ev) return reply.code(422).send({ error: "NOT_READ", message: COULD_NOT });
    return ev;
  });
}
