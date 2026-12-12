import { ccc } from "@ckb-ccc/core";
import { JsonRpcTransformers } from "@ckb-ccc/core/advanced";
import type { CellDep, FundingTerms, FundingWallet, Hex, OutPoint, Script, Transaction } from "fiber-lsp-sdk";
import { rpcCall } from "./rpc.js";

export const CKB = 100_000_000n;

export const sameScript = (a: Script | null | undefined, b: Script | null | undefined): boolean =>
  a?.code_hash === b?.code_hash && a?.hash_type === b?.hash_type && a?.args === b?.args;

export interface FundingConfig {
  ckbRpcUrl: string;
  /** The standard single-key lock, as a dependency group. */
  lockCellDep: CellDep;
  /** The LSP's own wallet lock; its inputs may appear next to ours. */
  lspLock: Script;
  /** The channel contract the funding output must use. */
  channelLock: Script;
  /** What the LSP puts into the channel. */
  remoteFundingAmount: bigint;
  /** Smallest amount the LSP accepts from us. */
  minFundingAmount: bigint;
}

interface LiveCellResponse {
  status: string;
  cell?: { output: { capacity: Hex; lock: Script; type?: Script | null }; data: { content: Hex } };
}

const hex = (value: number | bigint): Hex => `0x${BigInt(value).toString(16)}`;

/** The standard single-key lock for a private key. */
export function lockForKey(privateKey: Hex): Script {
  const signer = new ccc.SignerCkbPrivateKey(new ccc.ClientPublicTestnet({ url: "http://127.0.0.1:1", fallbacks: [] }), privateKey);
  const args = ccc.hashCkb(signer.publicKey).slice(0, 42) as Hex;
  return {
    code_hash: "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8",
    hash_type: "type",
    args,
  };
}

/** The single-key lock dependency group, read from the first block of the chain. */
export async function defaultLockDep(ckbRpcUrl: string, lock: Script): Promise<CellDep> {
  const genesis = await rpcCall<{ transactions: (Transaction & { hash: Hex })[] }>(ckbRpcUrl, "get_block_by_number", ["0x0"]);
  const type = genesis.transactions[0]?.outputs[1]?.type;
  if (!type || JsonRpcTransformers.scriptTo(type).hash() !== lock.code_hash)
    throw new Error("the chain's first block does not hold the expected wallet contract");
  return { out_point: { tx_hash: genesis.transactions[1]!.hash, index: hex(0) }, dep_type: "dep_group" };
}

export function fundingTerms(config: FundingConfig, lock: Script, amount: bigint): FundingTerms {
  if (amount < config.minFundingAmount) throw new Error("funding amount is below what the LSP accepts");
  return {
    fundingAmount: amount,
    remoteFundingAmount: config.remoteFundingAmount,
    fundingLockScript: lock,
    shutdownScript: lock,
    fundingLockScriptCellDeps: [config.lockCellDep],
    commitmentDelayEpoch: 1099511627777n, // one epoch
    commitmentFeeRate: 1000n,
    fundingFeeRate: 1000n,
    closeFeeRate: 1000n,
    maxFundingFee: CKB,
    maxWalletDebit: amount + CKB,
  };
}

/** Checks the funding transaction the LSP proposes against the terms we agreed to. Returns its inputs. */
export async function verifyFundingTransaction(
  config: FundingConfig,
  lock: Script,
  tx: Transaction,
  terms: FundingTerms,
): Promise<OutPoint[]> {
  const expected = fundingTerms(config, lock, terms.fundingAmount);
  for (const key of Object.keys(expected) as (keyof FundingTerms)[]) {
    const want = expected[key];
    const got = terms[key];
    const same =
      key === "fundingLockScript" || key === "shutdownScript"
        ? sameScript(got as Script, want as Script)
        : Array.isArray(want)
          ? JSON.stringify(got) === JSON.stringify(want)
          : String(got) === String(want);
    if (!same) throw new Error(`funding terms do not match: ${key}`);
  }
  if (
    terms.udtTypeScript ||
    tx.version !== "0x0" ||
    tx.header_deps.length ||
    !tx.inputs.length ||
    !tx.outputs.length ||
    tx.outputs.length !== tx.outputs_data.length
  )
    throw new Error("the funding transaction is not a plain CKB transfer");
  if (tx.cell_deps.length !== 1 || JSON.stringify(tx.cell_deps[0]) !== JSON.stringify(config.lockCellDep))
    throw new Error("the funding transaction uses unknown dependencies");

  const seen = new Set<string>();
  let total = 0n;
  let local = 0n;
  let remote = 0n;
  for (const input of tx.inputs) {
    const key = `${input.previous_output.tx_hash}:${BigInt(input.previous_output.index)}`;
    if (seen.has(key) || BigInt(input.since) !== 0n) throw new Error("duplicate or restricted funding input");
    seen.add(key);
    const cell = await rpcCall<LiveCellResponse>(config.ckbRpcUrl, "get_live_cell", [input.previous_output, true]);
    if (cell.status !== "live" || !cell.cell || cell.cell.output.type || cell.cell.data.content !== "0x")
      throw new Error("a funding input is not an available plain CKB cell");
    const capacity = BigInt(cell.cell.output.capacity);
    total += capacity;
    if (sameScript(cell.cell.output.lock, lock)) local += capacity;
    else if (sameScript(cell.cell.output.lock, config.lspLock)) remote += capacity;
    else throw new Error("a funding input belongs to neither us nor the LSP");
  }
  const funding = tx.outputs[0]!;
  if (
    !sameScript(funding.lock, { ...config.channelLock, args: funding.lock.args }) ||
    !/^0x[0-9a-f]{40}$/.test(funding.lock.args) ||
    BigInt(funding.capacity) !== terms.fundingAmount + terms.remoteFundingAmount
  )
    throw new Error("the channel contract or the total funding amount does not match");
  let outputs = 0n;
  for (let i = 0; i < tx.outputs.length; i++) {
    const output = tx.outputs[i]!;
    if (output.type || tx.outputs_data[i] !== "0x") throw new Error("unsupported funding asset");
    const capacity = BigInt(output.capacity);
    outputs += capacity;
    if (i === 0) continue;
    if (sameScript(output.lock, lock)) local -= capacity;
    else if (sameScript(output.lock, config.lspLock)) remote -= capacity;
    else throw new Error("change goes to neither us nor the LSP");
  }
  if (
    total < outputs ||
    total - outputs > CKB ||
    local < terms.fundingAmount ||
    local > terms.maxWalletDebit ||
    remote < terms.remoteFundingAmount
  )
    throw new Error("what leaves the wallet, what the LSP adds, or the fee does not meet the agreed terms");
  return tx.inputs.map((input) => input.previous_output);
}

/** A funding wallet that signs with a private key held in this process. */
export function privateKeyFundingWallet(config: FundingConfig, privateKey: Hex, fundingAmount: bigint): FundingWallet {
  const lock = lockForKey(privateKey);
  const client = new ccc.ClientPublicTestnet({ url: config.ckbRpcUrl, fallbacks: [] });
  class OneLockSigner extends ccc.SignerCkbPrivateKey {
    async getRelatedScripts() {
      return [{ script: JsonRpcTransformers.scriptTo(lock), cellDeps: [] }];
    }
  }
  const signer = new OneLockSigner(client, privateKey);
  let approved: FundingTerms | undefined;
  return {
    async getFundingTerms() {
      return fundingTerms(config, lock, fundingAmount);
    },
    async verifyFunding(transaction, terms) {
      const inputs = await verifyFundingTransaction(config, lock, transaction, terms);
      approved = terms;
      return inputs;
    },
    async signFundingTransaction(transaction) {
      if (!approved) throw new Error("verify the funding transaction first");
      await verifyFundingTransaction(config, lock, transaction, approved);
      const tx = JsonRpcTransformers.transactionTo({
        ...transaction,
        outputs: transaction.outputs.map((o) => ({ ...o, type: o.type ?? undefined })),
      });
      await tx.prepareSighashAllWitness(JsonRpcTransformers.scriptTo(lock), 65, client);
      const signed = await signer.signOnlyTransaction(tx);
      return { ...transaction, witnesses: signed.witnesses as Hex[] };
    },
  };
}
