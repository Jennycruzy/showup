import { describe, expect, it } from "vitest";
import { FiberRpc, RpcFailure } from "./index.js";

function server(replies: Array<() => Response | Promise<Response>>) {
  const seen: { method: string; auth: string | null }[] = [];
  const fn = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { method: string };
    seen.push({ method: body.method, auth: new Headers(init.headers).get("authorization") });
    const next = replies.shift();
    if (!next) throw new Error("no reply left");
    return next();
  }) as unknown as typeof fetch;
  return { fn, seen };
}
const ok = (result: unknown) => () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
const fail = (code: number, message: string) => () =>
  new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code, message } }));
const lost = () => {
  throw new Error("connection reset");
};

describe("node calls", () => {
  it("sends the token", async () => {
    const s = server([ok({ public_node_id: "02ab", registered_tenants: "0x0", active_tenants: "0x0" })]);
    await new FiberRpc({ url: "http://node", token: "secret", fetch: s.fn }).lspStatus();
    expect(s.seen[0]).toEqual({ method: "lsp_get_status", auth: "Bearer secret" });
  });

  it("repeats a safe call after a lost connection", async () => {
    const s = server([lost, ok({ status: "Open" })]);
    const rpc = new FiberRpc({ url: "http://node", fetch: s.fn });
    expect((await rpc.getInvoice("0xaa")).status).toBe("Open");
    expect(s.seen).toHaveLength(2);
  });

  it("does not repeat a call the node answered with an error", async () => {
    const s = server([fail(-32602, "bad params"), ok({})]);
    const rpc = new FiberRpc({ url: "http://node", fetch: s.fn });
    await expect(rpc.getInvoice("0xaa")).rejects.toBeInstanceOf(RpcFailure);
    expect(s.seen).toHaveLength(1);
  });

  it("gives up after the retries and says the node did not answer", async () => {
    const s = server([lost, lost, lost]);
    const rpc = new FiberRpc({ url: "http://node", fetch: s.fn, retries: 2 });
    await expect(rpc.getInvoice("0xaa")).rejects.toThrow(/no answer/);
    expect(s.seen).toHaveLength(3);
  });

  it("counts a second cancel as done when the invoice is already cancelled", async () => {
    const s = server([fail(-32000, "invoice already cancelled"), ok({ status: "Cancelled" })]);
    await new FiberRpc({ url: "http://node", fetch: s.fn }).cancelInvoice("0xaa");
    expect(s.seen.map((x) => x.method)).toEqual(["cancel_invoice", "get_invoice"]);
  });

  it("reports a cancel that really failed", async () => {
    const s = server([fail(-32000, "cannot cancel a paid invoice"), ok({ status: "Paid" })]);
    await expect(new FiberRpc({ url: "http://node", fetch: s.fn }).cancelInvoice("0xaa")).rejects.toThrow(/paid/);
  });
});
