import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { HOUR, makeHostAuth, newSigningKey, verifyWebhook } from "@showup/engine";
import { openDb } from "./engine/db.js";
import { Engine } from "./engine/engine.js";
import { FakeNetwork } from "./engine/fake.js";
import { Store } from "./engine/store.js";
import { registerV1Routes } from "./v1-routes.js";
import { Webhooks, isPrivateAddress, safeUrl } from "./webhooks.js";

const T0 = 1_790_000_000_000;
const door = newSigningKey();
const sign = newSigningKey();

function setup() {
  const clock = { now: T0 };
  const store = new Store(openDb(":memory:"));
  const engine = new Engine(store, new FakeNetwork(() => clock.now), { sealKey: `0x${"07".repeat(32)}`, signKey: sign.secretKey, now: () => clock.now, followUp: { stepMs: 1, maxMs: 0 } });
  engine.createHost({ id: "h1", name: "Tunde", doorPub: door.publicKey });
  engine.createHost({ id: "h2", name: "Other", doorPub: newSigningKey().publicKey });
  engine.createEvent({ id: "e1", host: "h1", title: "Meetup", place: "", start: T0 + 20 * HOUR, deposit: 10, spots: 5, grace_min: 30, free_cancel_h: 1, lock_window_h: 24, label: "PUBLIC" });
  engine.createEvent({ id: "e2", host: "h2", title: "Theirs", place: "", start: T0 + 20 * HOUR, deposit: 10, spots: 5, grace_min: 30, free_cancel_h: 1, lock_window_h: 24, label: "PUBLIC" });
  const app = Fastify();
  registerV1Routes(app, engine, { publicBaseUrl: "https://site.test", now: () => clock.now, resolve: async () => ["93.184.216.34"] });
  const auth = () => ({ "x-host-auth": makeHostAuth("h1", clock.now, door.secretKey) });
  return { app, engine, store, clock, auth };
}

describe("the key and the bookings", () => {
  it("gives a host a key once, and books on that host's events with it", async () => {
    const s = setup();
    expect((await s.app.inject({ method: "POST", url: "/api/hosts/h1/api-key" })).statusCode).toBe(401);
    const { key } = (await s.app.inject({ method: "POST", url: "/api/hosts/h1/api-key", headers: s.auth() })).json();
    expect(key).toMatch(/^sk_[0-9a-f]{48}$/);
    const res = await s.app.inject({ method: "POST", url: "/api/v1/bookings", headers: { authorization: `Bearer ${key}` }, payload: { event: "e1", guestRef: "crm-17" } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ state: "booked", network: "CKB testnet" });
    expect(res.json().lockUrl).toBe(`https://site.test/app/lock/${res.json().rsvp}`);
    const view = (await s.app.inject({ url: `/api/v1/bookings/${res.json().rsvp}`, headers: { authorization: `Bearer ${key}` } })).json();
    expect(view).toMatchObject({ event: "e1", state: "booked" });
  });

  it("refuses a wrong key, and an event that belongs to another host", async () => {
    const s = setup();
    const { key } = (await s.app.inject({ method: "POST", url: "/api/hosts/h1/api-key", headers: s.auth() })).json();
    expect((await s.app.inject({ method: "POST", url: "/api/v1/bookings", payload: { event: "e1" } })).statusCode).toBe(401);
    expect((await s.app.inject({ method: "POST", url: "/api/v1/bookings", headers: { authorization: `Bearer sk_${"0".repeat(48)}` }, payload: { event: "e1" } })).statusCode).toBe(401);
    expect((await s.app.inject({ method: "POST", url: "/api/v1/bookings", headers: { authorization: `Bearer ${key}` }, payload: { event: "e2" } })).statusCode).toBe(400);
  });

  it("replaces the key when a new one is made, and never keeps the key itself", async () => {
    const s = setup();
    const first = (await s.app.inject({ method: "POST", url: "/api/hosts/h1/api-key", headers: s.auth() })).json().key;
    const second = (await s.app.inject({ method: "POST", url: "/api/hosts/h1/api-key", headers: s.auth() })).json().key;
    expect((await s.app.inject({ method: "POST", url: "/api/v1/bookings", headers: { authorization: `Bearer ${first}` }, payload: { event: "e1" } })).statusCode).toBe(401);
    expect((await s.app.inject({ method: "POST", url: "/api/v1/bookings", headers: { authorization: `Bearer ${second}` }, payload: { event: "e1" } })).statusCode).toBe(200);
    expect(JSON.stringify(s.store.db.prepare("select * from hosts").all())).not.toContain(second);
  });
});

describe("webhooks", () => {
  it("accept only public https addresses", async () => {
    const s = setup();
    const set = (url: string | null) => s.app.inject({ method: "POST", url: "/api/hosts/h1/webhook", headers: s.auth(), payload: { url } });
    expect((await set("https://hooks.example.com/showup")).json().url).toBe("https://hooks.example.com/showup");
    for (const bad of ["http://hooks.example.com/x", "https://localhost/x", "https://127.0.0.1/x", "https://192.168.1.5/x", "https://user:pw@hooks.example.com/x", "not a url"]) expect((await set(bad)).statusCode, bad).toBe(400);
    expect((await set(null)).json().url).toBeNull();
    expect(s.store.webhookOf("h1")).toBeNull();
  });

  it("tell what private addresses are", async () => {
    for (const ip of ["10.1.2.3", "127.0.0.1", "172.20.0.1", "192.168.0.9", "169.254.1.1", "::1", "fd00::1", "100.64.0.1"]) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "8.8.8.8", "2606:4700::1111"]) expect(isPrivateAddress(ip), ip).toBe(false);
    expect(await safeUrl("https://internal.example.com/x", async () => ["10.0.0.4"])).toBeNull();
  });

  it("send a signed message at every change, which the receiver can check with the published key", async () => {
    const s = setup();
    const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
    const hooks = new Webhooks(s.store, { signKey: sign.secretKey, resolve: async () => ["93.184.216.34"], now: () => s.clock.now, backoffMs: [1, 1], fetcher: (async (url: URL, init: RequestInit) => {
      sent.push({ url: String(url), headers: init.headers as Record<string, string>, body: String(init.body) });
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch });
    hooks.attach();
    s.store.setWebhook("h1", "https://hooks.example.com/showup");
    const r = s.engine.book("e1", "g1", "PUBLIC");
    s.store.move(r.id, "expired_unlocked", "test", "freed", s.clock.now);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent).toHaveLength(1);
    const msg = JSON.parse(sent[0]!.body);
    expect(msg).toMatchObject({ type: "rsvp.state", rsvp: r.id, event: "e1", host: "h1", from: "booked", state: "expired_unlocked" });
    expect(verifyWebhook(sent[0]!.headers["x-showup-timestamp"]!, sent[0]!.body, sent[0]!.headers["x-showup-signature"]!, sign.publicKey)).toBe(true);
    expect(verifyWebhook(sent[0]!.headers["x-showup-timestamp"]!, sent[0]!.body + " ", sent[0]!.headers["x-showup-signature"]!, sign.publicKey)).toBe(false);
    expect(s.store.db.prepare("select status, attempts from webhook_log").all()).toEqual([{ status: "200", attempts: 1 }]);
  });

  it("try again twice when the receiver is down, and say what happened", async () => {
    const s = setup();
    let calls = 0;
    const hooks = new Webhooks(s.store, { signKey: sign.secretKey, resolve: async () => ["93.184.216.34"], backoffMs: [1, 1], fetcher: (async () => (calls++, new Response("no", { status: 503 }))) as unknown as typeof fetch });
    hooks.attach();
    s.store.setWebhook("h1", "https://hooks.example.com/showup");
    const r = s.engine.book("e1", "g1", "PUBLIC");
    s.store.move(r.id, "expired_unlocked", "test", "freed", s.clock.now);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(calls).toBe(3);
    expect(s.store.db.prepare("select status, attempts from webhook_log").all()).toEqual([{ status: "503", attempts: 3 }]);
  });

  it("send nothing for a host without a webhook, and refuse an address that turned private", async () => {
    const s = setup();
    let calls = 0;
    const hooks = new Webhooks(s.store, { signKey: sign.secretKey, resolve: async () => ["10.0.0.9"], backoffMs: [1, 1], fetcher: (async () => (calls++, new Response("ok"))) as unknown as typeof fetch });
    hooks.attach();
    const r = s.engine.book("e1", "g1", "PUBLIC");
    s.store.move(r.id, "expired_unlocked", "test", "freed", s.clock.now);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toBe(0);
    const r2 = s.engine.book("e1", "g2", "PUBLIC");
    s.store.setWebhook("h1", "https://hooks.example.com/showup");
    s.store.move(r2.id, "expired_unlocked", "test", "freed", s.clock.now);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toBe(0);
    expect(s.store.db.prepare("select status from webhook_log").all()).toEqual([{ status: "refused: not a public https address" }]);
  });
});
