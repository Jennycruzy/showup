import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CellDep, Hex, Script, Transaction } from "fiber-lsp-sdk";
import { CKB, fundingTerms, lockForKey, verifyFundingTransaction, type FundingConfig } from "./funding.js";

const guestKey = `0x${"11".repeat(32)}` as Hex;
const guestLock = lockForKey(guestKey);
const lspLock: Script = { code_hash: `0x${"22".repeat(32)}`, hash_type: "type", args: `0x${"33".repeat(20)}` };
const strangerLock: Script = { code_hash: guestLock.code_hash, hash_type: "type", args: `0x${"44".repeat(20)}` };
const channelLock: Script = { code_hash: `0x${"55".repeat(32)}`, hash_type: "type", args: "0x" };
const dep: CellDep = { out_point: { tx_hash: `0x${"66".repeat(32)}`, index: "0x0" }, dep_type: "dep_group" };

const config: FundingConfig = {
  ckbRpcUrl: "http://chain.invalid",
  lockCellDep: dep,
  lspLock,
  channelLock,
  remoteFundingAmount: 1000n * CKB,
  minFundingAmount: 100n * CKB,
};

const point = (n: number) => ({ tx_hash: `0x${n.toString(16).padStart(64, "0")}` as Hex, index: "0x0" as Hex });
const cells = new Map<string, { capacity: bigint; lock: Script }>();

function stubChain() {
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    const { params } = JSON.parse(init.body) as { params: [{ tx_hash: Hex }] };
    const cell = cells.get(params[0].tx_hash);
    const result = cell
      ? { status: "live", cell: { output: { capacity: `0x${cell.capacity.toString(16)}`, lock: cell.lock, type: null }, data: { content: "0x" } } }
      : { status: "unknown" };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
  });
}

function honest(): { tx: Transaction; amount: bigint } {
  const amount = 1000n * CKB;
  cells.set(point(1).tx_hash, { capacity: 1500n * CKB, lock: guestLock });
  cells.set(point(2).tx_hash, { capacity: 1500n * CKB, lock: lspLock });
  const hexCap = (v: bigint) => `0x${v.toString(16)}` as Hex;
  const tx: Transaction = {
    version: "0x0",
    cell_deps: [dep],
    header_deps: [],
    inputs: [
      { since: "0x0", previous_output: point(1) },
      { since: "0x0", previous_output: point(2) },
    ],
    outputs: [
      { capacity: hexCap(2000n * CKB), lock: { ...channelLock, args: `0x${"77".repeat(20)}` } },
      { capacity: hexCap(500n * CKB - 10_000n), lock: guestLock },
      { capacity: hexCap(500n * CKB), lock: lspLock },
    ],
    outputs_data: ["0x", "0x", "0x"],
    witnesses: [],
  };
  return { tx, amount };
}

beforeEach(() => {
  cells.clear();
  stubChain();
});
afterEach(() => vi.unstubAllGlobals());

describe("funding transaction check", () => {
  it("accepts the transaction that matches the terms", async () => {
    const { tx, amount } = honest();
    const inputs = await verifyFundingTransaction(config, guestLock, tx, fundingTerms(config, guestLock, amount));
    expect(inputs).toHaveLength(2);
  });

  it("refuses terms the wallet did not offer", async () => {
    const { tx, amount } = honest();
    const terms = { ...fundingTerms(config, guestLock, amount), maxFundingFee: 50n * CKB };
    await expect(verifyFundingTransaction(config, guestLock, tx, terms)).rejects.toThrow(/maxFundingFee/);
  });

  it("refuses a channel that holds a different total", async () => {
    const { tx, amount } = honest();
    tx.outputs[0]!.capacity = `0x${(1999n * CKB).toString(16)}`;
    await expect(verifyFundingTransaction(config, guestLock, tx, fundingTerms(config, guestLock, amount))).rejects.toThrow(/total funding amount/);
  });

  it("refuses an input that belongs to someone else", async () => {
    const { tx, amount } = honest();
    cells.set(point(2).tx_hash, { capacity: 1500n * CKB, lock: strangerLock });
    await expect(verifyFundingTransaction(config, guestLock, tx, fundingTerms(config, guestLock, amount))).rejects.toThrow(/neither us nor the LSP/);
  });

  it("refuses change that goes to a stranger", async () => {
    const { tx, amount } = honest();
    tx.outputs[1]!.lock = strangerLock;
    await expect(verifyFundingTransaction(config, guestLock, tx, fundingTerms(config, guestLock, amount))).rejects.toThrow(/change goes to neither/);
  });

  it("refuses a fee above the limit", async () => {
    const { tx, amount } = honest();
    tx.outputs[2]!.capacity = `0x${(498n * CKB).toString(16)}`;
    await expect(verifyFundingTransaction(config, guestLock, tx, fundingTerms(config, guestLock, amount))).rejects.toThrow(/fee/);
  });

  it("refuses unknown dependencies", async () => {
    const { tx, amount } = honest();
    tx.cell_deps = [{ ...dep, out_point: point(9) }];
    await expect(verifyFundingTransaction(config, guestLock, tx, fundingTerms(config, guestLock, amount))).rejects.toThrow(/dependencies/);
  });

  it("refuses the same input twice", async () => {
    const { tx, amount } = honest();
    tx.inputs.push(tx.inputs[0]!);
    await expect(verifyFundingTransaction(config, guestLock, tx, fundingTerms(config, guestLock, amount))).rejects.toThrow(/duplicate/);
  });

  it("refuses an amount below the LSP minimum", () => {
    expect(() => fundingTerms(config, guestLock, 99n * CKB)).toThrow(/below/);
  });
});
