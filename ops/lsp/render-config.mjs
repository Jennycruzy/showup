// Builds the LSP node's config from the shipped test network config.
//   node ops/lsp/render-config.mjs <shipped-config.yml> <public-key-file> <private-key-path> > config.yml
// The shipped file is edited as text, not parsed and written back, so every 0x value stays exactly as shipped.
import { readFileSync } from "node:fs";

const [shipped, publicKeyFile, privateKeyPath] = process.argv.slice(2);
if (!shipped || !publicKeyFile || !privateKeyPath) {
  console.error("usage: render-config.mjs <shipped-config.yml> <public-key-file> <private-key-path>");
  process.exit(2);
}
let text = readFileSync(shipped, "utf8");
const publicKey = readFileSync(publicKeyFile, "utf8").trim();

function insertAfter(heading, lines) {
  const pattern = new RegExp(`^${heading}:\\n`, "m");
  if (!pattern.test(text)) throw new Error(`the shipped config has no ${heading} section`);
  text = text.replace(pattern, `${heading}:\n${lines.map((l) => `  ${l}\n`).join("")}`);
}

insertAfter("fiber", [
  'announced_node_name: "showup-lsp"',
  // Every deposit is held here, so every write waits for the disk.
  "store_sync_writes: true",
  // Each channel for our own tenants gets 300 CKB of inbound money from the LSP wallet.
  "auto_accept_channel_ckb_funding_amount: 30000000000",
]);
insertAfter("rpc", [
  'ws_listening_addr: "127.0.0.1:8229"',
  "enabled_modules: [info, channel, payment, invoice, peer, graph, watchtower, lsp, pubsub]",
  `biscuit_public_key: "${publicKey}"`,
  `biscuit_private_key_path: "${privateKeyPath}"`,
]);
// A wallet that holds an open deposit cannot be put to sleep, so every guest with a lock holds one of these slots until the lock ends.
// Measured on the test network: the node used about 340 MB with 64 awake wallets. 320 slots stay inside the 2.4 GB limit of the service.
if (!/^  max_active_tenants: 64$/m.test(text)) throw new Error("the shipped config has no max_active_tenants line");
text = text.replace(/^  max_active_tenants: 64$/m, "  max_active_tenants: 320");
if (!/^  # - lsp$/m.test(text)) throw new Error("the shipped config has no lsp service line to enable");
text = text.replace(/^  # - lsp$/m, "  - lsp");
process.stdout.write(text);
