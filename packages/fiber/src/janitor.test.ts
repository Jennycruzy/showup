import { describe, expect, it } from "vitest";
import { FiberRpc } from "./index.js";
import { sleepIdleWallets } from "./janitor.js";

function node(awake: number, busy: Set<string>) {
  const evicted: string[] = [];
  const tenants = Array.from({ length: awake }, (_, i) => ({ tenant_id: `t${i}`, runtime_status: "active" as const })).concat([{ tenant_id: "cold", runtime_status: "cold" as never }]);
  const fetchImpl = (async (_u: string, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body)) as { method: string; params: [{ tenant_id?: string }] };
    const reply = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
    if (method === "lsp_get_status") return reply({ active_tenants: `0x${awake.toString(16)}` });
    if (method === "lsp_list_tenants") return reply({ tenants });
    if (method === "lsp_evict_tenant") {
      const id = params[0].tenant_id!;
      if (busy.has(id)) return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "tenant has live payments" } }));
      evicted.push(id);
      return reply(null);
    }
    throw new Error(method);
  }) as unknown as typeof fetch;
  return { rpc: new FiberRpc({ url: "http://n", fetch: fetchImpl }), evicted };
}

describe("putting idle wallets to sleep", () => {
  it("does nothing while there is room", async () => {
    const n = node(10, new Set());
    expect(await sleepIdleWallets({ rpc: n.rpc, threshold: 48 })).toEqual({ awake: 10, asked: 0, slept: 0 });
    expect(n.evicted).toEqual([]);
  });
  it("puts every idle awake wallet to sleep at the threshold, and never touches a wallet that is already asleep", async () => {
    const n = node(50, new Set());
    expect(await sleepIdleWallets({ rpc: n.rpc, threshold: 48 })).toEqual({ awake: 50, asked: 50, slept: 50 });
    expect(n.evicted).not.toContain("cold");
  });
  it("never touches a wallet it was told to keep awake", async () => {
    const n = node(50, new Set());
    const r = await sleepIdleWallets({ rpc: n.rpc, threshold: 48, keep: () => new Set(["t1", "t2"]) });
    expect(r).toEqual({ awake: 50, asked: 48, slept: 48 });
    expect(n.evicted).not.toContain("t1");
    expect(n.evicted).not.toContain("t2");
  });
  it("leaves a busy wallet awake and goes on with the rest", async () => {
    const n = node(50, new Set(["t3", "t7"]));
    const r = await sleepIdleWallets({ rpc: n.rpc, threshold: 48 });
    expect(r).toEqual({ awake: 50, asked: 50, slept: 48 });
    expect(n.evicted).not.toContain("t3");
  });
});
