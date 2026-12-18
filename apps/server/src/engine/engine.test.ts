import { describe, expect, it, vi } from "vitest";
import { HOUR, MINUTE, makeArrivedMark, makeDoorPass, newSigningKey, verifyNotice, type Notice } from "@showup/engine";
import { openDb } from "./db.js";
import { Engine } from "./engine.js";
import { FakeNetwork } from "./fake.js";
import { safeCancel } from "./ports.js";
import { Store } from "./store.js";

const T0 = 1_790_000_000_000;
const sealKey = `0x${"07".repeat(32)}`;
const engineKey = newSigningKey();
const doorKey = newSigningKey();
const START = T0 + 30 * HOUR;

function setup(opts: { ours?: boolean; spots?: number; db?: string } = {}) {
  const clock = { now: T0 };
  const net = new FakeNetwork(() => clock.now);
  const store = new Store(openDb(opts.db ?? ":memory:"));
  let n = 0;
  const engine = new Engine(store, net, { sealKey, signKey: engineKey.secretKey, now: () => clock.now, newId: () => `id${++n}`, followUp: { stepMs: 1, maxMs: 0 } });
  engine.createHost({ id: "h1", name: "Tunde", doorPub: doorKey.publicKey, ours: !!opts.ours });
  if (opts.ours) net.oursHosts.add("h1");
  engine.createEvent({ id: "e1", host: "h1", title: "Meetup", place: "Lagos", start: START, deposit: 300, spots: opts.spots ?? 3, grace_min: 30, free_cancel_h: 24, lock_window_h: 24, label: "OURS" });
  return { clock, net, store, engine };
}

/** A guest books, the host's wallet makes the invoice, the guest pays, the engine sees the lock. */
async function lockOne(s: ReturnType<typeof setup>, guest = "g1") {
  s.clock.now = START - 20 * HOUR;
  const r = s.engine.book("e1", guest, "OURS");
  const prep = s.engine.prepareLock(r.id);
  s.net.make(prep.hash);
  s.engine.attachInvoice(r.id, `inv-${r.id}`, prep.finalExpiryDeltaMs);
  s.net.guestPays(prep.hash);
  await s.engine.observeLock(r.id);
  return s.store.rsvp(r.id)!;
}

describe("booking", () => {
  it("says booking has closed once the lock closes, and tells the page", () => {
    const s = setup();
    s.clock.now = START - 20 * HOUR;
    expect(s.engine.bookingOpen(s.store.event("e1")!)).toBe(true);
    s.clock.now = START + MINUTE;
    expect(s.engine.bookingOpen(s.store.event("e1")!)).toBe(false);
    expect(() => s.engine.book("e1", "g1", "OURS")).toThrow(/Booking for this event has closed/);
  });

  it("books a spot and keeps the secret sealed", () => {
    const s = setup();
    s.clock.now = START - 20 * HOUR;
    const r = s.engine.book("e1", "g1", "OURS");
    expect(r.state).toBe("booked");
    expect(Buffer.from(r.secret_enc, "base64")).toHaveLength(60);
    expect(r.hash).toMatch(/^0x[0-9a-f]{64}$/);
  });
  it("waits for the lock window when it is early", () => {
    const s = setup();
    s.clock.now = START - 100 * HOUR;
    const r = s.engine.book("e1", "g1");
    expect(r.state).toBe("waiting_lock");
    expect(() => s.engine.prepareLock(r.id)).toThrow(/more than 1 day away/);
  });
  it("refuses a booking after the lock window closed", () => {
    const s = setup();
    s.clock.now = START - 3 * HOUR;
    expect(() => s.engine.book("e1", "g1")).toThrow();
  });
  it("puts people on the waiting list when the event is full, in order", () => {
    const s = setup({ spots: 2 });
    s.clock.now = START - 20 * HOUR;
    const a = s.engine.book("e1", "a");
    const b = s.engine.book("e1", "b");
    const c = s.engine.book("e1", "c");
    const d = s.engine.book("e1", "d");
    expect([a.waitlist_pos, b.waitlist_pos, c.waitlist_pos, d.waitlist_pos]).toEqual([null, null, 1, 2]);
    expect(() => s.engine.prepareLock(c.id)).toThrow();
  });
  it("gives a freed spot to the next on the waiting list", async () => {
    const s = setup({ spots: 1 });
    s.clock.now = START - 20 * HOUR;
    const a = s.engine.book("e1", "a");
    const b = s.engine.book("e1", "b");
    await s.engine.guestCancel(a.id);
    expect(s.store.rsvp(a.id)?.state).toBe("expired_unlocked");
    expect(s.store.rsvp(b.id)?.waitlist_pos).toBeNull();
    expect(s.engine.prepareLock(b.id).amount).toBe(300);
  });
  it("tells the wallet how long to hold and how much", () => {
    const s = setup();
    s.clock.now = START - 20 * HOUR;
    const r = s.engine.book("e1", "g1");
    const prep = s.engine.prepareLock(r.id);
    expect(prep.finalExpiryDeltaMs).toBe(20 * HOUR + 30 * MINUTE + 24 * HOUR);
    expect(prep.amount).toBe(300);
  });
});

describe("locking", () => {
  it("locks when the host's wallet took the transfer, with a hard deadline from the nodes", async () => {
    const s = setup();
    const r = await lockOne(s);
    expect(r.state).toBe("locked");
    expect(r.deadline).toBe(s.clock.now + 5 * 24 * HOUR - 12 * HOUR);
    expect(s.engine.refundBy(r.id)).toBe(s.clock.now + 8 * 24 * HOUR); // the latest leg
  });
  it("does not lock while the host's wallet is closed", async () => {
    const s = setup();
    s.net.hostOnline = false;
    const r = await lockOne(s);
    expect(r.state).toBe("booked");
  });
  it("locks after the host's wallet opens", async () => {
    const s = setup();
    s.net.hostOnline = false;
    const r = await lockOne(s);
    s.net.hostOpens();
    expect(await s.engine.observeLock(r.id)).toBe(true);
  });
  it("lets the guest not lock in time: the spot goes back", async () => {
    const s = setup();
    s.clock.now = START - 20 * HOUR;
    const r = s.engine.book("e1", "g1");
    s.clock.now = START - 3 * HOUR;
    await s.engine.tick();
    expect(s.store.rsvp(r.id)?.state).toBe("expired_unlocked");
  });
});

describe("at the door", () => {
  it("releases the deposit with a signed notice the guest keeps", async () => {
    const s = setup({ ours: true });
    const r = await lockOne(s);
    s.clock.now = START + 5 * MINUTE;
    await s.engine.checkIn(r.id, makeDoorPass("e1", s.clock.now, doorKey.secretKey));
    expect(s.store.rsvp(r.id)?.state).toBe("released_checkin");
    const notices = s.store.notices(r.id);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.kind).toBe("checked_in");
    expect(verifyNotice(notices[0]!.body as Notice, engineKey.publicKey)).toBe(true);
    expect((notices[0]!.body as Notice).outcome).toBe("released_checkin");
  });
  it("refuses an old door code", async () => {
    const s = setup({ ours: true });
    const r = await lockOne(s);
    s.clock.now = START + 5 * MINUTE;
    const pass = makeDoorPass("e1", s.clock.now - 5 * MINUTE, doorKey.secretKey);
    await expect(s.engine.checkIn(r.id, pass)).rejects.toThrow(/door code has changed/);
    expect(s.store.rsvp(r.id)?.state).toBe("locked");
  });
  it("refuses a code from another host's key", async () => {
    const s = setup({ ours: true });
    const r = await lockOne(s);
    s.clock.now = START;
    await expect(s.engine.checkIn(r.id, makeDoorPass("e1", s.clock.now, newSigningKey().secretKey))).rejects.toThrow();
  });
  it("refuses a check-in after grace and leaves the deposit to be paid out", async () => {
    const s = setup({ ours: true });
    const r = await lockOne(s);
    s.clock.now = START + 31 * MINUTE;
    await expect(s.engine.checkIn(r.id, makeDoorPass("e1", s.clock.now, doorKey.secretKey))).rejects.toThrow(/check-in time is over/);
  });
  it("lets the host mark a guest arrived, signed with the door key", async () => {
    const s = setup({ ours: true });
    const r = await lockOne(s);
    s.clock.now = START;
    await s.engine.arrived(r.id, makeArrivedMark("e1", r.id, s.clock.now, doorKey.secretKey));
    expect(s.store.rsvp(r.id)?.state).toBe("released_shop");
  });
  it("refuses an arrived mark made for another guest", async () => {
    const s = setup({ ours: true });
    const a = await lockOne(s, "a");
    const b = await lockOne(s, "b");
    s.clock.now = START;
    await expect(s.engine.arrived(b.id, makeArrivedMark("e1", a.id, s.clock.now, doorKey.secretKey))).rejects.toThrow();
  });
  it("lets the host waive", async () => {
    const s = setup({ ours: true });
    const r = await lockOne(s);
    await s.engine.waive(r.id);
    expect(s.store.rsvp(r.id)?.state).toBe("released_shop");
  });
});

describe("cancelling", () => {
  it("releases a cancel made before the free-cancel time", async () => {
    const s = setup({ ours: true });
    const r = await lockOne(s);
    s.clock.now = START - 25 * HOUR + 10 * MINUTE;
    // the lock happened 20 h before the start, so move the clock back to a time before it for this check
    s.clock.now = START - 24 * HOUR - 1;
    expect(s.engine.cancelPreview(r.id)).toBe("released");
    await s.engine.guestCancel(r.id);
    expect(s.store.rsvp(r.id)?.state).toBe("released_cancel");
  });
  it("pays the host for a late cancel, and says so before the tap", async () => {
    const s = setup({ ours: true });
    const r = await lockOne(s);
    s.clock.now = START - 2 * HOUR;
    expect(s.engine.cancelPreview(r.id)).toBe("claimed");
    await s.engine.guestCancel(r.id);
    expect(s.store.rsvp(r.id)?.state).toBe("claimed_late_cancel");
    expect(s.net.invoices.get(r.hash)?.status).toBe("Paid");
  });
  it("gives the spot back with nothing charged when the guest cancels before locking", async () => {
    const s = setup();
    s.clock.now = START - 20 * HOUR;
    const r = s.engine.book("e1", "g1");
    await s.engine.guestCancel(r.id);
    expect(s.store.rsvp(r.id)?.state).toBe("expired_unlocked");
  });
  it("releases every locked deposit when the host cancels the event", async () => {
    const s = setup({ ours: true });
    const a = await lockOne(s, "a");
    const b = await lockOne(s, "b");
    expect(await s.engine.cancelEvent("e1")).toBe(2);
    expect(s.store.rsvp(a.id)?.state).toBe("released_cancel");
    expect(s.store.rsvp(b.id)?.state).toBe("released_cancel");
    expect(s.store.event("e1")?.status).toBe("cancelled");
  });
});

describe("the keeper", () => {
  it("pays a no-show to the host the moment grace ends", async () => {
    const s = setup({ ours: true });
    const r = await lockOne(s);
    s.clock.now = START + 30 * MINUTE;
    expect((await s.engine.tick()).claimed).toBe(0);
    s.clock.now = START + 30 * MINUTE + 1;
    expect((await s.engine.tick()).claimed).toBe(1);
    expect(s.store.rsvp(r.id)?.state).toBe("claimed_noshow");
    expect(s.net.invoices.get(r.hash)?.status).toBe("Paid");
  });
  it("leaves a checked-in guest alone", async () => {
    const s = setup({ ours: true });
    const r = await lockOne(s);
    s.clock.now = START + 1;
    await s.engine.checkIn(r.id, makeDoorPass("e1", s.clock.now, doorKey.secretKey));
    s.clock.now = START + 2 * HOUR;
    expect((await s.engine.tick()).claimed).toBe(0);
    expect(s.store.rsvp(r.id)?.state).toBe("released_checkin");
  });
  it("releases, never pays late, once the hard deadline has passed", async () => {
    const s = setup({ ours: true });
    const r = await lockOne(s);
    s.clock.now = r.deadline! + 1;
    const out = await s.engine.tick();
    expect(out.released).toBe(1);
    expect(s.store.rsvp(r.id)?.state).toBe("timed_out");
    expect(s.net.invoices.get(r.hash)?.status).toBe("Cancelled");
    expect(s.store.openAlerts().some((a) => a.kind === "timed_out")).toBe(true);
  });
  it("alerts within twelve hours of the deadline, once", async () => {
    const s = setup({ ours: true });
    const r = await lockOne(s);
    s.clock.now = r.deadline! - 11 * HOUR;
    await s.engine.tick();
    await s.engine.tick();
    expect(s.store.openAlerts().filter((a) => a.kind === "deadline")).toHaveLength(1);
  });
  it("is safe to run twice on the same moment", async () => {
    const s = setup({ ours: true });
    const r = await lockOne(s);
    s.clock.now = START + HOUR;
    await s.engine.tick();
    await s.engine.tick();
    expect(s.store.log(r.id).filter((l) => l.to_state === "claimed_noshow")).toHaveLength(1);
  });
  it("resolves a deposit that was decided before a crash, with a new engine on the same database", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const path = join(mkdtempSync(join(tmpdir(), "keeper-")), "e.db");
    const first = setup({ ours: true, db: path });
    const r = await lockOne(first);
    first.clock.now = START + HOUR;
    // The decision is recorded, then the process dies before the network is touched.
    first.store.setPending(r.id, "claimed_noshow", first.clock.now);
    first.store.db.close();
    const store = new Store(openDb(path));
    const net = new FakeNetwork(() => first.clock.now);
    net.invoices = first.net.invoices;
    net.oursHosts.add("h1");
    const second = new Engine(store, net, { sealKey, signKey: engineKey.secretKey, now: () => first.clock.now });
    await second.tick();
    expect(store.rsvp(r.id)?.state).toBe("claimed_noshow");
    expect(net.invoices.get(r.hash)?.status).toBe("Paid");
  });
});

describe("the host's wallet is closed", () => {
  async function waitingRelease() {
    const s = setup({ ours: false });
    const r = await lockOne(s);
    s.net.hostOnline = false;
    return { s, r };
  }

  it("never cancels at the LSP while a transfer is untaken, and the host's wallet then opens without stopping", async () => {
    const s = setup();
    s.net.hostOnline = false;
    const r = await lockOne(s); // paid, but the host's wallet has not taken it
    expect(r.state).toBe("booked");
    await s.engine.guestCancel(r.id);
    expect(s.net.cancelCalls).toEqual([]);
    expect(s.store.openTasks("h1").map((t) => t.kind)).toEqual(["cancel"]);
    expect(() => s.net.hostOpens()).not.toThrow();
    s.net.hostCancels(r.hash);
    expect(s.net.invoices.get(r.hash)?.status).toBe("Cancelled");
  });

  it("would stop the host's wallet if it cancelled early (the stop we avoid)", () => {
    const s = setup();
    s.net.make("0xaa");
    s.net.hostOnline = false;
    s.net.guestPays("0xaa");
    void s.net.cancelInvoice("0xaa");
    expect(() => s.net.hostOpens()).toThrow(/outside authorized expiry bounds/);
  });

  it("safeCancel refuses exactly that case", async () => {
    const net = new FakeNetwork();
    net.make("0xbb");
    net.hostOnline = false;
    net.guestPays("0xbb");
    expect(await safeCancel(net, "0xbb")).toBe("waiting_for_host");
    expect(net.cancelCalls).toEqual([]);
  });

  it("safeCancel cancels when the host took the transfer, and the money is free once the host's wallet has signed the removal", async () => {
    const net = new FakeNetwork();
    net.make("0xc1");
    net.guestPays("0xc1");
    expect(await safeCancel(net, "0xc1")).toBe("waiting_for_host");
    expect(net.cancelCalls).toEqual(["0xc1"]);
    net.hostCancels("0xc1");
    expect(await safeCancel(net, "0xc1")).toBe("cancelled");
    expect(net.cancelCalls).toEqual(["0xc1"]);
  });

  it("safeCancel cancels at once when no transfer is on its way", async () => {
    const net = new FakeNetwork();
    net.make("0xc2");
    expect(await safeCancel(net, "0xc2")).toBe("cancelled");
  });

  it("keeps a release waiting, with a task for the host's wallet, when the host's wallet cannot be reached", async () => {
    const { s, r } = await waitingRelease();
    s.clock.now = START - 21 * HOUR - 1;
    s.clock.now = START - 24 * HOUR - 1;
    await s.engine.guestCancel(r.id);
    const row = s.store.rsvp(r.id)!;
    expect(row.state).toBe("locked");
    expect(row.pending_to).toBe("released_cancel");
    expect(s.store.openTasks("h1").map((t) => t.kind)).toContain("cancel");
    expect(s.store.notices(r.id)).toHaveLength(1);
  });

  it("finishes the release once the host's wallet has cancelled", async () => {
    const { s, r } = await waitingRelease();
    s.clock.now = START - 24 * HOUR - 1;
    await s.engine.guestCancel(r.id);
    s.net.hostOnline = true;
    s.net.hostCancels(r.hash);
    await s.engine.tick();
    expect(s.store.rsvp(r.id)?.state).toBe("released_cancel");
    expect(s.store.openTasks("h1")).toEqual([]);
  });

  it("alerts at 1, 6 and 24 hours of waiting, once each", async () => {
    const { s, r } = await waitingRelease();
    s.clock.now = START - 24 * HOUR - 1;
    await s.engine.guestCancel(r.id);
    const base = s.clock.now;
    for (const h of [0.5, 1, 2, 6, 7, 24, 30]) {
      s.clock.now = base + h * HOUR;
      await s.engine.tick();
      await s.engine.tick();
    }
    const kinds = s.store.openAlerts().filter((a) => a.kind === "waiting_for_host");
    expect(kinds).toHaveLength(3);
  });

  it("asks again about a waiting deposit later each time, not on every pass", async () => {
    const { s, r } = await waitingRelease();
    s.clock.now = START - 24 * HOUR - 1;
    await s.engine.guestCancel(r.id);
    await s.engine.tick();
    const asked = vi.spyOn(s.engine, "carryOut");
    for (let i = 0; i < 5; i++) {
      s.clock.now += 1000;
      await s.engine.tick();
    }
    expect(asked).not.toHaveBeenCalled();
    s.clock.now += 6 * 60_000;
    await s.engine.tick();
    expect(asked).toHaveBeenCalledTimes(1);
    s.clock.now += 6 * 60_000;
    s.net.hostOnline = true;
    s.net.hostCancels(r.hash);
    await s.engine.tick();
    expect(s.store.rsvp(r.id)?.state).toBe("released_cancel");
  });

  it("counts the refunds waiting on this host and how long the oldest has waited", async () => {
    const { s, r } = await waitingRelease();
    s.clock.now = START - 24 * HOUR - 1;
    await s.engine.guestCancel(r.id);
    s.clock.now += 5 * HOUR;
    expect(s.engine.waitingOnHost("h1")).toEqual({ count: 1, oldestHours: 5 });
    expect(s.engine.waitingOnHost("nobody")).toEqual({ count: 0, oldestHours: 0 });
  });

  it("waits for the host's wallet to settle a no-show, then records it paid", async () => {
    const { s, r } = await waitingRelease();
    s.clock.now = START + HOUR;
    await s.engine.tick();
    expect(s.store.rsvp(r.id)?.state).toBe("locked");
    expect(s.store.openTasks("h1").map((t) => t.kind)).toContain("settle");
    expect(s.engine.secretForSettling(r.id)).toMatch(/^0x[0-9a-f]{64}$/);
    s.net.hostOnline = true;
    s.net.hostSettles(r.hash);
    await s.engine.tick();
    expect(s.store.rsvp(r.id)?.state).toBe("claimed_noshow");
  });

  it("gives out the secret only for a deposit the rule has decided to pay", async () => {
    const s = setup({ ours: true });
    const r = await lockOne(s);
    expect(() => s.engine.secretForSettling(r.id)).toThrow();
  });
});

describe("quick follow-up after a decision that waits for the host's wallet", () => {
  it("notices a wallet that signs within a second", async () => {
    const clock = { now: T0 };
    const net = new FakeNetwork(() => clock.now);
    const engine = new Engine(new Store(openDb(":memory:")), net, { sealKey, signKey: engineKey.secretKey, now: () => clock.now, newId: (() => { let n = 0; return () => `q${++n}`; })(), followUp: { stepMs: 5, maxMs: 2000 } });
    engine.createHost({ id: "h1", name: "Tunde", doorPub: doorKey.publicKey });
    engine.createEvent({ id: "e1", host: "h1", title: "Meetup", place: "", start: START, deposit: 300, spots: 3, grace_min: 30, free_cancel_h: 24, lock_window_h: 24, label: "OURS" });
    clock.now = START - 20 * HOUR;
    const r = engine.book("e1", "g1", "OURS");
    const prep = engine.prepareLock(r.id);
    net.make(prep.hash);
    engine.attachInvoice(r.id, "inv", prep.finalExpiryDeltaMs);
    net.guestPays(prep.hash);
    await engine.observeLock(r.id);
    clock.now = START - 25 * HOUR + 24 * HOUR - 1; // free cancel still open
    clock.now = START - 24 * HOUR - 1;
    await engine.guestCancel(r.id);
    expect(engine.store.rsvp(r.id)?.state).toBe("locked");
    setTimeout(() => net.hostCancels(prep.hash), 30);
    await new Promise((res) => setTimeout(res, 150));
    expect(engine.store.rsvp(r.id)?.state).toBe("released_cancel");
  });
});

describe("a slow network", () => {
  it("does not hold up the answer to a decision", async () => {
    const clock = { now: T0 };
    const net = new FakeNetwork(() => clock.now);
    net.oursHosts.add("h1");
    const slow = net.invoiceState.bind(net);
    net.invoiceState = async (hash) => {
      await new Promise((r) => setTimeout(r, 400));
      return slow(hash);
    };
    let n = 0;
    const engine = new Engine(new Store(openDb(":memory:")), net, { sealKey, signKey: engineKey.secretKey, now: () => clock.now, newId: () => `s${++n}`, followUp: { stepMs: 20, maxMs: 3000 }, answerWithinMs: 50 });
    engine.createHost({ id: "h1", name: "T", doorPub: doorKey.publicKey, ours: true });
    engine.createEvent({ id: "e1", host: "h1", title: "M", place: "", start: START, deposit: 300, spots: 3, grace_min: 30, free_cancel_h: 24, lock_window_h: 24, label: "OURS" });
    clock.now = START - 20 * HOUR;
    const r = engine.book("e1", "g1", "OURS");
    const prep = engine.prepareLock(r.id);
    net.make(prep.hash);
    engine.attachInvoice(r.id, "inv", prep.finalExpiryDeltaMs);
    net.guestPays(prep.hash);
    await engine.observeLock(r.id);
    clock.now = START - 24 * HOUR - 1;
    const t0 = Date.now();
    await engine.guestCancel(r.id);
    expect(Date.now() - t0).toBeLessThan(300);
    expect(engine.store.rsvp(r.id)?.pending_to).toBe("released_cancel");
    expect(engine.store.notices(r.id)).toHaveLength(1);
    await new Promise((res) => setTimeout(res, 2500));
    expect(engine.store.rsvp(r.id)?.state).toBe("released_cancel");
  });
});

describe("one slow wallet among several", () => {
  it("does not hold up the other deposits in a pass", async () => {
    const s = setup({ ours: true });
    const a = await lockOne(s, "a");
    const b = await lockOne(s, "b");
    s.clock.now = START + HOUR;
    s.store.setPending(a.id, "claimed_noshow", s.clock.now);
    s.store.setPending(b.id, "claimed_noshow", s.clock.now);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => (release = resolve));
    const real = s.net.invoiceState.bind(s.net);
    s.net.invoiceState = async (hash) => {
      if (hash === a.hash) await hold;
      return real(hash);
    };
    const pass = s.engine.tick();
    await new Promise((r) => setTimeout(r, 100));
    expect(s.store.rsvp(b.id)?.state).toBe("claimed_noshow");
    expect(s.store.rsvp(a.id)?.state).toBe("locked");
    release();
    await pass;
    expect(s.store.rsvp(a.id)?.state).toBe("claimed_noshow");
  });
});

describe("what the nodes really read back", () => {
  // Read from the nodes on the test network for three deposits asked to last 160, 300 and 480 minutes (12 Dec 2026).
  const READ_BACK = [
    { askedMin: 480, lockedAt: Date.parse("2026-12-12T16:42:35Z"), guestSide: Date.parse("2026-12-14T23:22:31Z"), hostSide: Date.parse("2026-12-14T19:22:31Z") },
    { askedMin: 160, lockedAt: Date.parse("2026-12-12T16:38:30Z"), guestSide: Date.parse("2026-12-16T05:58:36Z"), hostSide: Date.parse("2026-12-16T01:58:36Z") },
    { askedMin: 300, lockedAt: Date.parse("2026-12-12T16:42:31Z"), guestSide: Date.parse("2026-12-24T04:22:27Z"), hostSide: Date.parse("2026-12-16T05:42:29Z") },
  ];

  for (const row of READ_BACK) {
    it(`shows the guest the real expiry, not the ${row.askedMin} minutes that were asked for`, async () => {
      const s = setup();
      s.net.legExpiries = async () => [row.hostSide, row.guestSide];
      const r = await lockOne(s);
      expect(s.engine.refundBy(r.id)).toBe(row.guestSide);
      expect(s.engine.refundBy(r.id)).not.toBe(row.lockedAt + row.askedMin * MINUTE);
      expect(row.guestSide - row.lockedAt).toBeGreaterThan(2 * 24 * HOUR - 6 * HOUR);
    });

    it(`keeps the hard deadline 12 hours before the shortest leg (${row.askedMin} minutes asked)`, async () => {
      const s = setup();
      s.net.legExpiries = async () => [row.hostSide, row.guestSide];
      const r = await lockOne(s);
      expect(r.deadline).toBe(Math.min(row.hostSide, row.guestSide) - 12 * HOUR);
    });
  }
});

describe("the cheat-check test switch", () => {
  const settledAnyway = async (label: "OURS" | "PUBLIC", on: boolean) => {
    // The switch looks at the event's label: only events we made.
    const s = setup({ ours: true });
    const engine2 = new Engine(s.engine.store, s.net, { sealKey, signKey: engineKey.secretKey, now: () => s.clock.now, followUp: { stepMs: 1, maxMs: 0 }, testAttack: on });
    const r = await lockOne(s);
    s.store.db.prepare("update events set label = ? where id = ?").run(label, "e1");
    s.clock.now = START - 5 * MINUTE;
    await engine2.checkIn(r.id, makeDoorPass("e1", s.clock.now, doorKey.secretKey));
    return { net: s.net, rsvp: s.store.rsvp(r.id)!, notices: s.store.notices(r.id) };
  };

  it("is off by default: a check-in cancels the invoice and the host is never paid", async () => {
    const out = await settledAnyway("OURS", false);
    expect(out.rsvp.state).toBe("released_checkin");
    expect(out.net.settleCalls).toHaveLength(0);
  });

  it("when on, settles a released deposit of ours to the host anyway, with the release receipt signed", async () => {
    const out = await settledAnyway("OURS", true);
    expect(out.net.settleCalls).toHaveLength(1);
    expect(out.notices.some((n) => (n.body as { outcome: string }).outcome === "released_checkin")).toBe(true);
  });

  it("never touches a deposit at an event that is not ours, even when on", async () => {
    const out = await settledAnyway("PUBLIC", true);
    expect(out.net.settleCalls).toHaveLength(0);
  });
});

describe("a slow host wallet", () => {
  it("does not hold up the other deposits in the same pass, and its deposit is finished by a later pass", async () => {
    const s = setup({ ours: true });
    const engine2 = new Engine(s.store, s.net, { sealKey, signKey: engineKey.secretKey, now: () => s.clock.now, followUp: { stepMs: 1, maxMs: 0 }, tickBudgetMs: 60 });
    const slow = await lockOne(s, "slow");
    const quick = await lockOne(s, "quick");
    // One deposit is released by the host, but the host's wallet answers very slowly; the other is a no-show.
    const real = s.net.cancelForHost.bind(s.net);
    let calls = 0;
    s.net.cancelForHost = async (h, hash) => {
      calls++;
      if (hash === slow.hash) await new Promise((r) => setTimeout(r, 400));
      return real(h, hash);
    };
    s.store.setPending(slow.id, "released_cancel", s.clock.now);
    s.clock.now = START + HOUR;
    const t0 = Date.now();
    await engine2.tick();
    expect(Date.now() - t0).toBeLessThan(300);
    expect(s.store.rsvp(quick.id)?.state).toBe("claimed_noshow");
    expect(s.store.rsvp(slow.id)?.state).toBe("locked");
    await new Promise((r) => setTimeout(r, 450));
    await engine2.tick();
    expect(s.store.rsvp(slow.id)?.state).toBe("released_cancel");
    expect(calls).toBeGreaterThan(0);
  });
});
