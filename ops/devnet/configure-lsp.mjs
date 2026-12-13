// Turns one local Fiber node into the LSP: adds the lsp service, the access key and the web socket address.
//   node ops/devnet/configure-lsp.mjs <node-dir> [rpc-ws-addr]
// The access key pair is the one the local network tool already made in <node-dir>/biscuit.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dump, load } from "js-yaml";

const [nodeDir, wsAddr = "127.0.0.1:21717"] = process.argv.slice(2);
if (!nodeDir) {
  console.error("usage: configure-lsp.mjs <node-dir> [rpc-ws-addr]");
  process.exit(2);
}
const keysDir = join(nodeDir, "biscuit");
const file = join(nodeDir, "config.yml");
const config = load(readFileSync(file, "utf8"));
const add = (list, ...items) => [...new Set([...(list ?? []), ...items])];

config.services = add(config.services, "lsp");
config.rpc.enabled_modules = add(config.rpc.enabled_modules, "lsp", "pubsub");
config.rpc.biscuit_public_key = readFileSync(join(keysDir, "public.key"), "utf8").trim();
config.rpc.biscuit_private_key_path = join(keysDir, "private.key");
config.rpc.ws_listening_addr = wsAddr;
config.fiber.auto_accept_channel_ckb_funding_amount = 100_000_000_000;
// The shipped limit is 64 resident wallets. The many-wallets check sets DEVNET_MAX_TENANTS=320 to match the test network node.
if (process.env.DEVNET_MAX_TENANTS) config.lsp = { ...(config.lsp ?? {}), max_active_tenants: Number(process.env.DEVNET_MAX_TENANTS) };

writeFileSync(file, dump(config));
console.log("configured", file);
