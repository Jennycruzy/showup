import { describe, expect, it } from "vitest";
import { newSigningKey } from "@showup/engine";
import { openDb } from "./engine/db.js";
import { Engine } from "./engine/engine.js";
import { FakeNetwork } from "./engine/fake.js";
import { Store } from "./engine/store.js";
import { lookEveryMs, MAX_PROOF, ProofRunner, summarize } from "./proof-run.js";

const door = newSigningKey();

function setup(payers = 3, wrap?: (make: (hash: string) => string) => (hash: string) => Promise<string>, extra: { log?: (line: string) => void; refuse?: number; stopped?: number; lockWaitMs?: number; leadMs?: number } = {}) {
  const net = new FakeNetwork();
  net.oursHosts.add("proof-host");
  const store = new Store(openDb(":memory:"));
  const engine = new Engine(store, net, { sealKey: `0x${"07".repeat(32)}`, signKey: newSigningKey().secretKey, followUp: { stepMs: 1, maxMs: 0 }, answerWithinMs: 200, lookWithinMs: 300 });
  engine.createHost({ id: "proof-host", name: "Proof host", doorPub: door.publicKey, ours: true });
  const paid: string[] = [];
  const slots: number[] = [];
  const back: string[][] = [];
  const runner = new ProofRunner({
    engine,
    hostId: "proof-host",
    doorSecret: () => door.secretKey,
    makeInvoice: async (_h, hash, _a, _d, slot) => {
      slots.push(slot);
      const made = wrap ? await wrap((h) => (net.make(h), h))(hash) : (net.make(hash), hash);
      return made;
    },
    payers: Array.from({ length: payers }, (_, p) => ({
      pay: async (invoice) => {
        if (p === extra.refuse) throw new Error("no route to the host");
        paid.push(`${p}:${invoice}`);
        net.guestPays(invoice);
      },
      takeBack: async (hashes) => void back.push(hashes),
      ok: () => p !== extra.stopped,
    })),
    leadMs: extra.leadMs ?? 700,
    graceMin: 0,
    lockCloseMin: 0,
    adminMax: 80,
    log: extra.log,
    lockWaitMs: extra.lockWaitMs ?? (extra.refuse === undefined ? undefined : 1500),
  });
  const ticker = setInterval(() => void engine.tick(), 100);
  return { net, engine, runner, paid, back, slots, stop: () => clearInterval(ticker) };
}

// A run takes about a second and a half here, but on a busy two-core machine its timers wait far longer: allow two minutes.
const finish = async (runner: ProofRunner, id: string, withinMs = 120_000) => {
  const until = Date.now() + withinMs;
  while (Date.now() < until) {
    const run = runner.get(id)!;
    if (run.stage === "done" || run.stage === "failed") return run;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("the run did not finish");
};

describe("the stress proof", () => {
  it("leaves out a paying wallet that has stopped, and says so", async () => {
    const lines: string[] = [];
    const s = setup(3, undefined, { log: (l) => lines.push(l), stopped: 1 });
    const run = s.runner.start(6, { admin: true });
    const done = await finish(s.runner, run.id);
    s.stop();
    expect(done.rows.every((r) => r.state.startsWith("released") || r.state.startsWith("claimed"))).toBe(true);
    expect(s.paid.every((p) => !p.startsWith("1:"))).toBe(true);
    expect(lines.some((l) => /1 of 3 paying wallets have stopped/.test(l))).toBe(true);
  }, 45_000);

  it("logs every step of every paying wallet, so a wallet that stops shows where", async () => {
    const lines: string[] = [];
    const s = setup(2, undefined, { log: (l) => lines.push(l), refuse: 1 });
    s.runner.start(4, { admin: true });
    for (let i = 0; i < 400 && !lines.some((l) => l.includes("no lock seen")); i++) await new Promise((r) => setTimeout(r, 50));
    s.stop();
    const of = (n: number) => lines.filter((l) => l.includes(`deposit ${n} `)).map((l) => l.replace(/^proof \S+ deposit \d+ \(wallet \d+\): /, "").replace(/ after \d+ ms/, "").replace(/\(looked.*/, "").trim());
    expect(of(1)).toEqual(["invoice asked", "invoice got", "pay sent", "pay result: ok", "lock seen"]);
    expect(of(2).slice(0, 4)).toEqual(["invoice asked", "invoice got", "pay sent", "pay result: refused: no route to the host"]);
    expect(of(2).at(-1)).toMatch(/^no lock seen/);
  }, 30_000);

  it("ends the wait by the clock when a look at a host wallet never answers", async () => {
    const lines: string[] = [];
    const s = setup(2, undefined, { log: (l) => lines.push(l), refuse: 1 });
    const ports = (s.engine as unknown as { ports: { invoiceState: (h: string) => Promise<unknown> } }).ports;
    const look = ports.invoiceState.bind(ports);
    let first = "";
    ports.invoiceState = (h: string) => ((first ||= h) === h ? new Promise(() => undefined) : look(h));
    const started = Date.now();
    const run = s.runner.start(4, { admin: true });
    for (let i = 0; i < 300 && !lines.some((l) => /deposit 1 .*no lock seen/.test(l)); i++) await new Promise((r) => setTimeout(r, 50));
    s.stop();
    // The wait is 1.5 s; the look that never answers does not stretch it.
    expect(Date.now() - started).toBeLessThan(6_000);
    expect(s.runner.get(run.id)!.rows[0]!.state).toBe("not locked");
  }, 30_000);

  it("counts a deposit that locked after the run stopped looking, and lets it come as planned", async () => {
    let engine: { store: { db: { prepare: (q: string) => { run: (...a: unknown[]) => unknown } }; rsvp: (id: string) => { state: string } | undefined } } | undefined;
    let lateRsvp = "";
    const s = setup(2, undefined, {
      lockWaitMs: 1200,
      leadMs: 5000,
      // The run gives up on deposit 1; the engine sees it locked a moment later, as a slow host wallet would report it.
      log: (line) => {
        if (/deposit 1 .*no lock seen/.test(line) && engine && lateRsvp) engine.store.db.prepare("update rsvps set state = 'locked', locked_at = ? where id = ?").run(Date.now(), lateRsvp);
      },
    });
    engine = s.engine as never;
    const ports = (s.engine as unknown as { ports: { invoiceState: (h: string) => Promise<unknown> } }).ports;
    const look = ports.invoiceState.bind(ports);
    const quietUntil = Date.now() + 1500;
    let first = "";
    ports.invoiceState = async (h: string) => {
      if ((first ||= h) === h && Date.now() < quietUntil) await new Promise((r) => setTimeout(r, quietUntil - Date.now()));
      return look(h);
    };
    const run = s.runner.start(4, { admin: true });
    lateRsvp = run.rows[0]!.rsvp;
    const done = await finish(s.runner, run.id);
    s.stop();
    expect(done.rows[0]!.lockMs).not.toBeNull();
    expect(done.rows[0]!.state).toBe("released_checkin");
    expect(summarize(done).lockedCount).toBe(4);
  }, 40_000);

  it("locks all deposits at once, releases half at the door and claims the rest, and times each", async () => {
    const s = setup();
    const run = s.runner.start(10);
    expect(run).toMatchObject({ n: 10, label: "JUDGE", network: "CKB testnet" });
    const done = await finish(s.runner, run.id);
    s.stop();
    expect(done.message).toBeUndefined();
    expect(done.stage).toBe("done");
    expect(done.rows).toHaveLength(10);
    expect(done.rows.every((r) => r.lockMs !== null)).toBe(true);
    const sum = summarize(done);
    expect(sum).toMatchObject({ lockedCount: 10, releasedCount: 5, claimedCount: 5 });
    expect(done.rows.filter((r) => r.plan === "come").every((r) => r.state === "released_checkin" && r.decideMs !== null && r.moneyBackMs !== null)).toBe(true);
    expect(done.rows.filter((r) => r.plan === "no-show").every((r) => r.state === "claimed_noshow" && r.decideMs !== null)).toBe(true);
    expect(done.allLockedMs).not.toBeNull();
  });

  it("spreads the payments over the guest wallets and hands the released deposits back through the same wallets", async () => {
    const s = setup(3);
    const run = s.runner.start(9);
    await finish(s.runner, run.id);
    s.stop();
    for (const p of [0, 1, 2]) expect(s.paid.filter((x) => x.startsWith(`${p}:`)).length).toBe(3);
    expect(s.back.flat()).toHaveLength(5); // the five who came
  });

  it("refuses a number outside 1 to 50, and a second run while one is going", async () => {
    const s = setup();
    expect(() => s.runner.start(0)).toThrow(/between 1 and 50/);
    expect(() => s.runner.start(MAX_PROOF + 1)).toThrow(/between 1 and 50/);
    const run = s.runner.start(2);
    expect(() => s.runner.start(2)).toThrow(/A run is going/);
    await finish(s.runner, run.id);
    s.stop();
    expect(s.runner.busy()).toBe(false);
    expect(() => s.runner.start(2)).not.toThrow();
  });

  it("says plainly when the proof wallets are not ready", () => {
    const s = setup(0);
    s.stop();
    expect(() => s.runner.start(5)).toThrow(/still being made/);
  });

  it("keeps finished runs, newest first", async () => {
    const s = setup();
    const a = s.runner.start(2);
    await finish(s.runner, a.id);
    await new Promise((r) => setTimeout(r, 5));
    const b = s.runner.start(2);
    await finish(s.runner, b.id);
    s.stop();
    expect(s.runner.list().map((r) => r.id)).toEqual([b.id, a.id]);
  });
});

describe("a scripted run of ours", () => {
  it("may be bigger than the public limit, and is labelled OURS", async () => {
    const s = setup();
    expect(() => s.runner.start(60)).toThrow(/between 1 and 50/);
    expect(() => s.runner.start(81, { admin: true })).toThrow(/between 1 and 80/);
    const run = s.runner.start(60, { admin: true });
    expect(run.label).toBe("OURS");
    expect(s.engine.store.event(run.event)?.label).toBe("OURS");
    expect(s.engine.store.event(run.event)?.spots).toBe(65);
    await finish(s.runner, run.id);
    s.stop();
    // All 60 lock and every one ends released or claimed. The half-and-half split is its own test above: here, on a busy
    // machine, a guest who comes can reach the door after the zero-minute grace and rightly count as a no-show.
    const sum = summarize(s.runner.get(run.id)!);
    expect(sum.lockedCount).toBe(60);
    expect(sum.releasedCount + sum.claimedCount).toBe(60);
    expect(sum.releasedCount).toBeGreaterThan(0);
  }, 150_000);

  it("makes the invoices a dozen at a time and tries again when one fails", async () => {
    let going = 0;
    let most = 0;
    let failed = 0;
    const s = setup(3, (make) => async (hash) => {
      going++;
      most = Math.max(most, going);
      await new Promise((resolve) => setTimeout(resolve, 5));
      going--;
      if (failed < 3) {
        failed++;
        throw new Error("fetch failed");
      }
      return make(hash);
    });
    const run = s.runner.start(30, { admin: true });
    await finish(s.runner, run.id);
    s.stop();
    expect([...new Set(s.slots)].sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, i) => i));
    expect(most).toBeLessThanOrEqual(12);
    expect(failed).toBe(3);
    expect(summarize(s.runner.get(run.id)!)).toMatchObject({ lockedCount: 30 });
  }, 150_000);

  it("lets a run of ours use a smaller deposit, and refuses one the public may not use", () => {
    const s = setup();
    const run = s.runner.start(4, { admin: true, deposit: 2 });
    expect(run.deposit).toBe(2);
    expect(s.engine.store.event(run.event)?.deposit).toBe(2);
    s.stop();
  });

  it("keeps the public run at 10 CKB and refuses a deposit outside 1 to 10", async () => {
    const s = setup();
    expect(() => s.runner.start(4, { admin: true, deposit: 11 })).toThrow(/between 1 and 10/);
    const run = s.runner.start(3, { deposit: 1 });
    expect(run.deposit).toBe(10);
    await finish(s.runner, run.id);
    s.stop();
  }, 20_000);
});

describe("how often a run looks for its locks", () => {
  it("is every half second up to 50 deposits and less often as the run grows", () => {
    expect(lookEveryMs(1)).toBe(500);
    expect(lookEveryMs(50)).toBe(500);
    expect(lookEveryMs(51)).toBe(1000);
    expect(lookEveryMs(300)).toBe(3000);
  });
});
