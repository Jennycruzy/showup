// Registers many wallets with the LSP (no channels) and reports how much memory the LSP node uses.
//   TENANTS=30 tsx src/tenants.ts
import { execFileSync } from "node:child_process";
import { MemoryStorage, fiberlsp } from "fiber-lsp-sdk";
import { chainProvider, registrationThrough, rpcCall } from "@showup/wallet";
import { network } from "./lib.js";

const count = Number(process.env.TENANTS ?? 30);
const net = await network();
const memory = () => Math.round(Number(execFileSync("systemctl", ["show", "showup-lsp", "-p", "MemoryCurrent", "--value"], { encoding: "utf8" }).trim()) / 1e6);
const before = memory();
const lsp = new fiberlsp({ storage: new MemoryStorage(), chain: chainProvider(net.ckbRpcUrl), onConfirm: () => true });
const started = Date.now();
for (let i = 0; i < count; i++) {
  await lsp.setup({ fiberLsp: net.fiberLsp, registration: registrationThrough({ rpcUrl: net.lspRpcUrl, operatorToken: net.operatorToken }) });
}
const status = await rpcCall<{ registered_tenants: string; active_tenants: string }>(net.lspRpcUrl, "lsp_get_status", [], net.operatorToken);
console.log(JSON.stringify({ registered: count, ms_total: Date.now() - started, lsp_status: status, lsp_memory_mb_before: before, lsp_memory_mb_after: memory() }));
process.exit(0);
