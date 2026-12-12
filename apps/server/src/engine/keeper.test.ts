import { afterEach, describe, expect, it, vi } from "vitest";
import { HOUR, newSigningKey } from "@showup/engine";
import { openDb } from "./db.js";
import { Engine } from "./engine.js";
import { FakeNetwork } from "./fake.js";
import { startKeeper } from "./keeper.js";
import { Store } from "./store.js";

afterEach(() => vi.useRealTimers());

function engineWith(tick: () => Promise<unknown>) {
  const net = new FakeNetwork();
  const engine = new Engine(new Store(openDb(":memory:")), net, { sealKey: `0x${"07".repeat(32)}`, signKey: newSigningKey().secretKey, followUp: { stepMs: 1, maxMs: 0 } });
  engine.tick = tick as never;
  return engine;
}

describe("the keeper loop", () => {
  it("runs a pass at once and then on every interval", async () => {
    vi.useFakeTimers();
    const tick = vi.fn(async () => ({ claimed: 0, released: 0, expired: 0, alerts: 0 }));
    const keeper = startKeeper(engineWith(tick), { intervalMs: 1000, onAlert: () => undefined });
    await vi.advanceTimersByTimeAsync(3500);
    keeper.stop();
    expect(tick.mock.calls.length).toBeGreaterThanOrEqual(4);
  });

  it("never runs two passes at the same time", async () => {
    vi.useFakeTimers();
    let active = 0;
    let most = 0;
    const tick = async () => {
      active++;
      most = Math.max(most, active);
      await new Promise((r) => setTimeout(r, 3000));
      active--;
      return { claimed: 0, released: 0, expired: 0, alerts: 0 };
    };
    const keeper = startKeeper(engineWith(tick), { intervalMs: 500, onAlert: () => undefined });
    await vi.advanceTimersByTimeAsync(10_000);
    keeper.stop();
    expect(most).toBe(1);
  });

  it("keeps going after a pass fails and says so", async () => {
    vi.useFakeTimers();
    const logs: string[] = [];
    let n = 0;
    const tick = async () => {
      if (++n === 1) throw new Error("node down");
      return { claimed: 0, released: 0, expired: 0, alerts: 0 };
    };
    const keeper = startKeeper(engineWith(tick), { intervalMs: 1000, onAlert: () => undefined, log: (t) => logs.push(t) });
    await vi.advanceTimersByTimeAsync(2500);
    keeper.stop();
    expect(logs[0]).toMatch(/node down/);
    expect(n).toBeGreaterThanOrEqual(3);
    expect(keeper.lastRun()).not.toBeNull();
  });

  it("hands each new alert on once", async () => {
    vi.useFakeTimers();
    const engine = engineWith(async () => ({ claimed: 0, released: 0, expired: 0, alerts: 0 }));
    const seen: string[] = [];
    const keeper = startKeeper(engine, { intervalMs: 1000, onAlert: (a) => seen.push(a.body) });
    engine.store.insertHost({ id: "h", name: "n", door_pub: "ab", ours: 1, currency: "CKB", created: 1 });
    engine.store.alert("x", "first", 1, "k1");
    await vi.advanceTimersByTimeAsync(2500);
    engine.store.alert("x", "second", 2, "k2");
    await vi.advanceTimersByTimeAsync(2500);
    keeper.stop();
    expect(seen).toEqual(["first", "second"]);
    void HOUR;
  });
});
