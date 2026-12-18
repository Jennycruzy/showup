import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { PayoutError } from "./engine/payouts.js";
import { EngineError, checkHostAuth, newSigningKey, publicKeyOf, sentence, type Code } from "@showup/engine";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Engine } from "./engine/engine.js";
import type { RsvpRow } from "./engine/store.js";

/** The rule, as the guest reads it on every booking page. */
export const RULE_TEXT = [
  "Check in at the door, or be marked Arrived by the host, any time up to the end of the grace time: your deposit is released.",
  "If the host waives the deposit, it is released.",
  "Cancel before the free-cancel time: released. Cancel after it: the deposit goes to the host.",
  "No check-in by the end of the grace time: the deposit goes to the host.",
  "If the host cancels the event, every deposit is released.",
];

const id = z.string().min(1).max(80);
const hex64 = z.string().regex(/^[0-9a-f]{64}$/);

export interface EngineRouteOptions {
  /** Makes the invoice for a host whose wallet we run. Absent when there is none. */
  makeOursInvoice?: (hostId: string, hash: string, amountCkb: number, finalDeltaMs: number) => Promise<string>;
  /** How long a prepare call waits for a host wallet we run before it answers "still preparing". */
  prepareWaitMs?: number;
  /** How long a watch call waits for a change. */
  watchMs?: number;
  /** Seals the host wallet tokens in the database. */
  sealKey?: string;
}

export function registerEngineRoutes(app: FastifyInstance, engine: Engine, signPublicKey: string, now: () => number = Date.now, options: EngineRouteOptions = {}): void {
  const making = new Map<string, Promise<string>>();
  const fail = (reply: FastifyReply, error: unknown) => {
    if (error instanceof EngineError) return reply.code(error.code === "BAD_REQUEST" ? 400 : 409).send({ error: error.code, message: error.message });
    return reply.code(500).send({ error: "NODE_DOWN", message: sentence("NODE_DOWN") });
  };
  const hostGuard = (req: FastifyRequest, reply: FastifyReply, hostId: string): boolean => {
    const host = engine.store.host(hostId);
    if (!host || !checkHostAuth(req.headers["x-host-auth"] as string | undefined, hostId, host.door_pub, now())) {
      void reply.code(401).send({ error: "NOT_YOUR_EVENT", message: sentence("NOT_YOUR_EVENT") });
      return false;
    }
    return true;
  };
  const view = (r: RsvpRow) => {
    const ev = engine.store.event(r.event)!;
    const waitingOnHost = r.state === "locked" && r.pending_to !== null && r.pending_to !== undefined;
    return {
      id: r.id,
      event: r.event,
      label: r.label,
      state: r.state,
      hash: r.hash,
      amount: r.amount ?? ev.deposit,
      waitlistPos: r.waitlist_pos,
      decision: r.pending_to,
      refundWaiting: waitingOnHost && r.pending_to!.startsWith("released"),
      refundBy: engine.refundBy(r.id),
      deadline: r.deadline,
      lockedAt: r.locked_at,
      decidedAt: r.decided_at,
      cancelWould: r.state === "locked" ? engine.cancelPreview(r.id) : null,
      graceEnd: engine.graceEndOf(ev.id),
      freeCancelEnd: engine.freeCancelEndOf(ev.id),
      notices: engine.store.notices(r.id).map((n) => n.body),
      history: engine.store.log(r.id).map((l) => ({ at: l.at, to: l.to_state, reason: l.reason, ...(l.node ? { steps: l.node } : {}) })),
      payout: engine.payouts.forGuest(r.id),
      payoutExpected: (() => {
        const ev2 = engine.store.event(r.event)!;
        const e = r.came && !engine.payouts.planned(ev2.id) ? engine.payouts.expected(ev2) : null;
        return e && e.each > 0 ? { amount: e.each } : null;
      })(),
      network: "CKB testnet",
    };
  };

  app.get("/.well-known/showup-engine.json", async () => ({ v: 1, publicKey: signPublicKey, algorithm: "ed25519", notice: "showup-notice-1" }));

  // ---- hosts and events
  app.post("/api/hosts", async (req, reply) => {
    const body = z.object({ id: id.optional(), name: z.string().min(1).max(80), doorPub: hex64, currency: z.string().max(8).optional() }).safeParse(req.body);
    if (!body.success) return fail(reply, new EngineError("BAD_REQUEST"));
    const hostId = body.data.id ?? `h-${Math.random().toString(36).slice(2, 10)}`;
    try {
      engine.createHost({ id: hostId, name: body.data.name, doorPub: body.data.doorPub, currency: body.data.currency });
    } catch {
      return fail(reply, new EngineError("BAD_REQUEST"));
    }
    return { id: hostId };
  });

  app.post("/api/hosts/:host/events", async (req, reply) => {
    const { host } = req.params as { host: string };
    if (!hostGuard(req, reply, host)) return reply;
    const body = z
      .object({ id: id.optional(), title: z.string().min(1).max(120), place: z.string().max(200).default(""), start: z.number().int(), spots: z.number().int().min(1).max(500), deposit: z.number().int().min(1), graceMin: z.number().int().min(0).max(240), freeCancelH: z.number().int().min(0).max(240), lockWindowH: z.number().int().min(1).max(144).default(24), lockCloseMin: z.number().int().min(1).max(240).optional(), doorOpenMin: z.number().int().min(0).max(180).optional(), noShowTo: z.enum(["came", "me", "half"]).optional(), trusted: z.enum(["off", "half"]).optional() })
      .safeParse(req.body);
    if (!body.success) return fail(reply, new EngineError("BAD_REQUEST"));
    const h = engine.store.host(host)!;
    try {
      const ev = engine.createEvent({ id: body.data.id, host, title: body.data.title, place: body.data.place, start: body.data.start, spots: body.data.spots, deposit: body.data.deposit, grace_min: body.data.graceMin, free_cancel_h: body.data.freeCancelH, lock_window_h: body.data.lockWindowH, lock_close_min: body.data.lockCloseMin, door_open_min: body.data.doorOpenMin, noshow_to: body.data.noShowTo, trusted: body.data.trusted, label: h.ours ? "OURS" : "PUBLIC" });
      return { id: ev.id, label: ev.label };
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.get("/api/events/:event", async (req, reply) => {
    const { event } = req.params as { event: string };
    const ev = engine.store.event(event);
    if (!ev) return fail(reply, new EngineError("BAD_REQUEST"));
    const host = engine.store.host(ev.host)!;
    return {
      id: ev.id,
      title: ev.title,
      place: ev.place,
      start: ev.start,
      deposit: ev.deposit,
      currency: host.currency,
      spots: ev.spots,
      spotsLeft: Math.max(0, ev.spots - engine.spotsTaken(ev.id)),
      bookingOpen: engine.bookingOpen(ev),
      graceMin: ev.grace_min,
      freeCancelH: ev.free_cancel_h,
      lockWindowH: ev.lock_window_h,
      status: ev.status,
      label: ev.label,
      noShowTo: engine.payouts.noShowTo(ev.id),
      trusted: ev.trusted ?? "off",
      rule: RULE_TEXT,
      host: { id: host.id, name: host.name, refundsWaiting: engine.waitingOnHost(host.id) },
      network: "CKB testnet",
    };
  });

  app.get("/api/hosts/:host/public", async (req, reply) => {
    const { host } = req.params as { host: string };
    const h = engine.store.host(host);
    if (!h) return fail(reply, new EngineError("BAD_REQUEST"));
    const w = engine.waitingOnHost(host);
    const taken = engine.store.proofsOf(host).length;
    return { id: h.id, name: h.name, doorPub: h.door_pub, ours: !!h.ours, refundsWaiting: w, takenAfterRelease: taken, splits: engine.payouts.hostRecord(host), sentence: w.count > 0 ? `Refunds waiting on this host: ${w.count} (oldest ${w.oldestHours} h)` : "Refunds waiting on this host: 0" };
  });

  /** The ready-made small invoices an attendee's wallet hands over after the check-in, so no-show money can reach them even when their phone is off. */
  app.post("/api/rsvps/:rsvp/payout-invoices", async (req, reply) => {
    const rsvp = (req.params as { rsvp: string }).rsvp;
    const body = z.object({ invoices: z.array(z.object({ amount: z.number().int(), invoice: z.string().min(10).max(4000), hash: z.string().regex(/^0x[0-9a-f]{64}$/) })).min(1).max(40) }).safeParse(req.body);
    const r = engine.store.rsvp(rsvp);
    if (!body.success || !r) return fail(reply, new EngineError("BAD_REQUEST"));
    if (!r.came) return reply.code(409).send({ error: "NOT_CAME", message: "Only guests who came can be paid a share." });
    try {
      return engine.payouts.addReadyInvoices(rsvp, body.data.invoices, now());
    } catch (e) {
      if (e instanceof PayoutError) return reply.code(400).send({ error: "BAD_REQUEST", message: e.message });
      return fail(reply, e);
    }
  });

  /** How the no-show money of an event is shared, and how much has been paid. */
  app.get("/api/events/:event/payouts", async (req, reply) => {
    const { event } = req.params as { event: string };
    if (!engine.store.event(event)) return fail(reply, new EngineError("BAD_REQUEST"));
    const ev = engine.store.event(event)!;
    const sum = engine.payouts.summary(event);
    // Until the host's wallet has settled the no-shows' deposits the split is not final: what is owed is shown from the deposits as they stand.
    const expected = sum.planned ? null : engine.payouts.expected(ev);
    return { event, ...sum, expected, network: "CKB testnet" };
  });

  /** A host's wallet says it has sent a payment. */
  app.post("/api/hosts/:host/payouts/done", async (req, reply) => {
    const { host } = req.params as { host: string };
    if (!hostGuard(req, reply, host)) return reply;
    const body = z.object({ id: z.number().int() }).safeParse(req.body);
    if (!body.success) return fail(reply, new EngineError("BAD_REQUEST"));
    const mine = engine.payouts.toSend(host).some((p) => p.id === body.data.id);
    if (mine) engine.payouts.markSent(body.data.id, now());
    return { ok: mine };
  });

  /** The host's guest list: who holds a spot, who is locked, who was released or paid. Only the host who owns the event may read it. */
  app.get("/api/events/:event/guests", async (req, reply) => {
    const { event } = req.params as { event: string };
    const ev = engine.store.event(event);
    if (!ev) return fail(reply, new EngineError("BAD_REQUEST"));
    if (!hostGuard(req, reply, ev.host)) return reply;
    const guests = engine.store.rsvpsOf(event).map((r) => ({
      id: r.id,
      label: r.label,
      state: r.state,
      decision: r.pending_to,
      refundWaiting: r.state === "locked" && !!r.pending_to?.startsWith("released"),
      lockedAt: r.locked_at,
      waitlistPos: r.waitlist_pos,
    }));
    return { event, guests, count: guests.length, network: "CKB testnet" };
  });

  app.post("/api/events/:event/cancel", async (req, reply) => {
    const { event } = req.params as { event: string };
    const ev = engine.store.event(event);
    if (!ev) return fail(reply, new EngineError("BAD_REQUEST"));
    if (!hostGuard(req, reply, ev.host)) return reply;
    return { released: await engine.cancelEvent(event).catch((e) => fail(reply, e)) };
  });

  // ---- guests
  app.post("/api/events/:event/rsvp", async (req, reply) => {
    const { event } = req.params as { event: string };
    const body = z.object({ guestRef: id, label: z.enum(["OURS", "JUDGE", "PUBLIC"]).default("PUBLIC"), tag: z.string().regex(/^[0-9a-f]{64}$/).optional() }).safeParse(req.body);
    if (!body.success) return fail(reply, new EngineError("BAD_REQUEST"));
    try {
      return view(engine.book(event, body.data.guestRef, body.data.label, body.data.tag));
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.get("/api/rsvps/:rsvp", async (req, reply) => {
    const r = engine.store.rsvp((req.params as { rsvp: string }).rsvp);
    return r ? view(r) : fail(reply, new EngineError("BAD_REQUEST"));
  });

  /**
   * A wallet that is open asks once and is answered the moment something changes (a decision, a notice, the final state),
   * or after about 25 seconds with nothing new. This is how a released deposit reaches the guest's wallet without waiting for a poll.
   */
  app.get("/api/rsvps/:rsvp/watch", async (req, reply) => {
    const { rsvp } = req.params as { rsvp: string };
    const known = (req.query as { known?: string }).known;
    const digest = (r: RsvpRow) => `${r.state}|${r.pending_to ?? ""}|${engine.store.notices(r.id).length}|${r.decided_at ?? ""}`;
    const first = engine.store.rsvp(rsvp);
    if (!first) return fail(reply, new EngineError("BAD_REQUEST"));
    const end = Date.now() + (options.watchMs ?? 25_000);
    for (;;) {
      const r = engine.store.rsvp(rsvp)!;
      if (known === undefined || digest(r) !== known || Date.now() >= end) return { ...view(r), digest: digest(r) };
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  });

  /** The guest's wallet asks what to lock; a host we do not run is asked, through its tasks, to make the invoice. */
  app.post("/api/rsvps/:rsvp/prepare", async (req, reply) => {
    const r = engine.store.rsvp((req.params as { rsvp: string }).rsvp);
    if (!r) return fail(reply, new EngineError("BAD_REQUEST"));
    try {
      const prep = engine.prepareLock(r.id);
      const ev = engine.store.event(r.event)!;
      const host = engine.store.host(ev.host)!;
      let invoice = r.invoice;
      let preparing = false;
      if (!invoice && host.ours && options.makeOursInvoice) {
        // Making a host's wallet the first time takes minutes, so the answer does not wait for it: the guest asks again.
        let work = making.get(r.id);
        if (!work) {
          work = options.makeOursInvoice(host.id, r.hash, prep.amount, prep.finalExpiryDeltaMs).then((made) => {
            engine.attachInvoice(r.id, made, prep.finalExpiryDeltaMs);
            return made;
          });
          making.set(r.id, work);
          work.catch(() => making.delete(r.id));
        }
        const done = await Promise.race([work, new Promise<null>((resolve) => setTimeout(() => resolve(null), options.prepareWaitMs ?? 20_000))]).catch(() => null);
        invoice = done ?? engine.store.rsvp(r.id)?.invoice ?? null;
        preparing = !invoice;
      } else if (!invoice) engine.store.addTask(host.id, r.id, "invoice", now());
      return { ...prep, invoice, hostMakesInvoice: !host.ours && !invoice, hostPreparing: preparing, network: "CKB testnet" };
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/api/rsvps/:rsvp/paid", async (req, reply) => {
    const r = engine.store.rsvp((req.params as { rsvp: string }).rsvp);
    if (!r) return fail(reply, new EngineError("BAD_REQUEST"));
    try {
      await engine.observeLock(r.id);
      return view(engine.store.rsvp(r.id)!);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/api/rsvps/:rsvp/checkin", async (req, reply) => {
    const body = z.object({ pass: z.object({ event: id, t: z.number().int(), sig: z.string().regex(/^[0-9a-f]{128}$/) }) }).safeParse(req.body);
    if (!body.success) return fail(reply, new EngineError("BAD_REQUEST"));
    const rsvp = (req.params as { rsvp: string }).rsvp;
    try {
      await engine.checkIn(rsvp, body.data.pass);
      return view(engine.store.rsvp(rsvp)!);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/api/rsvps/:rsvp/cancel", async (req, reply) => {
    const rsvp = (req.params as { rsvp: string }).rsvp;
    try {
      await engine.guestCancel(rsvp);
      return view(engine.store.rsvp(rsvp)!);
    } catch (e) {
      return fail(reply, e);
    }
  });

  // ---- host decisions
  const hostOf = (rsvpId: string) => {
    const r = engine.store.rsvp(rsvpId);
    return r ? engine.store.event(r.event)?.host : undefined;
  };

  app.post("/api/rsvps/:rsvp/arrived", async (req, reply) => {
    const rsvp = (req.params as { rsvp: string }).rsvp;
    const host = hostOf(rsvp);
    if (!host || !hostGuard(req, reply, host)) return reply;
    const body = z.object({ mark: z.object({ event: id, rsvp: id, at: z.number().int(), sig: z.string().regex(/^[0-9a-f]{128}$/) }) }).safeParse(req.body);
    if (!body.success) return fail(reply, new EngineError("BAD_REQUEST"));
    try {
      await engine.arrived(rsvp, body.data.mark);
      return view(engine.store.rsvp(rsvp)!);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post("/api/rsvps/:rsvp/waive", async (req, reply) => {
    const rsvp = (req.params as { rsvp: string }).rsvp;
    const host = hostOf(rsvp);
    if (!host || !hostGuard(req, reply, host)) return reply;
    try {
      await engine.waive(rsvp);
      return view(engine.store.rsvp(rsvp)!);
    } catch (e) {
      return fail(reply, e);
    }
  });

  /** The host's wallet gives the engine its access token, so the engine can read the host's invoices. Sealed in the database. */
  app.post("/api/hosts/:host/wallet", async (req, reply) => {
    const { host } = req.params as { host: string };
    if (!hostGuard(req, reply, host)) return reply;
    const body = z.object({ token: z.string().min(20).max(4000) }).safeParse(req.body);
    if (!body.success || !options.sealKey) return fail(reply, new EngineError("BAD_REQUEST"));
    engine.store.setHostWallet(host, sealToken(body.data.token, options.sealKey));
    return { ok: true };
  });

  // ---- the host's wallet: what it has to do next
  app.get("/api/hosts/:host/tasks", async (req, reply) => {
    const { host } = req.params as { host: string };
    if (!hostGuard(req, reply, host)) return reply;
    const tasks = engine.store.openTasks(host).map((t) => {
      const r = engine.store.rsvp(t.rsvp)!;
      const ev = engine.store.event(r.event)!;
      const base = { rsvp: t.rsvp, kind: t.kind, hash: r.hash, since: t.created };
      if (t.kind === "invoice") return { ...base, amount: r.amount ?? ev.deposit, finalExpiryDeltaMs: engine.prepareLockSafe(r.id)?.finalExpiryDeltaMs ?? null };
      if (t.kind === "settle") return { ...base, secret: engine.secretForSettling(t.rsvp) };
      return base;
    });
    const payouts = engine.payouts.toSend(host).map((p) => ({ id: p.id, rsvp: p.rsvp, amount: p.amount, invoice: p.invoice, hash: p.hash }));
    return { tasks, payouts, count: tasks.length + payouts.length };
  });

  app.post("/api/hosts/:host/tasks/done", async (req, reply) => {
    const { host } = req.params as { host: string };
    if (!hostGuard(req, reply, host)) return reply;
    const body = z.object({ rsvp: id, kind: z.enum(["invoice", "cancel", "settle"]), invoice: z.string().max(4000).optional() }).safeParse(req.body);
    if (!body.success) return fail(reply, new EngineError("BAD_REQUEST"));
    const r = engine.store.rsvp(body.data.rsvp);
    if (!r || hostOf(r.id) !== host) return fail(reply, new EngineError("NOT_YOUR_EVENT"));
    if (body.data.kind === "invoice") {
      if (!body.data.invoice) return fail(reply, new EngineError("BAD_REQUEST"));
      const prep = engine.prepareLockSafe(r.id);
      engine.attachInvoice(r.id, body.data.invoice, prep?.finalExpiryDeltaMs ?? 0);
    }
    engine.store.finishTask(r.id, body.data.kind, now());
    await engine.carryOut(r.id, "host").catch(() => undefined);
    return view(engine.store.rsvp(r.id)!);
  });
}

export { newSigningKey, publicKeyOf };
export type { Code };

/** AES-256-GCM for a short text. */
export function sealToken(token: string, keyHex: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyHex.replace(/^0x/, ""), "hex"), iv);
  const body = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

export function openToken(sealed: string, keyHex: string): string {
  const raw = Buffer.from(sealed, "base64");
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyHex.replace(/^0x/, ""), "hex"), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}
