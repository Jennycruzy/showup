import { describe, expect, it } from "vitest";
import { openDb } from "./db.js";
import { Store, canMove, type EventRow } from "./store.js";

const NOW = 1_790_000_000_000;
const eventRow = (over: Partial<EventRow> = {}): EventRow => ({ id: "e1", host: "h1", kind: "EVENT", title: "Meetup", place: "Lagos", start: NOW + 86_400_000, end_at: null, spots: 40, deposit: 300, grace_min: 30, free_cancel_h: 24, lock_window_h: 24, lock_close_min: 240, door_open_min: 180, label: "OURS", status: "active", created: NOW, ...over });

function fresh() {
  const store = new Store(openDb(":memory:"));
  store.insertHost({ id: "h1", name: "Tunde", currency: "NGN", door_pub: "ab".repeat(32), ours: 1, created: NOW });
  store.insertEvent(eventRow());
  store.insertRsvp({ id: "r1", event: "e1", label: "OURS", guest_ref: "g1", hash: "0x01", secret_enc: "s", state: "booked", waitlist_pos: null, created: NOW });
  return store;
}

describe("allowed moves", () => {
  it("lets a locked deposit reach every decided state", () => {
    for (const to of ["released_checkin", "released_cancel", "released_shop", "claimed_noshow", "claimed_late_cancel", "timed_out"] as const) expect(canMove("locked", to)).toBe(true);
  });
  it("never leaves a decided state", () => {
    for (const from of ["released_checkin", "claimed_noshow", "expired_unlocked", "timed_out"] as const) expect(canMove(from, "locked")).toBe(false);
  });
  it("does not skip from booked to a decision", () => {
    expect(canMove("booked", "claimed_noshow")).toBe(false);
    expect(canMove("waiting_lock", "released_checkin")).toBe(false);
  });
});

describe("store", () => {
  it("names the receiving wallets that have an invoice out nobody has paid yet", () => {
    const store = fresh();
    expect(store.walletsWaitingForPayment()).toEqual([]);
    store.setInvoice("r1", "inv", 1000);
    store.setReceivingWallet("0x01", 3);
    expect(store.walletsWaitingForPayment()).toEqual([{ host: "h1", idx: 3 }]);
    store.move("r1", "locked", "t", "paid", NOW);
    expect(store.walletsWaitingForPayment()).toEqual([]);
  });

  it("keeps a host, an event and an RSVP", () => {
    const s = fresh();
    expect(s.host("h1")?.name).toBe("Tunde");
    expect(s.event("e1")?.spots).toBe(40);
    expect(s.rsvp("r1")?.state).toBe("booked");
    expect(s.rsvpByHash("0x01")?.id).toBe("r1");
  });

  it("refuses a second RSVP with the same payment hash", () => {
    const s = fresh();
    expect(() => s.insertRsvp({ id: "r2", event: "e1", label: "OURS", guest_ref: "g2", hash: "0x01", secret_enc: "s", state: "booked", waitlist_pos: null, created: NOW })).toThrow();
  });

  it("refuses an event with no spots or an RSVP for an unknown event", () => {
    const s = fresh();
    expect(() => s.insertEvent(eventRow({ id: "e2", spots: 0 }))).toThrow();
    expect(() => s.insertRsvp({ id: "r9", event: "nope", label: "OURS", guest_ref: "g", hash: "0x09", secret_enc: "s", state: "booked", waitlist_pos: null, created: NOW })).toThrow();
  });

  it("moves a deposit and writes the log in the same step", () => {
    const s = fresh();
    expect(s.move("r1", "locked", "engine", "lock seen", NOW + 1, { ok: true }, { deadline: NOW + 500, locked_at: NOW + 1 })).toEqual({ changed: true, from: "booked" });
    expect(s.rsvp("r1")).toMatchObject({ state: "locked", deadline: NOW + 500, locked_at: NOW + 1 });
    expect(s.log("r1")).toEqual([{ at: NOW + 1, actor: "engine", from_state: "booked", to_state: "locked", reason: "lock seen", node: { ok: true } }]);
  });

  it("does the same move twice without a second log row", () => {
    const s = fresh();
    s.move("r1", "locked", "engine", "x", NOW);
    expect(s.move("r1", "locked", "engine", "x", NOW + 5)).toEqual({ changed: false, from: "locked" });
    expect(s.log("r1")).toHaveLength(1);
  });

  it("refuses a move the rules do not allow and leaves everything as it was", () => {
    const s = fresh();
    expect(() => s.move("r1", "claimed_noshow", "engine", "x", NOW)).toThrow(/cannot go/);
    expect(s.rsvp("r1")?.state).toBe("booked");
    expect(s.log("r1")).toEqual([]);
  });

  it("stamps the decision time and clears the pending mark", () => {
    const s = fresh();
    s.move("r1", "locked", "engine", "x", NOW);
    s.setPending("r1", "released_checkin", NOW + 2);
    expect(s.rsvp("r1")).toMatchObject({ pending_to: "released_checkin", pending_since: NOW + 2 });
    s.move("r1", "released_checkin", "engine", "door", NOW + 9);
    expect(s.rsvp("r1")).toMatchObject({ decided_at: NOW + 9, pending_to: null, pending_since: null });
  });

  it("keeps the first pending time when the decision is repeated", () => {
    const s = fresh();
    s.move("r1", "locked", "engine", "x", NOW);
    s.setPending("r1", "claimed_noshow", NOW + 2);
    s.setPending("r1", "claimed_noshow", NOW + 900);
    expect(s.rsvp("r1")?.pending_since).toBe(NOW + 2);
  });

  it("lists only locked deposits for the keeper", () => {
    const s = fresh();
    expect(s.lockedRsvps()).toEqual([]);
    s.move("r1", "locked", "engine", "x", NOW);
    expect(s.lockedRsvps().map((r) => r.id)).toEqual(["r1"]);
  });

  it("keeps notices and host tasks, and a task only once", () => {
    const s = fresh();
    s.addNotice("r1", "released", { a: 1 }, NOW);
    expect(s.notices("r1")).toEqual([{ kind: "released", body: { a: 1 }, at: NOW }]);
    s.addTask("h1", "r1", "cancel", NOW);
    s.addTask("h1", "r1", "cancel", NOW + 1);
    expect(s.openTasks("h1")).toHaveLength(1);
    s.finishTask("r1", "cancel", NOW + 2);
    expect(s.openTasks()).toEqual([]);
  });

  it("raises an alert once while it stays open, and again after it is resolved", () => {
    const s = fresh();
    expect(s.alert("deadline", "close", NOW, "r1:deadline")).toBe(true);
    expect(s.alert("deadline", "close", NOW + 1, "r1:deadline")).toBe(false);
    expect(s.openAlerts()).toHaveLength(1);
    s.resolveAlerts("r1:deadline");
    expect(s.openAlerts()).toHaveLength(0);
    expect(s.alert("deadline", "close", NOW + 2, "r1:deadline")).toBe(true);
  });

  it("writes to disk and reads it back after reopening", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const path = join(mkdtempSync(join(tmpdir(), "db-")), "x.db");
    const a = new Store(openDb(path));
    a.insertHost({ id: "h1", name: "Tunde", currency: "NGN", door_pub: "ab".repeat(32), ours: 1, created: NOW });
    a.db.close();
    expect(new Store(openDb(path)).host("h1")?.name).toBe("Tunde");
  });
});

describe("a database made before the newest columns", () => {
  it("gets them added and keeps its rows", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { DatabaseSync } = await import("node:sqlite");
    const path = join(mkdtempSync(join(tmpdir(), "old-")), "old.db");
    const old = new DatabaseSync(path);
    old.exec("create table hosts (id text primary key, name text not null, currency text not null default 'CKB', door_pub text not null, wallet_ref text, api_key_hash text, ours integer not null default 0, created integer not null);");
    old.exec("create table events (id text primary key, host text not null, kind text not null default 'EVENT', title text not null, place text not null default '', start integer not null, end_at integer, spots integer not null, deposit integer not null, grace_min integer not null, free_cancel_h integer not null, lock_window_h integer not null default 24, label text not null default 'PUBLIC', status text not null default 'active', created integer not null);");
    old.exec("create table rsvps (id text primary key, event text not null, label text not null default 'PUBLIC', guest_ref text not null, hash text not null unique, secret_enc text not null, invoice text, final_delta_ms integer, deadline integer, state text not null default 'booked', waitlist_pos integer, pending_to text, pending_since integer, locked_at integer, decided_at integer, created integer not null);");
    old.exec("insert into hosts (id, name, door_pub, created) values ('h1','Tunde','ab',1); insert into events (id, host, title, start, spots, deposit, grace_min, free_cancel_h, created) values ('e1','h1','Meetup',5,3,10,1,1,1);");
    old.close();
    const store = new Store(openDb(path));
    expect(store.event("e1")).toMatchObject({ title: "Meetup", lock_close_min: 240, door_open_min: 180 });
    expect(openDb(path)).toBeTruthy();
  });
});
