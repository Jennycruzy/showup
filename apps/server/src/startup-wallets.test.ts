import { describe, expect, it } from "vitest";
import { openDb } from "./engine/db.js";
import { Store } from "./engine/store.js";
import { startupWallets } from "./startup-wallets.js";

describe("the wallets that come back at start", () => {
  it("are the first wallet of each of our hosts and those holding a locked deposit or an unpaid share", () => {
    const store = new Store(openDb(":memory:"));
    const db = store.db;
    const now = Date.now();
    db.prepare("insert into hosts (id, name, door_pub, ours, created) values ('a', 'A', 'x', 1, ?), ('b', 'B', 'x', 1, ?), ('c', 'C', 'x', 0, ?)").run(now, now, now);
    const ev = (id: string, host: string) =>
      db.prepare("insert into events (id, host, title, place, start, deposit, spots, grace_min, free_cancel_h, lock_window_h, lock_close_min, door_open_min, created) values (?, ?, 't', '', ?, 10, 10, 10, 0, 24, 60, 60, ?)").run(id, host, now, now);
    ev("ea", "a");
    ev("eb", "b");
    ev("ec", "c");
    const rsvp = (id: string, event: string, state: string, recv: number, hash: string) =>
      db.prepare("insert into rsvps (id, event, guest_ref, label, state, hash, secret_enc, recv, created) values (?, ?, 'g', 'OURS', ?, ?, 'x', ?, ?)").run(id, event, state, hash, recv, now);
    rsvp("r1", "ea", "locked", 7, "h1");
    rsvp("r2", "ea", "claimed_noshow", 9, "h2");
    rsvp("r3", "eb", "released_checkin", 4, "h3");
    rsvp("r4", "ec", "locked", 5, "h4");
    db.prepare("insert into payouts (event, rsvp, amount, hash, recv, state, created) values ('eb', 'r3', 1, 'p1', 3, 'owed', ?), ('eb', 'r3', 1, 'p2', 6, 'paid', ?)").run(now, now);
    expect(startupWallets(store)).toEqual([
      { host: "a", idx: 0 },
      { host: "a", idx: 7 },
      { host: "b", idx: 0 },
      { host: "b", idx: 3 },
    ]);
  });
});
