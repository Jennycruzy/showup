import { describe, expect, it } from "vitest";
import { HOUR, MINUTE, makeDoorPass, newSigningKey } from "@showup/engine";
import { matches, rootOf, type Published } from "@showup/record";
import { openDb } from "./engine/db.js";
import { Engine } from "./engine/engine.js";
import { FakeNetwork } from "./engine/fake.js";
import { Store } from "./engine/store.js";
import { Recorder, dayBounds, dayOf, dayRows } from "./record.js";

const DAY1 = Date.UTC(2026, 11, 13, 0, 0, 0);
const sealKey = `0x${"07".repeat(32)}`;
const doorKey = newSigningKey();

function setup() {
  const clock = { now: DAY1 + 6 * HOUR };
  const net = new FakeNetwork(() => clock.now);
  net.oursHosts.add("h1");
  const store = new Store(openDb(":memory:"));
  const engine = new Engine(store, net, { sealKey, signKey: newSigningKey().secretKey, now: () => clock.now, followUp: { stepMs: 1, maxMs: 0 } });
  engine.createHost({ id: "h1", name: "Tunde", doorPub: doorKey.publicKey, ours: true });
  const start = DAY1 + 20 * HOUR;
  engine.createEvent({ id: "e1", host: "h1", title: "Meetup", place: "", start, deposit: 10, spots: 20, grace_min: 30, free_cancel_h: 1, lock_window_h: 24, label: "OURS" });
  const published: { root: ReturnType<typeof rootOf>; previous?: Published }[] = [];
  const recorder = new Recorder(store, async (root, previous) => {
    published.push({ root, previous });
    return { txHash: `0xcell${published.length}`, index: 0, capacity: 17_000_000_000n };
  }, () => clock.now);
  return { clock, net, store, engine, recorder, published, start };
}

async function lock(s: ReturnType<typeof setup>, guest: string) {
  const r = s.engine.book("e1", guest, "OURS");
  const prep = s.engine.prepareLock(r.id);
  s.net.make(prep.hash);
  s.engine.attachInvoice(r.id, `inv-${r.id}`, prep.finalExpiryDeltaMs);
  s.net.guestPays(prep.hash);
  await s.engine.observeLock(r.id);
  return r.id;
}

describe("the day's rows", () => {
  it("hold released, claimed and waived deposits, and never a wallet key", async () => {
    const s = setup();
    const ids = [await lock(s, "a"), await lock(s, "b"), await lock(s, "c")];
    s.clock.now = s.start - 5 * MINUTE;
    await s.engine.checkIn(ids[0]!, makeDoorPass("e1", s.clock.now, doorKey.secretKey));
    await s.engine.waive(ids[1]!);
    s.clock.now = s.start + HOUR;
    await s.engine.tick();
    const rows = dayRows(s.store, "h1", dayOf(s.start));
    expect(rows.map((r) => r.outcome).sort()).toEqual(["claimed", "released", "waived"]);
    expect(JSON.stringify(rows)).not.toMatch(/guest|0xkey/);
    expect(rows.every((r) => /^0x[0-9a-f]{64}$/.test(r.booking))).toBe(true);
  });

  it("belong to the UTC day they were decided on, and no other", async () => {
    const s = setup();
    const id = await lock(s, "a");
    s.clock.now = s.start - 5 * MINUTE; // 19:55 UTC on day 1
    await s.engine.checkIn(id, makeDoorPass("e1", s.clock.now, doorKey.secretKey));
    expect(dayRows(s.store, "h1", "2026-12-13")).toHaveLength(1);
    expect(dayRows(s.store, "h1", "2026-12-12")).toHaveLength(0);
    expect(dayRows(s.store, "h1", "2026-12-14")).toHaveLength(0);
    expect(dayRows(s.store, "other", "2026-12-13")).toHaveLength(0);
  });

  it("refuse a day that is not a date", () => {
    expect(() => dayBounds("yesterday")).toThrow();
  });
});

describe("writing the record", () => {
  it("writes a finished day once, with the host's last cell replaced by the new one", async () => {
    const s = setup();
    const id = await lock(s, "a");
    s.clock.now = s.start - 5 * MINUTE;
    await s.engine.checkIn(id, makeDoorPass("e1", s.clock.now, doorKey.secretKey));
    s.clock.now = DAY1 + 30 * HOUR; // the next day
    const first = await s.recorder.catchUp();
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ host: "h1", day: "2026-12-13", rows: 1, txHash: "0xcell1" });
    expect(s.published[0]!.previous).toBeUndefined();
    // Running it again writes nothing more.
    expect(await s.recorder.catchUp()).toHaveLength(0);
    expect(s.published).toHaveLength(1);
    // The next day's cell takes the place of the first.
    s.clock.now = DAY1 + 40 * HOUR;
    const second = await s.recorder.publishDay("h1", "2026-12-14");
    expect(second).toBeUndefined(); // nothing happened that day
  });

  it("does not write the day that is still going on", async () => {
    const s = setup();
    const id = await lock(s, "a");
    s.clock.now = s.start - 5 * MINUTE;
    await s.engine.checkIn(id, makeDoorPass("e1", s.clock.now, doorKey.secretKey));
    expect(await s.recorder.catchUp()).toHaveLength(0);
  });

  it("holds a root that the published rows hash to, so anyone can check it", async () => {
    const s = setup();
    const id = await lock(s, "a");
    s.clock.now = s.start - 5 * MINUTE;
    await s.engine.checkIn(id, makeDoorPass("e1", s.clock.now, doorKey.secretKey));
    s.clock.now = DAY1 + 30 * HOUR;
    await s.recorder.catchUp();
    const record = s.recorder.record("h1", "2026-12-13");
    expect(matches(record, s.published[0]!.root)).toBe(true);
    const tampered = { ...record, rows: record.rows.map((r) => ({ ...r, outcome: "claimed" as const })) };
    expect(matches(tampered, s.published[0]!.root)).toBe(false);
  });

  it("chains a host's cells: the second day's cell replaces the first", async () => {
    const s = setup();
    const a = await lock(s, "a");
    s.clock.now = s.start - 5 * MINUTE;
    await s.engine.checkIn(a, makeDoorPass("e1", s.clock.now, doorKey.secretKey));
    s.clock.now = DAY1 + 30 * HOUR;
    await s.recorder.catchUp();
    // A second event the next day.
    const start2 = DAY1 + 44 * HOUR;
    s.engine.createEvent({ id: "e2", host: "h1", title: "Next", place: "", start: start2, deposit: 10, spots: 5, grace_min: 30, free_cancel_h: 1, lock_window_h: 24, label: "OURS" });
    s.clock.now = start2 - 10 * HOUR;
    const r = s.engine.book("e2", "z", "OURS");
    const prep = s.engine.prepareLock(r.id);
    s.net.make(prep.hash);
    s.engine.attachInvoice(r.id, "inv-z", prep.finalExpiryDeltaMs);
    s.net.guestPays(prep.hash);
    await s.engine.observeLock(r.id);
    s.clock.now = start2 - 5 * MINUTE;
    await s.engine.checkIn(r.id, makeDoorPass("e2", s.clock.now, doorKey.secretKey));
    s.clock.now = DAY1 + 60 * HOUR;
    await s.recorder.catchUp();
    expect(s.published).toHaveLength(2);
    expect(s.published[1]!.previous).toMatchObject({ txHash: "0xcell1" });
    expect(s.recorder.days("h1").map((d) => d.day)).toEqual(["2026-12-14", "2026-12-13"]);
  });
});
