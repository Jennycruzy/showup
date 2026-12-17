import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { HOUR, MINUTE, eventTag, makeDoorPass, makeHostAuth, newSalt, newSigningKey, verifyStamp, type EstablishedRule } from "@showup/engine";
import { openDb } from "./engine/db.js";
import { Engine } from "./engine/engine.js";
import { FakeNetwork } from "./engine/fake.js";
import { Store } from "./engine/store.js";
import { registerEngineRoutes } from "./engine-routes.js";
import { dayRows, dayOf } from "./record.js";
import { ShowUpRecord, registerStampRoutes } from "./stamp-routes.js";

const T0 = 1_790_000_000_000;
const START = T0 + 30 * HOUR;
const sign = newSigningKey();
const sealKey = `0x${"07".repeat(32)}`;
const EASY: EstablishedRule = { events: 1, guests: 1, days: 0, hosts: 2 };

async function setup(rule: EstablishedRule = EASY) {
  const clock = { now: START - 20 * HOUR };
  const net = new FakeNetwork(() => clock.now);
  const store = new Store(openDb(":memory:"));
  const engine = new Engine(store, net, { sealKey, signKey: sign.secretKey, now: () => clock.now, followUp: { stepMs: 1, maxMs: 0 } });
  const app = Fastify();
  registerEngineRoutes(app, engine, sign.publicKey, () => clock.now);
  registerStampRoutes(app, new ShowUpRecord(store, sign.secretKey, rule, () => clock.now), store, sign.publicKey);
  const doors: Record<string, ReturnType<typeof newSigningKey>> = {};
  const post = (url: string, payload: unknown = {}, headers: Record<string, string> = {}) => app.inject({ method: "POST", url, payload: payload as object, headers });
  const auth = (h: string) => ({ "x-host-auth": makeHostAuth(h, clock.now, doors[h]!.secretKey) });
  async function host(h: string) {
    doors[h] = newSigningKey();
    await post("/api/hosts", { id: h, name: h, doorPub: doors[h]!.publicKey });
  }
  async function event(h: string, id: string, start = START, trusted?: "half") {
    const made = await post(`/api/hosts/${h}/events`, { id, title: id, start, spots: 5, deposit: 300, graceMin: 30, freeCancelH: 0, ...(trusted ? { trusted } : {}) }, auth(h));
    expect(made.statusCode).toBe(200);
  }
  /** A guest books with a hidden tag and locks. */
  async function lock(h: string, ev: string) {
    const salt = newSalt();
    const tag = eventTag(ev, salt);
    const r = (await post(`/api/events/${ev}/rsvp`, { guestRef: `g-${salt}`, label: "OURS", tag })).json();
    const prep = (await post(`/api/rsvps/${r.id}/prepare`)).json();
    net.make(prep.hash);
    await post(`/api/hosts/${h}/tasks/done`, { rsvp: r.id, kind: "invoice", invoice: `inv-${salt}` }, auth(h));
    net.guestPays(prep.hash);
    await post(`/api/rsvps/${r.id}/paid`);
    return { h, ev, rsvp: r.id as string, salt };
  }
  /** The guests check in at the door (all events start at START); returns what each wallet keeps. */
  async function come(...guests: Awaited<ReturnType<typeof lock>>[]) {
    clock.now = START + 5 * MINUTE;
    const out = [];
    for (const g of guests) {
      await post(`/api/rsvps/${g.rsvp}/checkin`, { pass: makeDoorPass(g.ev, clock.now, doors[g.h]!.secretKey) });
      const { stamp } = (await app.inject({ url: `/api/rsvps/${g.rsvp}/stamp` })).json();
      out.push({ rsvp: g.rsvp, stamp: stamp ? { ...stamp, event: g.ev, salt: g.salt } : null });
    }
    return out;
  }
  async function attend(h: string, ev: string, comes = true) {
    const g = await lock(h, ev);
    if (comes) return (await come(g))[0]!;
    const { stamp } = (await app.inject({ url: `/api/rsvps/${g.rsvp}/stamp` })).json();
    return { rsvp: g.rsvp, stamp };
  }
  return { clock, net, store, app, post, auth, host, event, lock, come, attend };
}

describe("the show-up record", () => {
  it("a guest who came gets a stamp signed by the engine; a no-show gets none", async () => {
    const s = await setup();
    await s.host("a");
    await s.event("a", "ea");
    const noshowGuest = await s.lock("a", "ea");
    const [came] = await s.come(await s.lock("a", "ea"));
    expect(came!.stamp).not.toBeNull();
    expect(verifyStamp(came!.stamp!, sign.publicKey)).toBe(true);
    expect(came!.stamp!.host).toBe("a");
    expect((await s.app.inject({ url: `/api/rsvps/${noshowGuest.rsvp}/stamp` })).json().stamp).toBeNull();
  });

  it("stamps from two other established hosts halve the deposit at a trusted-guests event", async () => {
    const s = await setup();
    for (const h of ["a", "b", "c"]) await s.host(h);
    await s.event("a", "ea");
    await s.event("b", "eb");
    const [a, b] = await s.come(await s.lock("a", "ea"), await s.lock("b", "eb"));
    await s.event("c", "ec", START + 10 * HOUR, "half");
    const r = (await s.post("/api/events/ec/rsvp", { guestRef: "regular" })).json();
    const shown = (await s.post(`/api/rsvps/${r.id}/record`, { stamps: [a!.stamp, b!.stamp] })).json();
    expect(shown).toMatchObject({ ok: true, came: 2, hosts: 2, refused: 0, amount: 150, deposit: 300 });
    expect((await s.post(`/api/rsvps/${r.id}/prepare`)).json().amount).toBe(150);
    expect((await s.app.inject({ url: `/api/rsvps/${r.id}` })).json().amount).toBe(150);
  });

  it("without trusted guests the record is only counted, the deposit stays", async () => {
    const s = await setup();
    for (const h of ["a", "b", "c"]) await s.host(h);
    await s.event("a", "ea");
    await s.event("b", "eb");
    const [a, b] = await s.come(await s.lock("a", "ea"), await s.lock("b", "eb"));
    await s.event("c", "ec", START + 10 * HOUR);
    const r = (await s.post("/api/events/ec/rsvp", { guestRef: "regular" })).json();
    expect((await s.post(`/api/rsvps/${r.id}/record`, { stamps: [a!.stamp, b!.stamp] })).json()).toMatchObject({ ok: true, amount: 300 });
  });

  it("a host's own stamps do not count for its own event", async () => {
    const s = await setup();
    for (const h of ["a", "c"]) await s.host(h);
    await s.event("a", "ea");
    await s.event("c", "ec1");
    const [a, c] = await s.come(await s.lock("a", "ea"), await s.lock("c", "ec1"));
    await s.event("c", "ec2", START + 10 * HOUR, "half");
    const r = (await s.post("/api/events/ec2/rsvp", { guestRef: "regular" })).json();
    expect((await s.post(`/api/rsvps/${r.id}/record`, { stamps: [a!.stamp, c!.stamp] })).json()).toMatchObject({ ok: false, came: 1, refused: 1, amount: 300 });
  });

  it("stamps from hosts that are not established are refused", async () => {
    const s = await setup({ events: 3, guests: 5, days: 7, hosts: 2 });
    for (const h of ["a", "b", "c"]) await s.host(h);
    await s.event("a", "ea");
    await s.event("b", "eb");
    const [a, b] = await s.come(await s.lock("a", "ea"), await s.lock("b", "eb"));
    await s.event("c", "ec", START + 10 * HOUR, "half");
    const r = (await s.post("/api/events/ec/rsvp", { guestRef: "regular" })).json();
    expect((await s.post(`/api/rsvps/${r.id}/record`, { stamps: [a!.stamp, b!.stamp] })).json()).toMatchObject({ ok: false, came: 0, refused: 2, amount: 300 });
    expect((await s.app.inject({ url: "/api/hosts/a/standing" })).json().established).toBe(false);
  });

  it("the deposit cannot change once the host's invoice is made", async () => {
    const s = await setup();
    for (const h of ["a", "b", "c"]) await s.host(h);
    await s.event("a", "ea");
    await s.event("b", "eb");
    const [a, b] = await s.come(await s.lock("a", "ea"), await s.lock("b", "eb"));
    await s.event("c", "ec", START + 10 * HOUR, "half");
    const r = (await s.post("/api/events/ec/rsvp", { guestRef: "late" })).json();
    const prep = (await s.post(`/api/rsvps/${r.id}/prepare`)).json();
    s.net.make(prep.hash);
    s.store.db.prepare("update rsvps set invoice = 'inv-late' where id = ?").run(r.id);
    expect((await s.post(`/api/rsvps/${r.id}/record`, { stamps: [a!.stamp, b!.stamp] })).json()).toMatchObject({ ok: true, amount: 300 });
  });

  it("the host's public record rows carry the hidden tag of a guest who came, never a wallet key", async () => {
    const s = await setup();
    await s.host("a");
    await s.event("a", "ea");
    const came = await s.attend("a", "ea");
    const tasks = (await s.app.inject({ url: "/api/hosts/a/tasks", headers: s.auth("a") })).json();
    for (const t of tasks.tasks ?? []) {
      s.net.hostCancels(t.hash);
      await s.post("/api/hosts/a/tasks/done", { rsvp: t.rsvp, kind: t.kind }, s.auth("a"));
    }
    expect(s.store.rsvp(came.rsvp)!.state).toBe("released_checkin");
    const rows = dayRows(s.store, "a", dayOf(s.clock.now));
    const row = rows.find((x) => x.tag);
    expect(row?.tag).toBe(came.stamp!.tag);
    expect(JSON.stringify(rows)).not.toContain(came.stamp!.salt);
  });
  it("the judge page gets one stamp of our own test guests from each established host, and it passes elsewhere", async () => {
    const s = await setup();
    for (const h of ["a", "b", "c"]) await s.host(h);
    await s.event("a", "ea");
    await s.event("b", "eb");
    const ga = await s.lock("a", "ea");
    const gb = await s.lock("b", "eb");
    await s.come(ga, gb);
    for (const g of [ga, gb]) s.store.db.prepare("insert into ours_salts (rsvp, event, salt) values (?,?,?)").run(g.rsvp, g.ev, g.salt);
    const got = (await s.app.inject({ url: "/api/judge/stamps" })).json();
    expect(got.label).toBe("OURS");
    expect(got.stamps.map((x: { host: string }) => x.host).sort()).toEqual(["a", "b"]);
    await s.event("c", "ec", START + 10 * HOUR, "half");
    const r = (await s.post("/api/events/ec/rsvp", { guestRef: "judge" })).json();
    expect((await s.post(`/api/rsvps/${r.id}/record`, { stamps: got.stamps })).json()).toMatchObject({ ok: true, amount: 150 });
  });
});
