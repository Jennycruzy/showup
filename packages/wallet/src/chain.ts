import type { ChainProvider, Hex, OutPoint, Transaction } from "fiber-lsp-sdk";
import { rpcCall } from "./rpc.js";

interface TxStatus {
  transaction: (Transaction & { hash: Hex }) | null;
  tx_status: { status: string };
}

/** Remembers an answer for a while. Answers that can never change are remembered for good. */
function remember<A extends unknown[], T>(fn: (...args: A) => Promise<T>, keyOf: (...args: A) => string, ttlMs: number, keepIf: (value: T) => boolean = () => true) {
  const seen = new Map<string, { at: number; value: Promise<T> }>();
  return (...args: A): Promise<T> => {
    const key = keyOf(...args);
    const hit = seen.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    const value = fn(...args);
    seen.set(key, { at: Date.now(), value });
    value.then(
      (v) => {
        if (!keepIf(v)) seen.delete(key);
      },
      () => seen.delete(key),
    );
    return value;
  };
}

export interface ChainOptions {
  /** Remember answers: a committed transaction never changes, a live cell is asked again after a few seconds. */
  cache?: boolean;
}

/** Reads the chain straight from a CKB node. This is the trusted source the LSP library checks funding against. */
export function chainProvider(ckbRpcUrl: string, options: ChainOptions = {}): ChainProvider {
  const forever = Number.POSITIVE_INFINITY;
  const read = async (hash: Hex) => {
    const result = await rpcCall<TxStatus | null>(ckbRpcUrl, "get_transaction", [hash]);
    if (result?.tx_status.status !== "committed" || !result.transaction) return null;
    const { version, cell_deps, header_deps, inputs, outputs, outputs_data, witnesses } = result.transaction;
    return { version, cell_deps, header_deps, inputs, outputs, outputs_data, witnesses } as Transaction;
  };
  const getTransactionRaw = options.cache ? remember(read, (h: Hex) => h, forever, (v) => v !== null) : read;
  const getTransaction: ChainProvider["getTransaction"] = (hash) => getTransactionRaw(hash);

  const median = async () => (await rpcCall<{ median_time: Hex }>(ckbRpcUrl, "get_blockchain_info", [])).median_time;
  const live = async (point: OutPoint) => {
    const result = await rpcCall<{
      status: string;
      cell?: { output: Transaction["outputs"][number]; data: { content: Hex } };
    }>(ckbRpcUrl, "get_live_cell", [point, true]);
    return result.status === "live" && result.cell ? { output: result.cell.output, data: result.cell.data.content } : null;
  };
  const getMedianTime = options.cache ? remember(median, () => "median", 2_000) : median;
  const getLiveCell = options.cache ? remember(live, (p: OutPoint) => `${p.tx_hash}:${p.index}`, 3_000) : live;

  return {
    getTransaction,
    getMedianTime: () => getMedianTime(),
    async getCell(point: OutPoint, network) {
      const tx = await getTransaction(point.tx_hash, network);
      const index = Number(BigInt(point.index));
      const output = tx?.outputs[index];
      const data = tx?.outputs_data[index];
      return output && data !== undefined ? { output, data } : null;
    },
    getLiveCell: (point) => getLiveCell(point),
  };
}
