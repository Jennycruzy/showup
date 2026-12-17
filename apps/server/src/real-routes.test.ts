import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { HOUR, newSigningKey } from "@showup/engine";
import { openDb } from "./engine/db.js";
import { Engine } from "./engine/engine.js";
import { FakeNetwork } from "./engine/fake.js";
import { Store } from "./engine/store.js";
import { registerRealRoutes } from "./real-routes.js";

describe("what is real", () => {
  it("counts the bookings by label from our own database", async () => {
    const store = new Store(openDb(":memory:"));
    const engine = new Engine(store, new FakeNetwork(), { sealKey: `0x${"07".repeat(32)}`, signKey: newSigningKey().secretKey, followUp: { stepMs: 1, maxMs: 0 } });
    engine.createHost({ id: "h", name: "H", doorPub: newSigningKey().publicKey });
    const start = Date.now() + 20 * HOUR;
    engine.createEvent({ id: "e", host: "h", title: "T", place: "", start, deposit: 10, spots: 9, grace_min: 5, free_cancel_h: 1, lock_window_h: 24, label: "OURS" });
    engine.book("e", "a", "OURS");
    engine.book("e", "b", "JUDGE");
    engine.book("e", "c", "JUDGE");
    const app = Fastify();
    registerRealRoutes(app, store);
    const body = (await app.inject({ url: "/api/real" })).json();
    expect(body).toMatchObject({ network: "CKB testnet", hosts: 1, proofsPublished: 0, recordDaysOnChain: 0 });
    expect(body.bookings.OURS.total).toBe(1);
    expect(body.bookings.JUDGE.total).toBe(2);
    expect(body.bookings.PUBLIC).toBeUndefined();
  });

  it("states the established-host rule it runs with", async () => {
    const store = new Store(openDb(":memory:"));
    const app = Fastify();
    registerRealRoutes(app, store, { events: 3, guests: 5, days: 1, hosts: 2 });
    expect((await app.inject({ url: "/api/real" })).json().established).toEqual({ events: 3, guests: 5, days: 1, hosts: 2 });
  });
});
