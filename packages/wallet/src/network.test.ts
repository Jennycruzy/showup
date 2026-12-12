import { describe, expect, it } from "vitest";
import { parseNetwork, type NetworkJson } from "./network.js";

const script = { code_hash: `0x${"11".repeat(32)}` as const, hash_type: "type" as const, args: "0x" as const };
const dep = { out_point: { tx_hash: `0x${"22".repeat(32)}` as const, index: "0x0" as const }, dep_type: "code" as const };

const json: NetworkJson = {
  label: "CKB testnet",
  fiberLsp: {
    rpcUrl: "https://example.test/lsp/rpc",
    wsUrl: "wss://example.test/lsp/ws",
    nodePublicKey: "02aa",
    network: { currency: "Fibt", fundingLock: script, commitmentLock: script, commitmentCellDeps: 2, epochDurationMs: 14_400_000, minimumShutdownFee: "100000000", fundingCellDeps: [dep] },
  },
  funding: { ckbRpcUrl: "x", lockCellDep: dep, lspLock: script, channelLock: script, remoteFundingAmount: "30000000000", minFundingAmount: "10000000000" },
};

describe("network settings", () => {
  it("turns the text numbers back into big numbers", () => {
    const net = parseNetwork(json, "https://example.test/api/chain-rpc");
    expect(net.fiberLsp.network.minimumShutdownFee).toBe(100_000_000n);
    expect(net.funding.remoteFundingAmount).toBe(30_000_000_000n);
    expect(net.funding.minFundingAmount).toBe(10_000_000_000n);
  });

  it("reads the chain where the caller says", () => {
    expect(parseNetwork(json, "https://example.test/chain").funding.ckbRpcUrl).toBe("https://example.test/chain");
  });

  it("refuses a number that is not a plain number", () => {
    const bad = { ...json, funding: { ...json.funding, remoteFundingAmount: "1e9" } };
    expect(() => parseNetwork(bad, "x")).toThrow(/bad number/);
  });

  it("refuses settings with no node key", () => {
    const bad = { ...json, fiberLsp: { ...json.fiberLsp, nodePublicKey: "" } };
    expect(() => parseNetwork(bad, "x")).toThrow(/incomplete/);
  });
});
