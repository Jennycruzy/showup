import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { HOUR, checkDoorPass, newSigningKey } from "@showup/engine";
import { openDb } from "./engine/db.js";
import { Engine } from "./engine/engine.js";
import { FakeNetwork } from "./engine/fake.js";
import { Store } from "./engine/store.js";
import { OursDoorKeys, registerOursAdmin } from "./ours-admin.js";

const T0 = 1_790_000_000_000;
function setup() {
  const clock = { now: T0 };
  const net = new FakeNetwork(() => clock.now);
  net.oursHosts.add("o1");
  const engine = new Engine(new Store(openDb(":memory:")), net, { sealKey: `0x${"07".repeat(32)}`, signKey: newSigningKey().secretKey, now: () => clock.now, followUp: { stepMs: 1, maxMs: 0 } });
  const dir = mkdtempSync(join(tmpdir(), "ours-"));
  const keys = new OursDoorKeys(join(dir, "keys.json"));
  const app = Fastify();
  registerOursAdmin(app, engine, { adminKey: "admin", keys, now: () => clock.now });
  return { clock, net, engine, keys, app, dir };
}
const admin = { "x-admin-key": "admin" };

describe("hosts we run", () => {
  it("are made only with the admin key", async () => {
    const s = setup();
    expect((await s.app.inject({ method: "POST", url: "/api/admin/ours/hosts", payload: { id: "o1", name: "Ours" } })).statusCode).toBe(401);
    expect((await s.app.inject({ method: "POST", url: "/api/admin/ours/hosts", headers: { "x-admin-key": "nope" }, payload: { id: "o1", name: "Ours" } })).statusCode).toBe(401);
    const ok = await s.app.inject({ method: "POST", url: "/api/admin/ours/hosts", headers: admin, payload: { id: "o1", name: "Ours" } });
    expect(ok.statusCode).toBe(200);
    expect(s.engine.store.host("o1")?.ours).toBe(1);
  });

  it("keep the door key in a private file", async () => {
    const s = setup();
    await s.app.inject({ method: "POST", url: "/api/admin/ours/hosts", headers: admin, payload: { id: "o1", name: "Ours" } });
    expect(statSync(join(s.dir, "keys.json")).mode & 0o777).toBe(0o600);
    expect(new OursDoorKeys(join(s.dir, "keys.json")).secret("o1")).toBeTruthy();
  });

  it("refuse a second host with the same name", async () => {
    const s = setup();
    await s.app.inject({ method: "POST", url: "/api/admin/ours/hosts", headers: admin, payload: { id: "o1", name: "Ours" } });
    expect((await s.app.inject({ method: "POST", url: "/api/admin/ours/hosts", headers: admin, payload: { id: "o1", name: "Ours" } })).statusCode).toBe(409);
  });

  it("make events labelled OURS or JUDGE, for hosts we run only", async () => {
    const s = setup();
    await s.app.inject({ method: "POST", url: "/api/admin/ours/hosts", headers: admin, payload: { id: "o1", name: "Ours" } });
    s.engine.createHost({ id: "real", name: "Real", doorPub: "ab".repeat(32) });
    const body = { id: "e1", title: "Judge Meetup", start: T0 + HOUR, spots: 5, deposit: 10, graceMin: 1, freeCancelH: 0, label: "JUDGE" };
    expect((await s.app.inject({ method: "POST", url: "/api/admin/ours/hosts/o1/events", headers: admin, payload: body })).json()).toEqual({ id: "e1", label: "JUDGE" });
    expect((await s.app.inject({ method: "POST", url: "/api/admin/ours/hosts/real/events", headers: admin, payload: body })).statusCode).toBe(404);
    expect((await s.app.inject({ method: "POST", url: "/api/admin/ours/hosts/o1/events", headers: admin, payload: { ...body, label: "PUBLIC", id: "e2" } })).statusCode).toBe(400);
  });

  it("let the admin waive a deposit of a host we run, and nobody else", async () => {
    const s = setup();
    await s.app.inject({ method: "POST", url: "/api/admin/ours/hosts", headers: admin, payload: { id: "o1", name: "Ours" } });
    await s.app.inject({ method: "POST", url: "/api/admin/ours/hosts/o1/events", headers: admin, payload: { id: "e1", title: "T", start: T0 + 30 * HOUR, spots: 5, deposit: 10, graceMin: 1, freeCancelH: 0 } });
    s.clock.now = T0 + 12 * HOUR;
    const r = s.engine.book("e1", "g", "OURS");
    expect((await s.app.inject({ method: "POST", url: `/api/admin/ours/rsvps/${r.id}/waive`, payload: {} })).statusCode).toBe(401);
    const res = await s.app.inject({ method: "POST", url: `/api/admin/ours/rsvps/${r.id}/waive`, headers: admin, payload: {} });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("NOT_LOCKED");
  });

  it("serve a door code that the engine accepts", async () => {
    const s = setup();
    await s.app.inject({ method: "POST", url: "/api/admin/ours/hosts", headers: admin, payload: { id: "o1", name: "Ours" } });
    await s.app.inject({ method: "POST", url: "/api/admin/ours/hosts/o1/events", headers: admin, payload: { id: "e1", title: "T", start: T0 + HOUR, spots: 5, deposit: 10, graceMin: 1, freeCancelH: 0 } });
    const pass = (await s.app.inject({ url: "/api/ours/events/e1/door" })).json();
    expect(checkDoorPass(pass, "e1", s.engine.store.host("o1")!.door_pub, s.clock.now)).toBe("ok");
    expect((await s.app.inject({ url: "/api/ours/events/none/door" })).statusCode).toBe(404);
  });
});
