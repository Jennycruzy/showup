import { describe, expect, it } from "vitest";
import { RpcTransport } from "../vendor/fiber-lsp-sdk/dist/rpc.js";

function transport(answers: ("rejected" | "ok")[]) {
  const seen: number[] = [];
  const fetcher = (async (_url: string, init: { body: string }) => {
    const { id } = JSON.parse(init.body) as { id: number };
    seen.push(id);
    const next = answers.shift() ?? "ok";
    const body = next === "rejected" ? { jsonrpc: "2.0", id, error: { code: -32999, message: "Unauthorized" } } : { jsonrpc: "2.0", id, result: { fine: true } };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
  return { rpc: new RpcTransport("http://node.invalid", fetcher, 5000), seen };
}

describe("a node that rejects a good token while it is busy", () => {
  it("is asked again and the call goes through", async () => {
    const { rpc, seen } = transport(["rejected", "rejected", "ok"]);
    expect(await rpc.call("get_invoice", {}, "token")).toEqual({ fine: true });
    expect(seen).toHaveLength(3);
  });

  it("keeps asking through four rejections in a row", async () => {
    const { rpc, seen } = transport(["rejected", "rejected", "rejected", "rejected", "ok"]);
    expect(await rpc.call("get_invoice", {}, "token")).toEqual({ fine: true });
    expect(seen).toHaveLength(5);
  });

  it("is believed after six rejections in a row", async () => {
    const { rpc, seen } = transport(["rejected", "rejected", "rejected", "rejected", "rejected", "rejected", "ok"]);
    await expect(rpc.call("get_invoice", {}, "token")).rejects.toMatchObject({ code: "AUTH" });
    expect(seen).toHaveLength(6);
  }, 15_000);

  it("does not ask twice when the first answer is fine", async () => {
    const { rpc, seen } = transport(["ok"]);
    await rpc.call("get_invoice", {}, "token");
    expect(seen).toHaveLength(1);
  });
});

describe("the client's own calls and socket connections", () => {
  it("ask again after a rejection and give up after six in a row", async () => {
    const { FiberLspClient } = await import("../vendor/fiber-lsp-sdk/dist/client.js");
    const { FiberLspError } = await import("../vendor/fiber-lsp-sdk/dist/errors.js");
    const client = Object.create(FiberLspClient.prototype) as { askAgainIfRejected<T>(run: () => Promise<T>): Promise<T>; controller: AbortController };
    client.controller = new AbortController();
    let calls = 0;
    expect(await client.askAgainIfRejected(async () => (++calls < 3 ? Promise.reject(new FiberLspError("AUTH", "no")) : "fine"))).toBe("fine");
    expect(calls).toBe(3);
    let again = 0;
    await expect(client.askAgainIfRejected(async () => (++again, Promise.reject(new FiberLspError("AUTH", "no"))))).rejects.toMatchObject({ code: "AUTH" });
    expect(again).toBe(6);
    let other = 0;
    await expect(client.askAgainIfRejected(async () => (++other, Promise.reject(new FiberLspError("NETWORK", "down"))))).rejects.toMatchObject({ code: "NETWORK" });
    expect(other).toBe(1);
  }, 15_000);
});
