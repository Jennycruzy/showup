import { describe, expect, it } from "vitest";
import { FiberRpc } from "@showup/fiber";
import { OursHosts, type OursWallet } from "./ours-hosts.js";

function fakeWallet(log: string[]): OursWallet {
  return {
    makeInvoice: async (hash) => (log.push(`invoice:${hash}`), `inv-${hash}`),
    settle: async (hash) => void log.push(`settle:${hash}`),
    cancel: async (hash) => void log.push(`cancel:${hash}`),
    rpc: () => new FiberRpc({ url: "http://node" }),
    save: async () => void log.push("save"),
    pay: async (invoice) => void log.push(`pay:${invoice}`),
    delivered: async () => true,
    tenantId: "tenant-1",
  };
}

describe("wallets we run", () => {
  it("are opened once for a host and used for every call", async () => {
    const log: string[] = [];
    let opened = 0;
    const hosts = new OursHosts(async () => (opened++, fakeWallet(log)), (h) => h === "ours");
    expect(await hosts.makeInvoice("ours", "0x1", 10, 1000)).toBe("inv-0x1");
    expect(await hosts.settle("ours", "0x1", "0xs")).toBe(true);
    expect(await hosts.cancel("ours", "0x2")).toBe(true);
    expect(await hosts.pay("ours", "inv", "0x3", 5)).toBe(true);
    expect(await hosts.delivered("ours", "0x3")).toBe(true);
    expect(opened).toBe(1);
    expect(log).toEqual(["invoice:0x1", "settle:0x1", "cancel:0x2", "pay:inv"]);
  });

  it("write every open wallet to disk when asked, so a stop does not lose the last change", async () => {
    const log: string[] = [];
    const hosts = new OursHosts(async () => fakeWallet(log));
    await hosts.wallet("a");
    await hosts.wallet("b");
    await new Promise((r) => setTimeout(r, 5));
    await hosts.flush();
    expect(log.filter((l) => l === "save")).toHaveLength(2);
  });

  it("report which wallets are open, so the network service leaves them awake", async () => {
    const hosts = new OursHosts(async () => fakeWallet([]));
    expect(hosts.tenantIds().size).toBe(0);
    await hosts.wallet("ours");
    await new Promise((r) => setTimeout(r, 5));
    expect([...hosts.tenantIds()]).toEqual(["tenant-1"]);
  });

  it("are never made or touched for a host that is not ours", async () => {
    let opened = 0;
    const hosts = new OursHosts(async () => (opened++, fakeWallet([])), (h) => h === "ours");
    expect(await hosts.settle("real", "0x1", "0xs")).toBe(false);
    expect(await hosts.cancel("real", "0x1")).toBe(false);
    expect(await hosts.pay("real", "inv", "0x1", 5)).toBe(false);
    expect(await hosts.delivered("real", "0x1")).toBe(false);
    await expect(hosts.makeInvoice("real", "0x1", 10, 1000)).rejects.toThrow(/not one we run/);
    await expect(hosts.wallet("real")).rejects.toThrow();
    expect(opened).toBe(0);
    expect(hosts.rpcFor("real")).toBeUndefined();
  });

  it("forget a wallet that could not be opened, so the next call tries again", async () => {
    let tries = 0;
    const hosts = new OursHosts(async () => {
      if (++tries === 1) throw new Error("node down");
      return fakeWallet([]);
    });
    await expect(hosts.wallet("ours")).rejects.toThrow(/node down/);
    await new Promise((r) => setTimeout(r, 5));
    expect(await hosts.makeInvoice("ours", "0x3", 1, 1)).toBe("inv-0x3");
  });
});
