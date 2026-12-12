// Server-side helpers: they read files and need the node's own config. Not for the browser.
import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import type { CellDep, FiberLspConfig, Hex, Script } from "fiber-lsp-sdk";
import { defaultLockDep, type FundingConfig } from "./funding.js";
import { rpcCall } from "./rpc.js";

interface ShippedConfig {
  fiber: { scripts: { name: string; script: Script; cell_deps: ShippedDep[] }[] };
}
type ShippedDep = { cell_dep: CellDep } | { type_id: Script };

export interface LspNetwork {
  fiberLsp: FiberLspConfig;
  funding: FundingConfig;
}

/** A dependency the node ships either as a cell or as a type id; the client library wants the live cell's out point. */
async function resolveDep(ckbRpcUrl: string, dep: ShippedDep): Promise<CellDep> {
  if ("cell_dep" in dep) return dep.cell_dep;
  const found = await rpcCall<{ objects: { out_point: { tx_hash: Hex; index: Hex } }[] }>(ckbRpcUrl, "get_cells", [
    { script: dep.type_id, script_type: "type" },
    "asc",
    "0x2",
  ]);
  if (found.objects.length !== 1) throw new Error("a shipped dependency does not resolve to exactly one live cell");
  return { out_point: found.objects[0]!.out_point, dep_type: "code" };
}

/** YAML reads an unquoted 0x value as a number; the node's file needs them kept as text. */
function readShipped(path: string): ShippedConfig {
  const text = readFileSync(path, "utf8").replace(/^(\s*(?:- )?[a-z_]+:\s*)(0x[0-9a-fA-F]*)(\s*(?:#.*)?)$/gm, '$1"$2"$3');
  return load(text) as ShippedConfig;
}

/**
 * What a wallet needs to talk to our LSP on the CKB test network: the node's identity, the channel contracts,
 * and the terms the LSP offers. Read from the running node and from the config file it shipped with.
 */
export async function loadTestnetNetwork(options: {
  ckbRpcUrl: string;
  /** Where the LSP answers this server. */
  lspRpcUrl: string;
  operatorToken: string;
  /** What browsers are told to use. */
  publicRpcUrl?: string;
  publicWsUrl?: string;
  shippedConfigPath: string;
}): Promise<LspNetwork> {
  const { ckbRpcUrl, lspRpcUrl, operatorToken } = options;
  const shipped = readShipped(options.shippedConfigPath);
  const info = await rpcCall<{
    default_funding_lock_script: Script;
    auto_accept_channel_ckb_funding_amount: Hex;
    open_channel_auto_accept_min_ckb_funding_amount: Hex;
  }>(lspRpcUrl, "node_info", [], operatorToken);
  const status = await rpcCall<{ public_node_id: string }>(lspRpcUrl, "lsp_get_status", [], operatorToken);
  const funding = shipped.fiber.scripts.find((s) => s.name === "FundingLock");
  const commitment = shipped.fiber.scripts.find((s) => s.name === "CommitmentLock");
  if (!funding || !commitment) throw new Error("the node's config has no channel contracts");
  const fundingDeps = await Promise.all(funding.cell_deps.map((d) => resolveDep(ckbRpcUrl, d)));
  const lockCellDep = await defaultLockDep(ckbRpcUrl, {
    code_hash: "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8",
    hash_type: "type",
    args: "0x",
  });
  return {
    fiberLsp: {
      rpcUrl: options.publicRpcUrl ?? lspRpcUrl,
      ...(options.publicWsUrl ? { wsUrl: options.publicWsUrl } : {}),
      nodePublicKey: status.public_node_id,
      network: {
        currency: "Fibt",
        fundingLock: funding.script,
        commitmentLock: commitment.script,
        commitmentCellDeps: commitment.cell_deps.length,
        epochDurationMs: 4 * 3600_000,
        minimumShutdownFee: 100_000_000n,
        fundingCellDeps: fundingDeps,
      },
    },
    funding: {
      ckbRpcUrl,
      lockCellDep,
      lspLock: info.default_funding_lock_script,
      channelLock: funding.script,
      remoteFundingAmount: BigInt(info.auto_accept_channel_ckb_funding_amount),
      minFundingAmount: BigInt(info.open_channel_auto_accept_min_ckb_funding_amount),
    },
  };
}

export * from "./person.js";
