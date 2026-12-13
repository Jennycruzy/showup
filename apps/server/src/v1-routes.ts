// The API for other booking systems: a host gets a key, creates bookings with it, and can ask to be told of every change by webhook.
import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { checkHostAuth } from "@showup/engine";
import { z } from "zod";
import type { Engine } from "./engine/engine.js";
import { safeUrl } from "./webhooks.js";

const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

export interface V1Options {
  publicBaseUrl: string;
  now?: () => number;
  resolve?: (host: string) => Promise<string[]>;
}

export function registerV1Routes(app: FastifyInstance, engine: Engine, options: V1Options): void {
  const now = options.now ?? Date.now;

  const hostAuth = (req: FastifyRequest, reply: FastifyReply, hostId: string): boolean => {
    const host = engine.store.host(hostId);
    if (!host || !checkHostAuth(req.headers["x-host-auth"] as string | undefined, hostId, host.door_pub, now())) {
      void reply.code(401).send({ error: "NOT_YOUR_EVENT", message: "That is not your event." });
      return false;
    }
    return true;
  };

  /** A key for another system to book with. Shown once: only its hash is kept. */
  app.post("/api/hosts/:host/api-key", async (req, reply) => {
    const { host } = req.params as { host: string };
    if (!hostAuth(req, reply, host)) return reply;
    const key = `sk_${randomBytes(24).toString("hex")}`;
    engine.store.setApiKey(host, hashKey(key));
    return { key, note: "Keep this key. It is shown once; a new key replaces it." };
  });

  app.post("/api/hosts/:host/webhook", async (req, reply) => {
    const { host } = req.params as { host: string };
    if (!hostAuth(req, reply, host)) return reply;
    const body = z.object({ url: z.string().max(500).nullable() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "BAD_REQUEST", message: "That request is not allowed." });
    if (body.data.url === null) {
      engine.store.setWebhook(host, null);
      return { url: null };
    }
    const safe = await safeUrl(body.data.url, options.resolve);
    if (!safe) return reply.code(400).send({ error: "BAD_URL", message: "A webhook address must be https and public: not a local or private address." });
    engine.store.setWebhook(host, safe.toString());
    return { url: safe.toString() };
  });

  const keyHost = (req: FastifyRequest): string | undefined => {
    const m = /^Bearer (sk_[0-9a-f]{48})$/.exec(String(req.headers.authorization ?? ""));
    return m ? engine.store.hostByApiKey(hashKey(m[1]!))?.id : undefined;
  };

  /** Books a spot on one of the host's events from another system. The guest then locks the deposit at the link. */
  app.post("/api/v1/bookings", async (req, reply) => {
    const host = keyHost(req);
    if (!host) return reply.code(401).send({ error: "NOT_YOUR_EVENT", message: "That key is not valid." });
    const body = z.object({ event: z.string().min(1).max(80), guestRef: z.string().min(1).max(80).optional() }).safeParse(req.body);
    const ev = body.success ? engine.store.event(body.data.event) : undefined;
    if (!body.success || !ev || ev.host !== host) return reply.code(400).send({ error: "BAD_REQUEST", message: "That event is not one of yours." });
    try {
      const r = engine.book(ev.id, body.data.guestRef ?? `api-${randomBytes(6).toString("hex")}`, "PUBLIC");
      return { rsvp: r.id, state: r.state, lockUrl: `${options.publicBaseUrl}/app/lock/${r.id}`, network: "CKB testnet" };
    } catch (error) {
      return reply.code(409).send({ error: (error as { code?: string }).code ?? "BAD_REQUEST", message: (error as Error).message });
    }
  });

  app.get("/api/v1/bookings/:rsvp", async (req, reply) => {
    const host = keyHost(req);
    if (!host) return reply.code(401).send({ error: "NOT_YOUR_EVENT", message: "That key is not valid." });
    const r = engine.store.rsvp((req.params as { rsvp: string }).rsvp);
    const ev = r ? engine.store.event(r.event) : undefined;
    if (!r || !ev || ev.host !== host) return reply.code(404).send({ error: "BAD_REQUEST", message: "There is no such booking." });
    return { rsvp: r.id, event: ev.id, state: r.state, decision: r.pending_to, label: r.label, network: "CKB testnet" };
  });
}
