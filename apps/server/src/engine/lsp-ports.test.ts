import { describe, expect, it } from "vitest";
import { FiberRpc } from "@showup/fiber";
import { LspPorts } from "./lsp-ports.js";

const hash = `0x${"ab".repeat(32)}`;

function rpc(handler: (method: string, params: unknown) => unknown): FiberRpc {
  const fetchImpl = (async (_u: string, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body)) as { method: string; params: unknown };
    try {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: handler(method, params) }));
    } catch (e) {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: (e as Error).message } }));
    }
  }) as unknown as typeof fetch;
  return new FiberRpc({ url: "http://node", fetch: fetchImpl });
}

function ports(over: { invoice?: unknown; delivery?: unknown; channels?: unknown; hostKnown?: boolean } = {}) {
  const calls: string[] = [];
  const host = rpc((m) => {
    calls.push(m);
    if (m === "get_invoice") return over.invoice ?? { status: "Open", invoice_address: "x", invoice: { data: { payment_hash: hash } } };
    if (m === "cancel_invoice") return null;
    throw new Error(`unexpected ${m}`);
  });
  const operator = rpc((m) => {
    calls.push(m);
    if (m === "lsp_get_payment_delivery") return over.delivery ?? null;
    if (m === "list_channels") return over.channels ?? { channels: [] };
    throw new Error(`unexpected ${m}`);
  });
  return { calls, ports: new LspPorts({ operator, hostRpc: () => (over.hostKnown === false ? undefined : host), hostOf: () => "h1" }) };
}

describe("invoice state from the LSP", () => {
  it("reads the invoice status and no transfer on its way", async () => {
    expect(await ports().ports.invoiceState(hash)).toEqual({ status: "Open", transferInFlight: false });
  });
  it("sees a transfer on its way while the LSP delivers it", async () => {
    for (const status of ["deferred", "in_flight", "dispatching", "settling_upstream"]) {
      expect((await ports({ delivery: { status } }).ports.invoiceState(hash)).transferInFlight).toBe(true);
    }
  });
  it("sees no transfer once the delivery is finished", async () => {
    for (const status of ["succeeded", "failed"]) {
      expect((await ports({ delivery: { status } }).ports.invoiceState(hash)).transferInFlight).toBe(false);
    }
  });
  it("reports Unknown for an invoice the wallet cannot find", async () => {
    const p = new LspPorts({ operator: rpc(() => null), hostRpc: () => rpc(() => { throw new Error("invoice not found"); }), hostOf: () => "h1" });
    expect((await p.invoiceState(hash)).status).toBe("Unknown");
  });
  it("refuses when it has no access to the host's wallet", async () => {
    await expect(ports({ hostKnown: false }).ports.invoiceState(hash)).rejects.toThrow(/no access/);
  });
});

describe("other node calls", () => {
  it("cancels with the host's access", async () => {
    const p = ports();
    await p.ports.cancelInvoice(hash);
    expect(p.calls).toEqual(["cancel_invoice"]);
  });
  it("reads every leg's expiry for the hash", async () => {
    const channels = { channels: [{ pending_tlcs: [{ payment_hash: hash, expiry: "0x64" }] }, { pending_tlcs: [{ payment_hash: "0xff", expiry: "0x1" }, { payment_hash: hash, expiry: "0xc8" }] }] };
    expect(await ports({ channels }).ports.legExpiries(hash)).toEqual([100, 200]);
  });
  it("asks the node for its channel list once when many deposits are looked at together", async () => {
    const channels = { channels: [{ pending_tlcs: [{ payment_hash: hash, expiry: "0x64" }] }] };
    const p = ports({ channels });
    const all = await Promise.all(Array.from({ length: 25 }, () => p.ports.legExpiries(hash)));
    expect(all.every((legs) => legs[0] === 100)).toBe(true);
    expect(p.calls.filter((c) => c === "list_channels")).toHaveLength(1);
  });
  it("says so when the nodes show no transfer", async () => {
    await expect(ports().ports.legExpiries(hash)).rejects.toThrow(/no transfer/);
  });
  it("leaves host-side work to the host's wallet when it is not one we run", async () => {
    const p = ports();
    expect(await p.ports.settleForHost("h1", hash, "0x1")).toBe(false);
    expect(await p.ports.cancelForHost("h1", hash)).toBe(false);
  });
});
