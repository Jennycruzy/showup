import { describe, expect, it } from "vitest";
import { JudgePool, type PoolWallet } from "./judge-pool.js";

function harness(size = 3, over: { failHandover?: boolean; failMake?: number } = {}) {
  const made: string[] = [];
  const forgotten: string[] = [];
  const logs: string[] = [];
  let tries = 0;
  const wallet = (name: string): PoolWallet => ({
    name,
    handover: async (password) => {
      if (over.failHandover) throw new Error("export failed");
      return { key: `0xkey-of-${name}`, tenantId: `t-${name}`, channelId: `0xc-${name}`, token: "tok", backup: `backup-${password}` };
    },
    forget: async () => void forgotten.push(name),
  });
  const pool = new JudgePool({
    size,
    make: async (name) => {
      if (++tries <= (over.failMake ?? 0)) throw new Error("faucet is busy");
      made.push(name);
      return wallet(name);
    },
    log: (t) => logs.push(t),
  });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  return { pool, made, forgotten, logs, settle };
}

describe("the judge wallet pool", () => {
  it("fills to its size, one wallet at a time", async () => {
    const h = harness(3);
    h.pool.refill();
    h.pool.refill(); // a second call while one is being made does nothing
    await h.settle();
    expect(h.made).toHaveLength(3);
    expect(h.pool.status()).toEqual({ ready: 3, target: 3, making: 0 });
  });

  it("hands a wallet over once, forgets it, and refills", async () => {
    const h = harness(2);
    h.pool.refill();
    await h.settle();
    const bundle = await h.pool.take();
    expect(bundle).toMatchObject({ key: expect.stringContaining("0xkey-of-"), token: "tok" });
    expect(bundle!.backup).toBe(`backup-${bundle!.password}`);
    expect(bundle!.password.length).toBeGreaterThanOrEqual(32);
    expect(h.forgotten).toHaveLength(1);
    await h.settle();
    expect(h.pool.status().ready).toBe(2);
    expect(h.made).toHaveLength(3);
  });

  it("never hands the same wallet to two judges", async () => {
    const h = harness(3);
    h.pool.refill();
    await h.settle();
    const bundles = await Promise.all([h.pool.take(), h.pool.take(), h.pool.take()]);
    expect(new Set(bundles.map((b) => b!.tenantId)).size).toBe(3);
  });

  it("says so plainly when none is ready, and starts making more", async () => {
    const h = harness(1);
    expect(await h.pool.take()).toBeNull();
    await h.settle();
    expect(h.pool.status().ready).toBe(1);
  });

  it("never logs a key", async () => {
    const h = harness(1);
    h.pool.refill();
    await h.settle();
    await h.pool.take();
    expect(h.logs.join("\n")).not.toMatch(/0xkey|backup-/);
  });

  it("forgets a wallet it could not hand over and gives it to no one", async () => {
    const h = harness(1, { failHandover: true });
    h.pool.refill();
    await h.settle();
    expect(await h.pool.take()).toBeNull();
    expect(h.forgotten).toHaveLength(1);
  });

  it("tries again after a wallet could not be made", async () => {
    const h = harness(1, { failMake: 2 });
    h.pool.refill();
    await h.settle();
    expect(h.pool.status().ready).toBe(0); // the first try failed and did not loop
    h.pool.refill();
    await h.settle();
    h.pool.refill();
    await h.settle();
    expect(h.pool.status().ready).toBe(1);
  });

  it("puts back the wallets it had before a restart", async () => {
    const pool = new JudgePool({ size: 2, make: async () => ({ name: "n", handover: async () => ({ key: "k", tenantId: "t", channelId: "c", token: undefined, backup: "b" }), forget: async () => undefined }), restore: async () => [{ name: "old", handover: async () => ({ key: "k", tenantId: "t", channelId: "c", token: undefined, backup: "b" }), forget: async () => undefined }] });
    await pool.start();
    expect(pool.status().ready).toBe(1);
  });
});
