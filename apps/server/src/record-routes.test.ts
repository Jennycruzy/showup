import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { HOUR, MINUTE, makeDoorPass, newSigningKey } from "@showup/engine";
import { openDb } from "./engine/db.js";
import { Engine } from "./engine/engine.js";
import { FakeNetwork } from "./engine/fake.js";
import { Store } from "./engine/store.js";
import { Recorder } from "./record.js";
import { registerRecordRoutes } from "./record-routes.js";

const DAY1 = Date.UTC(2026, 11, 13, 0, 0, 0);
const doorKey = newSigningKey();

async function setup() {
  const clock = { now: DAY1 + 6 * HOUR };
  const net = new FakeNetwork(() => clock.now);
  net.oursHosts.add("h1");
  const store = new Store(openDb(":memory:"));
  const engine = new Engine(store, net, { sealKey: `0x${"07".repeat(32)}`, signKey: newSigningKey().secretKey, now: () => clock.now, followUp: { stepMs: 1, maxMs: 0 } });
  engine.createHost({ id: "h1", name: "Tunde", doorPub: doorKey.publicKey, ours: true });
  const start = DAY1 + 20 * HOUR;
  engine.createEvent({ id: "e1", host: "h1", title: "Meetup", place: "", start, deposit: 10, spots: 5, grace_min: 30, free_cancel_h: 1, lock_window_h: 24, label: "OURS" });
  const r = engine.book("e1", "a", "OURS");
  const prep = engine.prepareLock(r.id);
  net.make(prep.hash);
  engine.attachInvoice(r.id, "inv", prep.finalExpiryDeltaMs);
  net.guestPays(prep.hash);
  await engine.observeLock(r.id);
  clock.now = start - 5 * MINUTE;
  await engine.checkIn(r.id, makeDoorPass("e1", clock.now, doorKey.secretKey));
  clock.now = DAY1 + 30 * HOUR;
  const recorder = new Recorder(store, async () => ({ txHash: "0xabc", index: 0, capacity: 1n }), () => clock.now);
  const app = Fastify();
  registerRecordRoutes(app, store, recorder, { adminKey: "k".repeat(20), now: () => clock.now });
  return { app, recorder, hash: prep.hash };
}

describe("a host's public record", () => {
  it("lists the written days with a link to the cell, and serves the rows of a day", async () => {
    const s = await setup();
    await s.recorder.catchUp();
    const list = (await s.app.inject({ url: "/api/hosts/h1/record" })).json();
    expect(list.days).toHaveLength(1);
    expect(list.days[0]).toMatchObject({ day: "2026-12-13", rows: 1, tx: "0xabc", counts: { released: 1, claimed: 0, waived: 0 } });
    expect(list.days[0].explorer).toContain("/transaction/0xabc");
    const day = (await s.app.inject({ url: "/h/h1/record/2026-12-13.json" })).json();
    expect(day.rows).toEqual([{ booking: s.hash, outcome: "released", at: expect.any(Number) }]);
    expect(day.cell).toMatchObject({ tx: "0xabc", root: list.days[0].root });
  });

  it("serves the rows of a day that has no cell yet, saying so", async () => {
    const s = await setup();
    const day = (await s.app.inject({ url: "/h/h1/record/2026-12-13.json" })).json();
    expect(day.rows).toHaveLength(1);
    expect(day.cell).toBeNull();
  });

  it("refuses an unknown host and a day that is not a date", async () => {
    const s = await setup();
    expect((await s.app.inject({ url: "/api/hosts/nobody/record" })).statusCode).toBe(404);
    expect((await s.app.inject({ url: "/h/h1/record/yesterday.json" })).statusCode).toBe(404);
  });

  it("writes a day on request, for the admin only", async () => {
    const s = await setup();
    const body = { host: "h1", day: "2026-12-13" };
    expect((await s.app.inject({ method: "POST", url: "/api/admin/record/publish", payload: body })).statusCode).toBe(401);
    const res = await s.app.inject({ method: "POST", url: "/api/admin/record/publish", headers: { "x-admin-key": "k".repeat(20) }, payload: body });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ txHash: "0xabc", rows: 1 });
    expect((await s.app.inject({ method: "POST", url: "/api/admin/record/publish", headers: { "x-admin-key": "k".repeat(20) }, payload: { host: "h1", day: "2026-12-20" } })).json().message).toMatch(/Nothing happened/);
  });
});
