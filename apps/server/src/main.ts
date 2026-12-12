import { readFileSync } from "node:fs";
import { debugRegisterTenant } from "fiber-lsp-sdk";
import { FiberRpc } from "@showup/fiber";
import { rpcCall } from "@showup/wallet";
import { loadTestnetNetwork, type LspNetwork } from "@showup/wallet/node";
import { buildApp } from "./app.js";
import { readConfig } from "./config.js";
import { Faucet } from "./faucet.js";

const config = readConfig();
const publicUrl = new URL(config.PUBLIC_BASE_URL);
const wsProtocol = publicUrl.protocol === "https:" ? "wss:" : "ws:";

let cached: { at: number; value: LspNetwork } | undefined;
async function network(): Promise<LspNetwork> {
  if (cached && Date.now() - cached.at < 60_000) return cached.value;
  const value = await loadTestnetNetwork({
    ckbRpcUrl: config.CKB_RPC_URL,
    lspRpcUrl: config.LSP_RPC_URL,
    operatorToken: config.LSP_BISCUIT,
    publicRpcUrl: `${publicUrl.origin}/lsp/rpc`,
    publicWsUrl: `${wsProtocol}//${publicUrl.host}/lsp/ws`,
    shippedConfigPath: config.FNN_TESTNET_CONFIG,
  });
  cached = { at: Date.now(), value };
  return value;
}

const node = new FiberRpc({ url: config.LSP_RPC_URL, token: config.LSP_BISCUIT });
const net = await network();
const faucet = new Faucet(
  config.CKB_RPC_URL,
  readFileSync(config.FAUCET_KEY_FILE, "utf8").trim(),
  config.FAUCET_AMOUNT_CKB,
  { txHash: net.funding.lockCellDep.out_point.tx_hash, index: Number(BigInt(net.funding.lockCellDep.out_point.index)) },
);

const app = buildApp({
  webDir: config.WEB_DIR,
  publicBaseUrl: config.PUBLIC_BASE_URL,
  network,
  registerTenant: (params) => debugRegisterTenant({ rpcUrl: config.LSP_RPC_URL, token: config.LSP_BISCUIT, params }),
  chain: (method, params) => rpcCall(config.CKB_RPC_URL, method, params),
  sendTestCoins: (lock) => faucet.send(lock),
  lspStatus: () => node.lspStatus(),
});

await app.listen({ port: config.PORT, host: config.HOST });
console.log(`showup server listening on ${config.HOST}:${config.PORT}`);
