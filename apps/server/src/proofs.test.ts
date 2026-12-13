import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { HOUR, newSigningKey, openSecret, signNotice } from "@showup/engine";
import { openDb } from "./engine/db.js";
import { Engine } from "./engine/engine.js";
import { FakeNetwork } from "./engine/fake.js";
import { Store } from "./engine/store.js";
import { registerEngineRoutes } from "./engine-routes.js";
import { hashOfSecret, registerProofRoutes } from "./proofs.js";

const T0 = 1_790_000_000_000;
const START = T0 + 30 * HOUR;
const door = newSigningKey();
const sign = newSigningKey();
const sealKey = `0x${"09".repeat(32)}`;

async function setup() {
  const clock = { now: START - 20 * HOUR };
  const engine = new Engine(new Store(openDb(":memory:")), new FakeNetwork(() => clock.now), { sealKey, signKey: sign.secretKey, now: () => clock.now, followUp: { stepMs: 1, maxMs: 0 } });
  const app = Fastify();
  registerEngineRoutes(app, engine, sign.publicKey, () => clock.now);
  registerProofRoutes(app, engine, sign.publicKey, () => clock.now);
  engine.createHost({ id: "h1", name: "Tunde", doorPub: door.publicKey });
  engine.createEvent({ id: "e1", host: "h1", title: "Meetup", place: "", start: START, spots: 5, deposit: 10, grace_min: 30, free_cancel_h: 1, lock_window_h: 24, label: "OURS" });
  const r = engine.book("e1", "g1", "OURS");
  const row = engine.store.rsvp(r.id)!;
  const secret = openSecret(row.secret_enc, row.hash, sealKey);
  const receipt = signNotice({ rsvp: r.id, hash: row.hash, kind: "released", outcome: "released_checkin", at: clock.now }, sign.secretKey);
  return { app, engine, r, row, secret, receipt };
}
const post = (s: Awaited<ReturnType<typeof setup>>, payload: unknown) => s.app.inject({ method: "POST", url: "/api/public/proofs", payload: payload as object });

describe("a deposit taken after it was released", () => {
  it("is published with the receipt and the secret, and the host's page counts it", async () => {
    const s = await setup();
    const res = await post(s, { receipt: s.receipt, preimage: s.secret });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, host: "h1", count: 1 });
    const page = (await s.app.inject({ url: "/api/hosts/h1/public" })).json();
    expect(page.takenAfterRelease).toBe(1);
    const list = (await s.app.inject({ url: "/api/hosts/h1/proofs" })).json();
    expect(list.count).toBe(1);
    expect(list.proofs[0]).toMatchObject({ hash: s.row.hash, preimage: s.secret });
  });

  it("counts once however often it is published", async () => {
    const s = await setup();
    await post(s, { receipt: s.receipt, preimage: s.secret });
    expect((await post(s, { receipt: s.receipt, preimage: s.secret })).json().count).toBe(1);
  });

  it("is refused with a secret that does not belong to the deposit", async () => {
    const s = await setup();
    const res = await post(s, { receipt: s.receipt, preimage: `0x${"ab".repeat(32)}` });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/does not belong/);
  });

  it("is refused with a receipt we did not sign", async () => {
    const s = await setup();
    const forged = signNotice({ rsvp: s.r.id, hash: s.row.hash, kind: "released", outcome: "released_checkin", at: 1 }, newSigningKey().secretKey);
    expect((await post(s, { receipt: forged, preimage: s.secret })).statusCode).toBe(400);
    expect((await post(s, { receipt: { ...s.receipt, outcome: "released_cancel" }, preimage: s.secret })).statusCode).toBe(400);
  });

  it("is accepted from a check-in receipt, which is a release too", async () => {
    const s = await setup();
    const checkin = signNotice({ rsvp: s.r.id, hash: s.row.hash, kind: "checked_in", outcome: "released_checkin", at: 1 }, sign.secretKey);
    expect((await post(s, { receipt: checkin, preimage: s.secret })).statusCode).toBe(200);
  });

  it("is refused when the receipt is not a release", async () => {
    const s = await setup();
    const claim = signNotice({ rsvp: s.r.id, hash: s.row.hash, kind: "released", outcome: "claimed_noshow", at: 1 }, sign.secretKey);
    const res = await post(s, { receipt: claim, preimage: s.secret });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/not a release/);
  });

  it("is refused for a deposit we never made", async () => {
    const s = await setup();
    const other = `0x${"cd".repeat(32)}`;
    const receipt = signNotice({ rsvp: "nope", hash: hashOfSecret(other), kind: "released", outcome: "released_checkin", at: 1 }, sign.secretKey);
    expect((await post(s, { receipt, preimage: other })).statusCode).toBe(400);
    expect((await post(s, { receipt: { nonsense: true }, preimage: "x" })).statusCode).toBe(400);
  });

  it("shows a host with no proofs as clean", async () => {
    const s = await setup();
    expect((await s.app.inject({ url: "/api/hosts/h1/public" })).json().takenAfterRelease).toBe(0);
    expect((await s.app.inject({ url: "/api/hosts/zz/proofs" })).statusCode).toBe(400);
  });
});
