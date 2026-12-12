import { ccc } from "@ckb-ccc/core";
import { decodeCell, encodeCell, type DayRoot } from "./day.js";

export interface Published {
  txHash: string;
  index: number;
  /** Capacity locked by the cell, in shannons. */
  capacity: bigint;
}

/**
 * Writes a day's root into a plain data cell owned by the record key.
 * When `previous` is given, that cell is spent into the new one, so only one cell is ever held
 * and the older roots stay readable in the transactions that made them.
 */
export async function publishRoot(client: ccc.Client, signer: ccc.Signer, root: DayRoot, previous?: Published): Promise<Published> {
  const lock = (await signer.getRecommendedAddressObj()).script;
  const tx = ccc.Transaction.from({ outputs: [{ lock }], outputsData: [ccc.hexFrom(encodeCell(root))] });
  if (previous) tx.inputs.push(ccc.CellInput.from({ previousOutput: { txHash: previous.txHash, index: previous.index } }));
  await tx.completeInputsByCapacity(signer);
  await tx.completeFeeBy(signer, 1000);
  const txHash = await signer.sendTransaction(tx);
  return { txHash, index: 0, capacity: tx.outputs[0]!.capacity };
}

/** Waits until the chain has the transaction, then returns the root it holds. */
export async function readRoot(client: ccc.Client, txHash: string, index = 0): Promise<DayRoot> {
  const found = await client.getTransaction(txHash);
  if (!found || found.status !== "committed") throw new Error("the record transaction is not on the chain yet");
  const data = found.transaction.outputsData[index];
  if (!data) throw new Error("the record transaction has no such output");
  return decodeCell(ccc.bytesFrom(data));
}
