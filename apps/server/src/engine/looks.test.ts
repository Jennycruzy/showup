import { describe, expect, it } from "vitest";
import { HOUR, newSigningKey } from "@showup/engine";
import { openDb } from "./db.js";
import { Engine } from "./engine.js";
import { FakeNetwork } from "./fake.js";
import { Store } from "./store.js";

const T0 = 1_790_000_000_000;
const START = T0 + 30 * HOUR;

describe("a host wallet that stops answering", () => {
  it("does not hold up the keeper: its look fails after the limit and the other deposit still locks", async () => {
    const clock = { now: START - 20 * HOUR };
    const net = new FakeNetwork(() => clock.now);
    const store = new Store(openDb(":memory:"));
    const engine = new Engine(store, net, { sealKey: `0x${"07".repeat(32)}`, signKey: newSigningKey().secretKey, now: () => clock.now, followUp: { stepMs: 1, maxMs: 0 }, lookWithinMs: 200 });
    engine.createHost({ id: "h1", name: "H", doorPub: newSigningKey().publicKey });
    engine.createEvent({ id: "e1", host: "h1", title: "T", place: "", start: START, deposit: 10, spots: 5, grace_min: 30, free_cancel_h: 24, lock_window_h: 24, label: "OURS" });
    const hashes: string[] = [];
    const ids: string[] = [];
    for (const g of ["silent", "fine"]) {
      const r = engine.book("e1", g, "OURS");
      const prep = engine.prepareLock(r.id);
      net.make(prep.hash);
      engine.attachInvoice(r.id, `inv-${r.id}`, prep.finalExpiryDeltaMs);
      net.guestPays(prep.hash);
      hashes.push(prep.hash);
      ids.push(r.id);
    }
    const look = net.invoiceState.bind(net);
    net.invoiceState = (h: string) => (h === hashes[0] ? new Promise(() => undefined) : look(h));
    const t = Date.now();
    await engine.tick();
    expect(Date.now() - t).toBeLessThan(3000);
    expect(store.rsvp(ids[0]!)!.state).toBe("booked");
    expect(store.rsvp(ids[1]!)!.state).toBe("locked");
  });
});
