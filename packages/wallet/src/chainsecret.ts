import { ccc } from "@ckb-ccc/core";
import type { Hex } from "fiber-lsp-sdk";
import { rpcCall } from "./rpc.js";

interface Block {
  header: { number: Hex };
  transactions: { hash: Hex; witnesses: Hex[] }[];
}

const bytesOf = (hex: string) => ccc.bytesFrom(hex);

/** True when `candidate` (32 bytes) is the secret for this payment hash. */
function isSecret(candidate: Uint8Array, paymentHash: string): boolean {
  return (ccc.hashCkb(candidate) as string) === paymentHash;
}

/** Looks through one transaction's witnesses for any 32 bytes that hash to the payment hash. */
export function secretInWitnesses(witnesses: readonly string[], paymentHash: string): Hex | null {
  for (const witness of witnesses) {
    const bytes = bytesOf(witness);
    for (let at = 0; at + 32 <= bytes.length; at++) {
      const candidate = bytes.subarray(at, at + 32);
      if (isSecret(candidate, paymentHash)) return ccc.hexFrom(candidate) as Hex;
    }
  }
  return null;
}

/**
 * Reads the chain for the secret of a payment that was settled while this wallet was away.
 * When a channel is closed by force and the payment claimed on chain, the claim shows the secret.
 * Looks at blocks `from` to `to` inclusive. Returns the secret and the transaction that showed it.
 */
export async function findSecretOnChain(ckbRpcUrl: string, paymentHash: Hex, from: number, to: number): Promise<{ secret: Hex; txHash: Hex; block: number } | null> {
  for (let n = from; n <= to; n++) {
    const block = await rpcCall<Block | null>(ckbRpcUrl, "get_block_by_number", [`0x${n.toString(16)}`]);
    if (!block) return null;
    for (const tx of block.transactions) {
      const secret = secretInWitnesses(tx.witnesses, paymentHash);
      if (secret) return { secret, txHash: tx.hash, block: n };
    }
  }
  return null;
}
