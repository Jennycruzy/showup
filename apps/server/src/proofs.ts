// The cheat check's public side: a guest whose released deposit was taken anyway publishes the engine's signed release receipt
// and the secret. Anyone can check both: the secret hashes to the payment hash, and the receipt carries the engine's signature.
import type { FastifyInstance } from "fastify";
import { ccc } from "@ckb-ccc/core";
import { verifyNotice, type Notice } from "@showup/engine";
import { z } from "zod";
import type { Engine } from "./engine/engine.js";

const hex = (n: number) => new RegExp(`^(0x)?[0-9a-f]{${n}}$`);
const receiptShape = z.object({ rsvp: z.string().min(1).max(80), hash: z.string().regex(hex(64)), kind: z.enum(["released", "checked_in"]), outcome: z.string().max(40), at: z.number().int(), sig: z.string().regex(hex(128)) });

/** The payment hash of a secret: the network's own hash function (ckb_hash), the same one the invoice names. */
export const hashOfSecret = (secret: string): string => ccc.hashCkb(ccc.bytesFrom(secret.startsWith("0x") ? secret : `0x${secret}`)) as string;

export function registerProofRoutes(app: FastifyInstance, engine: Engine, signPublicKey: string, now: () => number = Date.now): void {
  const refuse = (reply: import("fastify").FastifyReply, message: string) => reply.code(400).send({ error: "BAD_PROOF", message });

  app.post("/api/public/proofs", async (req, reply) => {
    const body = z.object({ receipt: receiptShape, preimage: z.string().regex(hex(64)) }).safeParse(req.body);
    if (!body.success) return refuse(reply, "That is not a release receipt with a secret.");
    const { receipt, preimage } = body.data;
    if (!verifyNotice(receipt as Notice, signPublicKey)) return refuse(reply, "The receipt's signature does not match our published key.");
    if (receipt.kind !== "released" || !receipt.outcome.startsWith("released")) return refuse(reply, "That receipt is not a release.");
    if (hashOfSecret(preimage).toLowerCase() !== receipt.hash.toLowerCase()) return refuse(reply, "That secret does not belong to this deposit.");
    const r = engine.store.rsvp(receipt.rsvp);
    if (!r || r.hash.toLowerCase() !== receipt.hash.toLowerCase()) return refuse(reply, "We have no deposit with that receipt.");
    const ev = engine.store.event(r.event)!;
    engine.store.addProof({ hash: r.hash, rsvp: r.id, event: ev.id, host: ev.host, receipt, preimage }, now());
    return { ok: true, host: ev.host, count: engine.store.proofsOf(ev.host).length };
  });

  app.get("/api/hosts/:host/proofs", async (req, reply) => {
    const { host } = req.params as { host: string };
    if (!engine.store.host(host)) return reply.code(400).send({ error: "BAD_REQUEST", message: "That request is not allowed." });
    const proofs = engine.store.proofsOf(host);
    return { host, count: proofs.length, proofs };
  });
}
