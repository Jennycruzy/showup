import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { HOUR, MINUTE, makeArrivedMark, makeDoorPass, makeHostAuth, newSigningKey, verifyNotice, type Notice } from "@showup/engine";
import { openDb } from "./engine/db.js";
import { Engine } from "./engine/engine.js";
import { FakeNetwork } from "./engine/fake.js";
import { Store } from "./engine/store.js";
import { RULE_TEXT, openToken, registerEngineRoutes } from "./engine-routes.js";

const T0 = 1_790_000_000_000;
const START = T0 + 30 * HOUR;
const door = newSigningKey();
const sign = newSigningKey();
const sealKey = `0x${"07".repeat(32)}`;

async function setup() {
  const clock = { now: START - 20 * HOUR };
  const net = new FakeNetwork(() => clock.now);
  const engine = new Engine(new Store(openDb(":memory:")), net, { sealKey, signKey: sign.secretKey, now: () => clock.now, followUp: { stepMs: 1, maxMs: 0 } });
  const app = Fastify();
  registerEngineRoutes(app, engine, sign.publicKey, () => clock.now);
  const auth = () => ({ "x-host-auth": makeHostAuth("h1", clock.now, door.secretKey) });
  await app.inject({ method: "POST", url: "/api/hosts", payload: { id: "h1", name: "Tunde", doorPub: door.publicKey } });
  const made = await app.inject({ method: "POST", url: "/api/hosts/h1/events", headers: auth(), payload: { id: "e1", title: "Meetup", place: "Lagos", start: START, spots: 3, deposit: 300, graceMin: 30, freeCancelH: 24 } });
  return { clock, net, engine, app, auth, made };
}
const post = (s: Awaited<ReturnType<typeof setup>>, url: string, payload: unknown = {}, headers: Record<string, string> = {}) => s.app.inject({ method: "POST", url, payload: payload as object, headers });

describe("hosts and events", () => {
  it("creates an event only for the host who signs", async () => {
    const s = await setup();
    expect(s.made.statusCode).toBe(200);
    const stranger = await post(s, "/api/hosts/h1/events", { title: "x", start: START, spots: 1, deposit: 1, graceMin: 1, freeCancelH: 1 });
    expect(stranger.statusCode).toBe(401);
    const wrong = await post(s, "/api/hosts/h1/events", { title: "x", start: START, spots: 1, deposit: 1, graceMin: 1, freeCancelH: 1 }, { "x-host-auth": makeHostAuth("h1", s.clock.now, newSigningKey().secretKey) });
    expect(wrong.statusCode).toBe(401);
  });

  it("shows the event with the rule in plain words and spots left", async () => {
    const s = await setup();
    const body = (await s.app.inject({ url: "/api/events/e1" })).json();
    expect(body).toMatchObject({ title: "Meetup", spots: 3, spotsLeft: 3, deposit: 300, network: "CKB testnet" });
    expect(body.rule).toEqual(RULE_TEXT);
  });

  it("lets the host set when the lock window closes and the door opens", async () => {
    const s = await setup();
    const made = await post(s, "/api/hosts/h1/events", { id: "e2", title: "Soon", start: START, spots: 2, deposit: 5, graceMin: 10, freeCancelH: 0, lockCloseMin: 5, doorOpenMin: 60 }, s.auth());
    expect(made.statusCode).toBe(200);
    expect(s.engine.store.event("e2")).toMatchObject({ lock_close_min: 5, door_open_min: 60 });
    expect((await post(s, "/api/hosts/h1/events", { title: "x", start: START, spots: 2, deposit: 5, graceMin: 10, freeCancelH: 0, lockCloseMin: 999 }, s.auth())).statusCode).toBe(400);
  });

  it("refuses a bad event body", async () => {
    const s = await setup();
    expect((await post(s, "/api/hosts/h1/events", { title: "", start: 1 }, s.auth())).statusCode).toBe(400);
  });

  it("publishes the engine's signing key", async () => {
    const s = await setup();
    expect((await s.app.inject({ url: "/.well-known/showup-engine.json" })).json()).toMatchObject({ publicKey: sign.publicKey, algorithm: "ed25519" });
  });
});

describe("the host's guest list", () => {
  it("shows every spot to the host who owns the event, and to nobody else", async () => {
    const s = await setup();
    await post(s, "/api/events/e1/rsvp", { guestRef: "g1", label: "OURS" });
    await post(s, "/api/events/e1/rsvp", { guestRef: "g2" });
    const list = (await s.app.inject({ url: "/api/events/e1/guests", headers: s.auth() })).json();
    expect(list.count).toBe(2);
    expect(list.guests.map((g: { label: string }) => g.label).sort()).toEqual(["OURS", "PUBLIC"]);
    expect(list.guests[0]).toMatchObject({ state: "booked", refundWaiting: false });
    expect((await s.app.inject({ url: "/api/events/e1/guests" })).statusCode).toBe(401);
    const other = { "x-host-auth": makeHostAuth("h1", s.clock.now, newSigningKey().secretKey) };
    expect((await s.app.inject({ url: "/api/events/e1/guests", headers: other })).statusCode).toBe(401);
    expect((await s.app.inject({ url: "/api/events/nope/guests", headers: s.auth() })).statusCode).toBe(400);
    expect((await post(s, "/api/events/nope/cancel", {}, s.auth())).statusCode).toBe(400);
  });
});

describe("sharing no-show money", () => {
  async function twoGuests(s: Awaited<ReturnType<typeof setup>>) {
    const ids: string[] = [];
    for (const g of ["came", "noshow"]) {
      const r = (await post(s, "/api/events/e1/rsvp", { guestRef: g, label: "OURS" })).json();
      const prep = (await post(s, `/api/rsvps/${r.id}/prepare`)).json();
      s.net.make(prep.hash);
      await post(s, "/api/hosts/h1/tasks/done", { rsvp: r.id, kind: "invoice", invoice: `inv-${g}` }, s.auth());
      s.net.guestPays(prep.hash);
      await post(s, `/api/rsvps/${r.id}/paid`);
      ids.push(r.id);
    }
    return ids as [string, string];
  }
  const ready = (sizes = [1, 1, 5]) => ({ invoices: sizes.map((amount, i) => ({ amount, invoice: `invoice-${amount}-${i}-xxxxxxxx`, hash: `0x${(amount * 100 + i).toString(16).padStart(64, "0")}` })) });

  it("takes ready invoices only from a guest who came", async () => {
    const s = await setup();
    const [came, noshow] = await twoGuests(s);
    expect((await post(s, `/api/rsvps/${came}/payout-invoices`, ready())).statusCode).toBe(409);
    s.clock.now = START + 5 * MINUTE;
    await post(s, `/api/rsvps/${came}/checkin`, { pass: makeDoorPass("e1", s.clock.now, door.secretKey) });
    const ok = await post(s, `/api/rsvps/${came}/payout-invoices`, ready());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().added).toBe(3);
    expect((await post(s, `/api/rsvps/${came}/payout-invoices`, { invoices: [{ amount: 7, invoice: "x".repeat(20), hash: `0x${"1".repeat(64)}` }] })).statusCode).toBe(400);
    expect((await post(s, `/api/rsvps/${noshow}/payout-invoices`, ready())).statusCode).toBe(409);
    expect((await post(s, "/api/rsvps/nope/payout-invoices", ready())).statusCode).toBe(400);
  });

  it("shows the split and gives the host's wallet the payments after the no-show's deposit is settled", async () => {
    const s = await setup();
    const [came, noshow] = await twoGuests(s);
    s.clock.now = START + 5 * MINUTE;
    await post(s, `/api/rsvps/${came}/checkin`, { pass: makeDoorPass("e1", s.clock.now, door.secretKey) });
    s.net.hostCancels(s.engine.store.rsvp(came)!.hash);
    await post(s, "/api/hosts/h1/tasks/done", { rsvp: came, kind: "cancel" }, s.auth());
    await post(s, `/api/rsvps/${came}/payout-invoices`, ready([5, 5, 1, 1, 1]));
    s.clock.now = START + HOUR;
    await s.engine.tick(); // the no-show is decided; the host's wallet has to settle it
    expect((await s.app.inject({ url: "/api/events/e1/payouts" })).json()).toMatchObject({ planned: false });
    const tasks = (await s.app.inject({ url: "/api/hosts/h1/tasks", headers: s.auth() })).json();
    const settle = tasks.tasks.find((t: { kind: string }) => t.kind === "settle");
    expect(settle).toBeTruthy();
    s.net.hostSettles(s.engine.store.rsvp(noshow)!.hash);
    await post(s, "/api/hosts/h1/tasks/done", { rsvp: noshow, kind: "settle" }, s.auth());
    await s.engine.tick();
    const split = (await s.app.inject({ url: "/api/events/e1/payouts" })).json();
    expect(split).toMatchObject({ planned: true, mode: "half", pool: 300, attendees: 1, each: 150, hostPart: 150 });
    const after = (await s.app.inject({ url: "/api/hosts/h1/tasks", headers: s.auth() })).json();
    expect(after.payouts.reduce((t: number, p: { amount: number }) => t + p.amount, 0)).toBe(13); // only 13 CKB of ready invoices
    expect(split.owed).toBe(150);
    const first = after.payouts[0];
    expect((await post(s, "/api/hosts/h1/payouts/done", { id: first.id }, s.auth())).json().ok).toBe(true);
    expect((await post(s, "/api/hosts/h1/payouts/done", { id: first.id }, s.auth())).json().ok).toBe(false);
    expect((await s.app.inject({ url: `/api/rsvps/${came}` })).json().payout.amount).toBe(150);
    expect((await s.app.inject({ url: "/api/hosts/h1/public" })).json().splits.events).toBe(1);
  });

  it("shows what is owed while the host's wallet is still closed", async () => {
    const s = await setup();
    const [came] = await twoGuests(s);
    s.clock.now = START + 5 * MINUTE;
    await post(s, `/api/rsvps/${came}/checkin`, { pass: makeDoorPass("e1", s.clock.now, door.secretKey) });
    s.clock.now = START + HOUR;
    await s.engine.tick(); // the no-show is decided; the host's wallet has not settled it
    const split = (await s.app.inject({ url: "/api/events/e1/payouts" })).json();
    expect(split.planned).toBe(false);
    expect(split.expected).toMatchObject({ pool: 300, attendees: 1, each: 150, mode: "half" });
    const guest = (await s.app.inject({ url: `/api/rsvps/${came}` })).json();
    expect(guest.payoutExpected).toEqual({ amount: 150 });
    expect(guest.payout.amount).toBe(0);
  });

  it("takes the setting when the event is made, and shows it", async () => {
    const s = await setup();
    await post(s, "/api/hosts/h1/events", { id: "e3", title: "Mine", start: START, spots: 2, deposit: 5, graceMin: 10, freeCancelH: 0, noShowTo: "came" }, s.auth());
    expect((await s.app.inject({ url: "/api/events/e3" })).json().noShowTo).toBe("came");
    expect((await s.app.inject({ url: "/api/events/e1" })).json().noShowTo).toBe("half");
    expect((await post(s, "/api/hosts/h1/events", { id: "e4", title: "x", start: START, spots: 2, deposit: 5, graceMin: 10, freeCancelH: 0, noShowTo: "everyone" }, s.auth())).statusCode).toBe(400);
  });
});

describe("a guest's journey", () => {
  it("books, prepares, pays, locks and checks in", async () => {
    const s = await setup();
    const r = (await post(s, "/api/events/e1/rsvp", { guestRef: "g1", label: "JUDGE" })).json();
    expect(r).toMatchObject({ state: "booked", label: "JUDGE", network: "CKB testnet" });
    const prep = (await post(s, `/api/rsvps/${r.id}/prepare`)).json();
    expect(prep).toMatchObject({ amount: 300, hostMakesInvoice: true });
    s.net.make(prep.hash);
    // the host's wallet makes the invoice when it processes its tasks
    const tasks = (await s.app.inject({ url: "/api/hosts/h1/tasks", headers: s.auth() })).json();
    expect(tasks.tasks[0]).toMatchObject({ kind: "invoice", hash: prep.hash, amount: 300 });
    await post(s, "/api/hosts/h1/tasks/done", { rsvp: r.id, kind: "invoice", invoice: "inv-1" }, s.auth());
    s.net.guestPays(prep.hash);
    expect((await post(s, `/api/rsvps/${r.id}/paid`)).json().state).toBe("locked");
    s.clock.now = START + 5 * MINUTE;
    const pass = makeDoorPass("e1", s.clock.now, door.secretKey);
    const done = (await post(s, `/api/rsvps/${r.id}/checkin`, { pass })).json();
    // The decision and the signed notice are there at once; the money is free when the host's wallet (the door page) signs the removal.
    expect(done).toMatchObject({ state: "locked", decision: "released_checkin", refundWaiting: true });
    expect(verifyNotice(done.notices[0] as Notice, sign.publicKey)).toBe(true);
    s.net.hostCancels(prep.hash);
    const finished = (await post(s, "/api/hosts/h1/tasks/done", { rsvp: r.id, kind: "cancel" }, s.auth())).json();
    expect(finished.state).toBe("released_checkin");
  });

  it("says the cancel outcome before the tap and pays the host for a late cancel", async () => {
    const s = await setup();
    s.net.oursHosts.add("h1");
    s.engine.store.db.prepare("update hosts set ours = 1 where id = 'h1'").run();
    const r = (await post(s, "/api/events/e1/rsvp", { guestRef: "g1" })).json();
    const prep = (await post(s, `/api/rsvps/${r.id}/prepare`)).json();
    s.net.make(prep.hash);
    s.engine.attachInvoice(r.id, "inv", prep.finalExpiryDeltaMs);
    s.net.guestPays(prep.hash);
    await post(s, `/api/rsvps/${r.id}/paid`);
    s.clock.now = START - 2 * HOUR;
    expect((await s.app.inject({ url: `/api/rsvps/${r.id}` })).json().cancelWould).toBe("claimed");
    expect((await post(s, `/api/rsvps/${r.id}/cancel`)).json().state).toBe("claimed_late_cancel");
  });

  it("refuses a door code that is old with the plain sentence", async () => {
    const s = await setup();
    s.engine.store.db.prepare("update hosts set ours = 1 where id = 'h1'").run();
    s.net.oursHosts.add("h1");
    const r = (await post(s, "/api/events/e1/rsvp", { guestRef: "g1" })).json();
    const prep = (await post(s, `/api/rsvps/${r.id}/prepare`)).json();
    s.net.make(prep.hash);
    s.engine.attachInvoice(r.id, "inv", prep.finalExpiryDeltaMs);
    s.net.guestPays(prep.hash);
    await post(s, `/api/rsvps/${r.id}/paid`);
    s.clock.now = START + MINUTE;
    const old = makeDoorPass("e1", s.clock.now - 10 * MINUTE, door.secretKey);
    const res = await post(s, `/api/rsvps/${r.id}/checkin`, { pass: old });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "CODE_OLD", message: "That door code has changed. Scan the one on the screen now." });
  });

  it("makes the invoice itself for a host whose wallet we run", async () => {
    const s = await setup();
    s.engine.store.db.prepare("update hosts set ours = 1 where id = 'h1'").run();
    const app = Fastify();
    const made: string[] = [];
    registerEngineRoutes(app, s.engine, sign.publicKey, () => s.clock.now, { makeOursInvoice: async (_h, hash) => (made.push(hash), `inv-${hash.slice(0, 8)}`) });
    const r = (await app.inject({ method: "POST", url: "/api/events/e1/rsvp", payload: { guestRef: "g1" } })).json();
    const prep = (await app.inject({ method: "POST", url: `/api/rsvps/${r.id}/prepare`, payload: {} })).json();
    expect(prep.hostMakesInvoice).toBe(false);
    expect(prep.invoice).toBe(`inv-${prep.hash.slice(0, 8)}`);
    expect(made).toEqual([prep.hash]);
    expect(s.engine.store.rsvp(r.id)?.invoice).toBe(prep.invoice);
  });

  it("answers 'still preparing' while a host wallet we run is being made, and gives the invoice when it is ready", async () => {
    const s = await setup();
    s.engine.store.db.prepare("update hosts set ours = 1 where id = 'h1'").run();
    const app = Fastify();
    let release!: (v: string) => void;
    const slow = new Promise<string>((resolve) => (release = resolve));
    let calls = 0;
    registerEngineRoutes(app, s.engine, sign.publicKey, () => s.clock.now, { prepareWaitMs: 20, makeOursInvoice: async () => (calls++, slow) });
    const r = (await app.inject({ method: "POST", url: "/api/events/e1/rsvp", payload: { guestRef: "g1" } })).json();
    const first = (await app.inject({ method: "POST", url: `/api/rsvps/${r.id}/prepare`, payload: {} })).json();
    expect(first).toMatchObject({ hostPreparing: true, invoice: null, hostMakesInvoice: false });
    release("inv-ready");
    await new Promise((res) => setTimeout(res, 10));
    const second = (await app.inject({ method: "POST", url: `/api/rsvps/${r.id}/prepare`, payload: {} })).json();
    expect(second).toMatchObject({ hostPreparing: false, invoice: "inv-ready" });
    expect(calls).toBe(1);
  });

  it("answers a watching wallet the moment the deposit changes", async () => {
    const s = await setup();
    const r = (await post(s, "/api/events/e1/rsvp", { guestRef: "g1" })).json();
    const app = Fastify();
    registerEngineRoutes(app, s.engine, sign.publicKey, () => s.clock.now, { watchMs: 2000 });
    const first = (await app.inject({ url: `/api/rsvps/${r.id}/watch` })).json();
    expect(first.digest).toBeTruthy();
    const waiting = app.inject({ url: `/api/rsvps/${r.id}/watch?known=${encodeURIComponent(first.digest)}` });
    setTimeout(() => s.engine.store.move(r.id, "expired_unlocked", "test", "changed", s.clock.now), 150);
    const t0 = Date.now();
    const next = (await waiting).json();
    expect(next.state).toBe("expired_unlocked");
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("gives up waiting after the time is up and returns what it has", async () => {
    const s = await setup();
    const r = (await post(s, "/api/events/e1/rsvp", { guestRef: "g1" })).json();
    const app = Fastify();
    registerEngineRoutes(app, s.engine, sign.publicKey, () => s.clock.now, { watchMs: 250 });
    const first = (await app.inject({ url: `/api/rsvps/${r.id}/watch` })).json();
    const t0 = Date.now();
    const again = (await app.inject({ url: `/api/rsvps/${r.id}/watch?known=${encodeURIComponent(first.digest)}` })).json();
    expect(again.state).toBe("booked");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(240);
  });

  it("refuses an unknown RSVP and a bad body", async () => {
    const s = await setup();
    expect((await s.app.inject({ url: "/api/rsvps/nope" })).statusCode).toBe(400);
    expect((await post(s, "/api/events/e1/rsvp", {})).statusCode).toBe(400);
  });

  it("puts the fourth guest of three spots on the waiting list", async () => {
    const s = await setup();
    for (const g of ["a", "b", "c"]) await post(s, "/api/events/e1/rsvp", { guestRef: g });
    const d = (await post(s, "/api/events/e1/rsvp", { guestRef: "d" })).json();
    expect(d.waitlistPos).toBe(1);
    expect((await post(s, `/api/rsvps/${d.id}/prepare`)).statusCode).toBe(409);
  });
});

describe("the host's wallet token", () => {
  it("is kept sealed, only for the host who signs, and opens again", async () => {
    const s = await setup();
    const app = Fastify();
    registerEngineRoutes(app, s.engine, sign.publicKey, () => s.clock.now, { sealKey });
    const token = "tenant-token-".padEnd(40, "x");
    expect((await app.inject({ method: "POST", url: "/api/hosts/h1/wallet", payload: { token } })).statusCode).toBe(401);
    const ok = await app.inject({ method: "POST", url: "/api/hosts/h1/wallet", headers: s.auth(), payload: { token } });
    expect(ok.json()).toEqual({ ok: true });
    const stored = s.engine.store.host("h1")!.wallet_ref!;
    expect(stored).not.toContain(token);
    expect(openToken(stored, sealKey)).toBe(token);
  });
  it("is refused without a seal key on the server", async () => {
    const s = await setup();
    expect((await post(s, "/api/hosts/h1/wallet", { token: "x".repeat(30) }, s.auth())).statusCode).toBe(400);
  });
});

describe("the host's side", () => {
  async function locked(s: Awaited<ReturnType<typeof setup>>) {
    const r = (await post(s, "/api/events/e1/rsvp", { guestRef: "g1" })).json();
    const prep = (await post(s, `/api/rsvps/${r.id}/prepare`)).json();
    s.net.make(prep.hash);
    s.engine.attachInvoice(r.id, "inv", prep.finalExpiryDeltaMs);
    s.net.guestPays(prep.hash);
    await post(s, `/api/rsvps/${r.id}/paid`);
    return { r, prep };
  }

  it("marks a guest arrived with a mark signed by the door key", async () => {
    const s = await setup();
    const { r } = await locked(s);
    s.clock.now = START;
    const mark = makeArrivedMark("e1", r.id, s.clock.now, door.secretKey);
    const res = (await post(s, `/api/rsvps/${r.id}/arrived`, { mark }, s.auth())).json();
    expect(res).toMatchObject({ state: "locked", decision: "released_shop" });
  });

  it("refuses an arrived call from anyone but the host", async () => {
    const s = await setup();
    const { r } = await locked(s);
    const mark = makeArrivedMark("e1", r.id, s.clock.now, door.secretKey);
    expect((await post(s, `/api/rsvps/${r.id}/arrived`, { mark })).statusCode).toBe(401);
  });

  it("waives and cancels the event for the host only", async () => {
    const s = await setup();
    const { r } = await locked(s);
    expect((await post(s, `/api/rsvps/${r.id}/waive`)).statusCode).toBe(401);
    expect((await post(s, "/api/events/e1/cancel")).statusCode).toBe(401);
    const res = await post(s, "/api/events/e1/cancel", {}, s.auth());
    expect(res.json().released).toBe(1);
  });

  it("lists a settle task with the secret only after the rule decided to pay", async () => {
    const s = await setup();
    const { r } = await locked(s);
    s.net.hostOnline = false;
    s.clock.now = START + HOUR;
    await s.engine.tick();
    const tasks = (await s.app.inject({ url: "/api/hosts/h1/tasks", headers: s.auth() })).json().tasks as { kind: string; secret?: string }[];
    const settle = tasks.find((t) => t.kind === "settle")!;
    expect(settle.secret).toMatch(/^0x[0-9a-f]{64}$/);
    s.net.hostOnline = true;
    s.net.hostSettles(settle ? (await s.app.inject({ url: `/api/rsvps/${r.id}` })).json().hash : "");
    expect((await post(s, "/api/hosts/h1/tasks/done", { rsvp: r.id, kind: "settle" }, s.auth())).json().state).toBe("claimed_noshow");
  });

  it("does not hand out tasks to the wrong host", async () => {
    const s = await setup();
    expect((await s.app.inject({ url: "/api/hosts/h1/tasks" })).statusCode).toBe(401);
  });

  it("shows a refund that waits on the host on the guest's page and the host's public page", async () => {
    const s = await setup();
    const { r } = await locked(s);
    s.net.hostOnline = false;
    s.clock.now = START - 25 * HOUR;
    s.engine.store.db.prepare("update events set start = ? where id = 'e1'").run(START + 24 * HOUR);
    const res = (await post(s, `/api/rsvps/${r.id}/cancel`)).json();
    expect(res).toMatchObject({ state: "locked", decision: "released_cancel", refundWaiting: true });
    expect(res.refundBy).toBeGreaterThan(s.clock.now);
    s.clock.now += 3 * HOUR;
    const page = (await s.app.inject({ url: "/api/hosts/h1/public" })).json();
    expect(page.refundsWaiting).toEqual({ count: 1, oldestHours: 3 });
    expect(page.sentence).toBe("Refunds waiting on this host: 1 (oldest 3 h)");
  });
});
