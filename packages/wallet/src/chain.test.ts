import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hex } from "fiber-lsp-sdk";
import { chainProvider } from "./chain.js";

const hash = `0x${"aa".repeat(32)}` as Hex;
const network = {} as never;
let asked: string[];

beforeEach(() => {
  asked = [];
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    const { method } = JSON.parse(init.body) as { method: string };
    asked.push(method);
    const result =
      method === "get_transaction"
        ? { tx_status: { status: "committed" }, transaction: { version: "0x0", cell_deps: [], header_deps: [], inputs: [], outputs: [{ capacity: "0x1", lock: {}, type: null }], outputs_data: ["0x"], witnesses: [] } }
        : method === "get_blockchain_info"
          ? { median_time: "0x10" }
          : { status: "live", cell: { output: { capacity: "0x1", lock: {}, type: null }, data: { content: "0x" } } };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("chain reads", () => {
  it("asks the node every time without the cache", async () => {
    const chain = chainProvider("http://chain.invalid");
    await chain.getTransaction(hash, network);
    await chain.getTransaction(hash, network);
    expect(asked).toEqual(["get_transaction", "get_transaction"]);
  });

  it("keeps a committed transaction for good", async () => {
    const chain = chainProvider("http://chain.invalid", { cache: true });
    await chain.getTransaction(hash, network);
    await chain.getTransaction(hash, network);
    await chain.getCell({ tx_hash: hash, index: "0x0" }, network);
    expect(asked).toEqual(["get_transaction"]);
  });

  it("does not keep the answer that a transaction is missing", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null })));
    const chain = chainProvider("http://chain.invalid", { cache: true });
    expect(await chain.getTransaction(hash, network)).toBeNull();
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tx_status: { status: "committed" }, transaction: { version: "0x0", cell_deps: [], header_deps: [], inputs: [], outputs: [], outputs_data: [], witnesses: [] } } })));
    await new Promise((r) => setTimeout(r, 5));
    expect(await chain.getTransaction(hash, network)).not.toBeNull();
  });

  it("asks again for a live cell after its short memory ends", async () => {
    vi.useFakeTimers();
    const chain = chainProvider("http://chain.invalid", { cache: true });
    const point = { tx_hash: hash, index: "0x0" as Hex };
    await chain.getLiveCell(point, network);
    await chain.getLiveCell(point, network);
    expect(asked.filter((m) => m === "get_live_cell")).toHaveLength(1);
    vi.advanceTimersByTime(3_500);
    await chain.getLiveCell(point, network);
    expect(asked.filter((m) => m === "get_live_cell")).toHaveLength(2);
    vi.useRealTimers();
  });
});
