import { describe, expect, it } from "vitest";
import { HOUR, MINUTE, makeDoorPass, newSigningKey, PAYOUT_SIZES, type NoShowTo } from "@showup/engine";
import { openDb } from "./db.js";
import { Engine } from "./engine.js";
import { FakeNetwork } from "./fake.js";
import { PayoutError } from "./payouts.js";
import { Store } from "./store.js";

const T0 = 1_790_000_000_000;
const START = T0 + 30 * HOUR;
const sealKey = `0x${"07".repeat(32)}`;
const engineKey = newSigningKey();
const doorKey = newSigningKey();

function setup(mode: NoShowTo = "half", deposit = 10) {
  const clock = { now: T0 };
  const net = new FakeNetwork(() => clock.now);
  const store = new Store(openDb(":memory:"));
  let n = 0;
  const engine = new Engine(store, net, { sealKey, signKey: engineKey.secretKey, now: () => clock.now, newId: () => `id${++n}`, followUp: { stepMs: 1, maxMs: 0 } });
  engine.createHost({ id: "h1", name: "Tunde", doorPub: doorKey.publicKey, ours: true });
  net.oursHosts.add("h1");
  engine.createEvent({ id: "e1", host: "h1", title: "Meetup", place: "Lagos", start: START, deposit, spots: 20, grace_min: 30, free_cancel_h: 24, lock_window_h: 24, label: "OURS", noshow_to: mode });
  return { clock, net, store, engine };
}

/** Ten guests lock; the first `came` check in; the rest do not. The ready invoices of those who came are handed over. */
async function eventOf(s: ReturnType<typeof setup>, guests: number, came: number, withInvoices = true) {
  const ids: string[] = [];
  for (let g = 0; g < guests; g++) {
    s.clock.now = START - 20 * HOUR;
    const r = s.engine.book("e1", `g${g}`, "OURS");
    const prep = s.engine.prepareLock(r.id);
    s.net.make(prep.hash);
    s.engine.attachInvoice(r.id, `inv-${r.id}`, prep.finalExpiryDeltaMs);
    s.net.guestPays(prep.hash);
    await s.engine.observeLock(r.id);
    ids.push(r.id);
  }
  s.clock.now = START - 5 * MINUTE;
  for (const id of ids.slice(0, came)) {
    await s.engine.checkIn(id, makeDoorPass("e1", s.clock.now, doorKey.secretKey));
    if (withInvoices) {
      const list = PAYOUT_SIZES.flatMap((size) => Array.from({ length: 4 }, (_, i) => ({ amount: size, invoice: `pay-${id}-${size}-${i}`, hash: `0x${id}-${size}-${i}` })));
      s.engine.payouts.addReadyInvoices(id, list, s.clock.now);
    }
  }
  s.clock.now = START + HOUR;
  return ids;
}

describe("sharing the no-show money", () => {
  it("shares half of four no-shows' deposits among the six who came, and pays them from the host's wallet", async () => {
    const s = setup("half");
    const ids = await eventOf(s, 10, 6);
    await s.engine.tick(); // the four no-shows are claimed
    expect(ids.slice(6).every((id) => s.store.rsvp(id)!.state === "claimed_noshow")).toBe(true);
    await s.engine.tick(); // planned and paid
    const sum = s.engine.payouts.summary("e1");
    expect(sum).toMatchObject({ planned: true, mode: "half", pool: 40, attendees: 6, each: 3, hostPart: 22, promised: 18, sent: 18, owed: 0 });
    expect(s.net.payCalls.reduce((t, c) => t + c.amount, 0)).toBe(18);
    for (const id of ids.slice(0, 6)) expect(s.engine.payouts.forGuest(id).amount).toBe(3);
    for (const id of ids.slice(6)) expect(s.engine.payouts.forGuest(id).amount).toBe(0);
  });

  it("sends several payments at the same moment, never more than six", async () => {
    const s = setup("came");
    await eventOf(s, 8, 6);
    let now = 0;
    let most = 0;
    s.net.payForHost = async (_h, _i, hash, amount) => {
      now++;
      most = Math.max(most, now);
      await new Promise((r) => setTimeout(r, 15));
      now--;
      s.net.payCalls.push({ hostId: "h1", hash, amount });
      return true;
    };
    await s.engine.tick();
    await s.engine.tick();
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(6);
    expect(s.net.payCalls.length).toBeGreaterThan(6);
    expect(new Set(s.net.payCalls.map((c) => c.hash)).size).toBe(s.net.payCalls.length);
  });

  it("looks at delivery only every half minute, and only for recent payments", async () => {
    const s = setup("came");
    await eventOf(s, 4, 2);
    await s.engine.tick();
    await s.engine.tick();
    let looks = 0;
    s.net.payoutDelivered = async () => {
      looks++;
      return false;
    };
    s.clock.now += 31_000;
    await s.engine.tick();
    const first = looks;
    expect(first).toBeGreaterThan(0);
    await s.engine.tick();
    expect(looks).toBe(first); // not again within the half minute
    s.clock.now += 4 * 86_400_000; // payments older than three days are not polled
    await s.engine.tick();
    expect(looks).toBe(first);
  });

  it("plans once, and never pays the same invoice twice", async () => {
    const s = setup("came");
    await eventOf(s, 5, 3);
    await s.engine.tick();
    await s.engine.tick();
    const first = s.net.payCalls.length;
    await s.engine.tick();
    await s.engine.tick();
    expect(s.net.payCalls).toHaveLength(first);
    expect(new Set(s.net.payCalls.map((c) => c.hash)).size).toBe(first);
  });

  it("shares nothing when the host keeps it all", async () => {
    const s = setup("me");
    await eventOf(s, 6, 2);
    await s.engine.tick();
    await s.engine.tick();
    expect(s.net.payCalls).toEqual([]);
    expect(s.engine.payouts.summary("e1")).toMatchObject({ planned: true, each: 0, hostPart: 40, promised: 0 });
  });

  it("waits while any deposit is still undecided", async () => {
    const s = setup("half");
    await eventOf(s, 4, 2);
    s.net.hostOnline = false; // the no-shows cannot be settled yet
    await s.engine.tick();
    expect(s.engine.payouts.summary("e1").planned).toBe(false);
    expect(s.net.payCalls).toEqual([]);
  });

  it("shows what is still owed when an attendee's ready invoices cannot cover the share", async () => {
    const s = setup("came", 1000);
    const ids = await eventOf(s, 3, 1, false);
    s.engine.payouts.addReadyInvoices(ids[0]!, [{ amount: 125, invoice: "i1", hash: "0xa" }, { amount: 125, invoice: "i2", hash: "0xb" }], s.clock.now);
    await s.engine.tick();
    await s.engine.tick();
    const g = s.engine.payouts.forGuest(ids[0]!);
    expect(g.amount).toBe(2000); // the whole pool of two no-shows goes to the one who came
    expect(g.owed + g.sent).toBe(2000);
    expect(g.sent).toBe(250);
    expect(g.owed).toBe(1750); // owed, never silently dropped
  });

  it("marks a payment paid once the attendee's wallet has taken it", async () => {
    const s = setup("came");
    await eventOf(s, 3, 1);
    await s.engine.tick();
    await s.engine.tick();
    for (const c of s.net.payCalls) s.net.delivered.add(c.hash);
    s.clock.now += 31_000; // delivery is looked at every half minute
    await s.engine.tick();
    const sum = s.engine.payouts.summary("e1");
    expect(sum.sent).toBe(0);
    expect(sum.paid).toBe(s.engine.payouts.hostRecord("h1").paid);
    expect(s.engine.payouts.hostRecord("h1")).toMatchObject({ events: 1, percent: 100 });
  });

  it("counts a host who came with Arrived as having come, but not one who was waived", async () => {
    const s = setup("came");
    const ids = await eventOf(s, 3, 0);
    s.clock.now = START - 5 * MINUTE;
    await s.engine.waive(ids[0]!);
    await s.engine.checkIn(ids[1]!, makeDoorPass("e1", s.clock.now, doorKey.secretKey));
    s.clock.now = START + HOUR;
    await s.engine.tick();
    await s.engine.tick();
    expect(s.engine.payouts.summary("e1")).toMatchObject({ pool: 10, attendees: 1 });
  });
});

describe("ready invoices", () => {
  it("are kept to four of each size and refused in any other size", () => {
    const s = setup();
    const r = s.engine.book("e1", "g", "OURS");
    const six = Array.from({ length: 6 }, (_, i) => ({ amount: 5, invoice: `i${i}`, hash: `0x${i}` }));
    expect(s.engine.payouts.addReadyInvoices(r.id, six, 1).added).toBe(4);
    expect(() => s.engine.payouts.addReadyInvoices(r.id, [{ amount: 7, invoice: "x", hash: "0xz" }], 1)).toThrow(PayoutError);
    expect(() => s.engine.payouts.addReadyInvoices("nope", [], 1)).toThrow(PayoutError);
  });

  it("are never added twice for the same hash", () => {
    const s = setup();
    const r = s.engine.book("e1", "g", "OURS");
    const one = [{ amount: 5, invoice: "i", hash: "0x1" }];
    expect(s.engine.payouts.addReadyInvoices(r.id, one, 1).added).toBe(1);
    expect(s.engine.payouts.addReadyInvoices(r.id, one, 1).added).toBe(0);
  });

  it("refuses a setting that is not one of the three choices", () => {
    const s = setup();
    expect(() => s.engine.payouts.setNoShowTo("e1", "everyone" as NoShowTo)).toThrow(PayoutError);
  });
});

describe("receiving wallets", () => {
  it("take eight deposits each, then a new one, and every host counts on its own", () => {
    const s = setup();
    s.engine.createHost({ id: "h2", name: "Other", doorPub: doorKey.publicKey, ours: true });
    const make = (n: number, host = "e1") => {
      const r = s.engine.book(host, `g${n}`, "OURS");
      s.store.db.prepare("update rsvps set invoice = 'inv' where id = ?").run(r.id);
      return s.store.rsvp(r.id)!.hash;
    };
    const idx = Array.from({ length: 20 }, (_, n) => s.store.assignReceivingWallet("h1", make(n), 8));
    expect(idx.filter((i) => i === 0)).toHaveLength(8);
    expect(idx.filter((i) => i === 1)).toHaveLength(8);
    expect(idx.filter((i) => i === 2)).toHaveLength(4);
    const hash = make(99);
    const again = s.store.assignReceivingWallet("h1", hash, 8);
    expect(s.store.assignReceivingWallet("h1", hash, 8)).toBe(again);
    expect(s.store.receivingWalletOf(hash)).toBe(again);
    expect(s.store.receivingWalletOf("0xnothing")).toBe(0);
  });

  it("says which receiving wallet the next deposit will use, without taking it", () => {
    const s = setup();
    expect(s.store.nextReceivingWallet("h1", 8)).toBe(0);
    for (let n = 0; n < 10; n++) {
      const r = s.engine.book("e1", `g${n}`, "OURS");
      s.store.db.prepare("update rsvps set invoice = 'inv' where id = ?").run(r.id);
      s.store.assignReceivingWallet("h1", r.hash, 8);
    }
    expect(s.store.nextReceivingWallet("h1", 8)).toBe(1);
    expect(s.store.nextReceivingWallet("h1", 8)).toBe(1);
  });

  it("pay each share from the wallets that took the no-show money, the one holding most first", async () => {
    const s = setup("came", 10);
    const ids = await eventOf(s, 8, 2);
    // The six no-shows were taken by two receiving wallets: 4 by the first, 2 by the second.
    ids.slice(2).forEach((id, n) => s.store.db.prepare("update rsvps set recv = ? where id = ?").run(n < 4 ? 0 : 1, id));
    await s.engine.tick();
    await s.engine.tick();
    const rows = s.store.db.prepare("select recv, sum(amount) as total from payouts where invoice is not null group by recv").all() as unknown as { recv: number; total: number }[];
    const byWallet = Object.fromEntries(rows.map((r) => [r.recv, r.total]));
    // Every payment is made from one of the two wallets that took the no-shows' money, the one holding most of it first.
    expect(Object.keys(byWallet).map(Number).every((w) => w === 0 || w === 1)).toBe(true);
    expect(byWallet[0] ?? 0).toBeGreaterThanOrEqual(byWallet[1] ?? 0);
    expect(Object.values(byWallet).reduce((a, b) => a + b, 0)).toBe(60);
  });
});
