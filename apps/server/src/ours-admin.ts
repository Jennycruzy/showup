import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { FastifyInstance } from "fastify";
import { makeArrivedMark, makeDoorPass, newSigningKey } from "@showup/engine";
import { z } from "zod";
import type { Engine } from "./engine/engine.js";
import { RateLimit } from "./limits.js";

/** The door keys of the hosts we run. Real hosts keep their own door key in their browser; these live here, in a private file. */
export class OursDoorKeys {
  private keys: Record<string, string>;

  constructor(private readonly path: string) {
    this.keys = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, string>) : {};
  }

  make(hostId: string): string {
    const key = newSigningKey();
    this.keys[hostId] = key.secretKey;
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    writeFileSync(this.path, JSON.stringify(this.keys), { mode: 0o600 });
    chmodSync(this.path, 0o600);
    return key.publicKey;
  }

  secret(hostId: string): string | undefined {
    return this.keys[hostId];
  }
}

export interface OursAdminOptions {
  adminKey: string;
  keys: OursDoorKeys;
  now?: () => number;
  /** Starts making the host's wallet in the background, so it is ready when guests arrive. */
  warm?: (hostId: string) => void;
}

/**
 * Routes for the hosts and events that we run ourselves, labelled OURS. Making one needs the admin key;
 * their door codes and arrived marks are served openly, because these events are for trying the product.
 */
export function registerOursAdmin(app: FastifyInstance, engine: Engine, options: OursAdminOptions): void {
  const now = options.now ?? Date.now;

  app.post("/api/admin/ours/hosts", async (req, reply) => {
    if (req.headers["x-admin-key"] !== options.adminKey) return reply.code(401).send({ error: "NOT_YOUR_EVENT", message: "That is not allowed." });
    const body = z.object({ id: z.string().min(1).max(60), name: z.string().min(1).max(80), currency: z.string().max(8).optional() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "BAD_REQUEST", message: "That request is not allowed." });
    if (engine.store.host(body.data.id)) return reply.code(409).send({ error: "BAD_REQUEST", message: "That host already exists." });
    const pub = options.keys.make(body.data.id);
    engine.createHost({ id: body.data.id, name: body.data.name, currency: body.data.currency, doorPub: pub, ours: true });
    return { id: body.data.id, doorPub: pub };
  });

  app.post("/api/admin/ours/hosts/:host/events", async (req, reply) => {
    if (req.headers["x-admin-key"] !== options.adminKey) return reply.code(401).send({ error: "NOT_YOUR_EVENT", message: "That is not allowed." });
    const { host } = req.params as { host: string };
    const h = engine.store.host(host);
    if (!h?.ours) return reply.code(404).send({ error: "BAD_REQUEST", message: "That request is not allowed." });
    const body = z
      .object({ id: z.string().min(1).max(60), title: z.string().min(1).max(120), place: z.string().max(200).default(""), start: z.number().int(), spots: z.number().int().min(1).max(500), deposit: z.number().int().min(1).max(100), graceMin: z.number().int().min(0).max(240), freeCancelH: z.number().int().min(0).max(240), lockWindowH: z.number().int().min(1).max(144).default(24), lockCloseMin: z.number().int().min(1).max(240).default(240), doorOpenMin: z.number().int().min(0).max(180).default(180), label: z.enum(["OURS", "JUDGE"]).default("OURS"), noShowTo: z.enum(["came", "me", "half"]).optional() })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "BAD_REQUEST", message: "That request is not allowed." });
    const ev = engine.createEvent({ id: body.data.id, host, title: body.data.title, place: body.data.place, start: body.data.start, spots: body.data.spots, deposit: body.data.deposit, grace_min: body.data.graceMin, free_cancel_h: body.data.freeCancelH, lock_window_h: body.data.lockWindowH, lock_close_min: body.data.lockCloseMin, door_open_min: body.data.doorOpenMin, noshow_to: body.data.noShowTo, label: body.data.label });
    options.warm?.(host);
    return { id: ev.id, label: ev.label };
  });

  /** The host's "Waive" tap for an event we run. */
  app.post("/api/admin/ours/rsvps/:rsvp/waive", async (req, reply) => {
    if (req.headers["x-admin-key"] !== options.adminKey) return reply.code(401).send({ error: "NOT_YOUR_EVENT", message: "That is not allowed." });
    const r = engine.store.rsvp((req.params as { rsvp: string }).rsvp);
    const ev = r ? engine.store.event(r.event) : undefined;
    if (!r || !ev || !engine.store.host(ev.host)?.ours) return reply.code(404).send({ error: "BAD_REQUEST", message: "That request is not allowed." });
    try {
      await engine.waive(r.id);
      const now = engine.store.rsvp(r.id)!;
      return { ok: true, state: now.state, decision: now.pending_to };
    } catch (e) {
      return reply.code(409).send({ error: (e as { code?: string }).code ?? "BAD_REQUEST", message: (e as Error).message });
    }
  });

  /** The door screen of an event we run: a fresh code every 30 seconds. */
  app.get("/api/ours/events/:event/door", async (req, reply) => {
    const { event } = req.params as { event: string };
    const ev = engine.store.event(event);
    const secret = ev ? options.keys.secret(ev.host) : undefined;
    if (!ev || !secret) return reply.code(404).send({ error: "BAD_REQUEST", message: "That request is not allowed." });
    return makeDoorPass(ev.id, now(), secret);
  });

  /** The guest list of an event we run, without a wallet: a judge sees the host's side of a test event. Labels and states only. */
  app.get("/api/ours/events/:event/guests", async (req, reply) => {
    const { event } = req.params as { event: string };
    const ev = engine.store.event(event);
    if (!ev || !options.keys.secret(ev.host)) return reply.code(404).send({ error: "BAD_REQUEST", message: "That request is not allowed." });
    return {
      guests: engine.store.rsvpsOf(event).map((r) => ({
        id: r.id,
        label: r.label,
        state: r.state,
        decision: r.pending_to,
        refundWaiting: r.state === "locked" && !!r.pending_to?.startsWith("released"),
      })),
    };
  });

  /** The "Arrived" tap for a guest of an event we run. */
  app.post("/api/ours/rsvps/:rsvp/arrived", async (req, reply) => {
    const r = engine.store.rsvp((req.params as { rsvp: string }).rsvp);
    const ev = r ? engine.store.event(r.event) : undefined;
    const secret = ev ? options.keys.secret(ev.host) : undefined;
    if (!r || !ev || !secret) return reply.code(404).send({ error: "BAD_REQUEST", message: "That request is not allowed." });
    try {
      await engine.arrived(r.id, makeArrivedMark(ev.id, r.id, now(), secret));
      return { ok: true, state: engine.store.rsvp(r.id)!.state, decision: engine.store.rsvp(r.id)!.pending_to };
    } catch (e) {
      return reply.code(409).send({ error: (e as { code?: string }).code ?? "BAD_REQUEST", message: (e as Error).message });
    }
  });
}

export interface JudgeEventOptions {
  keys: OursDoorKeys;
  /** Makes the host's wallet ready in the background, so the judge does not wait for it. */
  warm?: (hostId: string) => void;
  hostId?: string;
  perHour?: number;
  now?: () => number;
}

/**
 * The judge path: anyone can make a test event of their own, labelled JUDGE, that starts in a few minutes at a host we run.
 * It is for trying the product with test money; it takes no key.
 */
export function registerJudgeEvents(app: FastifyInstance, engine: Engine, options: JudgeEventOptions): void {
  const now = options.now ?? Date.now;
  const hostId = options.hostId ?? "judge-host";
  const limit = new RateLimit(options.perHour ?? 20, 3600_000, now);

  const ensureHost = () => {
    if (engine.store.host(hostId)) return;
    engine.createHost({ id: hostId, name: "Judge test host", doorPub: options.keys.make(hostId), ours: true });
  };
  ensureHost();
  options.warm?.(hostId);

  app.post("/api/judge/event", async (req, reply) => {
    if (!limit.hit(req.ip)) return reply.code(429).send({ error: "SLOW_DOWN", message: "Too many test events from this connection this hour." });
    ensureHost();
    const id = `try-${Math.random().toString(36).slice(2, 8)}`;
    const start = now() + 12 * 60_000;
    const trusted = (req.body as { trusted?: unknown } | undefined)?.trusted === true;
    const ev = engine.createEvent({ id, host: hostId, title: trusted ? "Judge test event, trusted guests" : "Judge test event", place: "Wherever you are", start, spots: 12, deposit: 10, grace_min: 10, free_cancel_h: 0, lock_window_h: 1, lock_close_min: 1, door_open_min: 15, noshow_to: "half", label: "JUDGE", trusted: trusted ? "half" : "off" });
    return { id: ev.id, label: ev.label, start, network: "CKB testnet" };
  });
}
