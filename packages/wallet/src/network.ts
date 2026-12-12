import type { CellDep, FiberLspConfig, Hex, Script } from "fiber-lsp-sdk";
import type { FundingConfig } from "./funding.js";

/** What the server's network route sends: the same settings with every big number written as text. */
export interface NetworkJson {
  label: string;
  fiberLsp: {
    rpcUrl: string;
    wsUrl?: string;
    nodePublicKey: string;
    network: {
      currency: "Fibb" | "Fibt" | "Fibd";
      fundingLock: Script;
      commitmentLock: Script;
      commitmentCellDeps: number;
      epochDurationMs: number;
      minimumShutdownFee: string;
      fundingCellDeps: CellDep[];
    };
  };
  funding: {
    ckbRpcUrl: string;
    lockCellDep: CellDep;
    lspLock: Script;
    channelLock: Script;
    remoteFundingAmount: string;
    minFundingAmount: string;
  };
}

export interface LspNetworkSettings {
  label: string;
  fiberLsp: FiberLspConfig;
  funding: FundingConfig;
}

const bigint = (name: string, value: unknown): bigint => {
  if (typeof value !== "string" || !/^\d{1,30}$/.test(value)) throw new Error(`the network settings have a bad number: ${name}`);
  return BigInt(value);
};

/**
 * Reads the server's network settings. `chainRpcUrl` is where this wallet reads the chain:
 * the server's own chain route in a browser, because a browser may not call the public node directly.
 */
export function parseNetwork(json: NetworkJson, chainRpcUrl: string): LspNetworkSettings {
  const f = json.fiberLsp;
  const g = json.funding;
  if (!f?.nodePublicKey || !f.network || !g) throw new Error("the network settings are incomplete");
  return {
    label: json.label,
    fiberLsp: {
      rpcUrl: f.rpcUrl,
      ...(f.wsUrl ? { wsUrl: f.wsUrl } : {}),
      nodePublicKey: f.nodePublicKey,
      network: { ...f.network, minimumShutdownFee: bigint("minimumShutdownFee", f.network.minimumShutdownFee) },
    },
    funding: {
      ckbRpcUrl: chainRpcUrl,
      lockCellDep: g.lockCellDep,
      lspLock: g.lspLock,
      channelLock: g.channelLock,
      remoteFundingAmount: bigint("remoteFundingAmount", g.remoteFundingAmount),
      minFundingAmount: bigint("minFundingAmount", g.minFundingAmount),
    },
  };
}

export type { Hex };
