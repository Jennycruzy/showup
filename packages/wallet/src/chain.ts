import type { ChainProvider, Hex, OutPoint, Transaction } from "fiber-lsp-sdk";
import { rpcCall } from "./rpc.js";

interface TxStatus {
  transaction: (Transaction & { hash: Hex }) | null;
  tx_status: { status: string };
}

/** Reads the chain straight from a CKB node. This is the trusted source the LSP library checks funding against. */
export function chainProvider(ckbRpcUrl: string): ChainProvider {
  const getTransaction: ChainProvider["getTransaction"] = async (hash) => {
    const result = await rpcCall<TxStatus | null>(ckbRpcUrl, "get_transaction", [hash]);
    if (result?.tx_status.status !== "committed" || !result.transaction) return null;
    const { version, cell_deps, header_deps, inputs, outputs, outputs_data, witnesses } = result.transaction;
    return { version, cell_deps, header_deps, inputs, outputs, outputs_data, witnesses };
  };
  return {
    getTransaction,
    async getMedianTime() {
      return (await rpcCall<{ median_time: Hex }>(ckbRpcUrl, "get_blockchain_info", [])).median_time;
    },
    async getCell(point: OutPoint, network) {
      const tx = await getTransaction(point.tx_hash, network);
      const index = Number(BigInt(point.index));
      const output = tx?.outputs[index];
      const data = tx?.outputs_data[index];
      return output && data !== undefined ? { output, data } : null;
    },
    async getLiveCell(point) {
      const result = await rpcCall<{
        status: string;
        cell?: { output: Transaction["outputs"][number]; data: { content: Hex } };
      }>(ckbRpcUrl, "get_live_cell", [point, true]);
      return result.status === "live" && result.cell
        ? { output: result.cell.output, data: result.cell.data.content }
        : null;
    },
  };
}
