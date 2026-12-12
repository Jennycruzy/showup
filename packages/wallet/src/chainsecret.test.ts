import { ccc } from "@ckb-ccc/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Hex } from "fiber-lsp-sdk";
import { findSecretOnChain, secretInWitnesses } from "./chainsecret.js";

const secret = `0x${"5a".repeat(32)}` as Hex;
const hash = ccc.hashCkb(ccc.bytesFrom(secret)) as Hex;
const wrap = (inner: string) => `0x${"00".repeat(7)}${inner.slice(2)}${"ff".repeat(11)}`;

afterEach(() => vi.unstubAllGlobals());

describe("secret on chain", () => {
  it("finds the secret anywhere inside a witness", () => {
    expect(secretInWitnesses(["0x00", wrap(secret)], hash)).toBe(secret);
  });

  it("does not find it when it is not there", () => {
    expect(secretInWitnesses([wrap(`0x${"11".repeat(32)}`)], hash)).toBeNull();
    expect(secretInWitnesses(["0x"], hash)).toBeNull();
  });

  it("reads blocks in order and says where it was found", async () => {
    const blocks: Record<string, unknown> = {
      "0x5": { header: { number: "0x5" }, transactions: [{ hash: "0xaa", witnesses: ["0x00"] }] },
      "0x6": { header: { number: "0x6" }, transactions: [{ hash: "0xbb", witnesses: [wrap(secret)] }] },
    };
    vi.stubGlobal("fetch", async (_u: string, init: { body: string }) => {
      const { params } = JSON.parse(init.body) as { params: [string] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: blocks[params[0]] ?? null }));
    });
    expect(await findSecretOnChain("http://chain.invalid", hash, 5, 9)).toEqual({ secret, txHash: "0xbb", block: 6 });
    expect(await findSecretOnChain("http://chain.invalid", `0x${"00".repeat(32)}`, 5, 6)).toBeNull();
  });
});
