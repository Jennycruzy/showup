// Builds the LSP node's config: the shipped test network config, our overlay, and the access key paths.
//   node ops/lsp/render-config.mjs <shipped-config.yml> <public-key-file> <private-key-path> > config.yml
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dump, load } from "js-yaml";

const [shipped, publicKeyFile, privateKeyPath] = process.argv.slice(2);
if (!shipped || !publicKeyFile || !privateKeyPath) {
  console.error("usage: render-config.mjs <shipped-config.yml> <public-key-file> <private-key-path>");
  process.exit(2);
}
const overlay = load(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "overlay.yml"), "utf8"));
const config = load(readFileSync(shipped, "utf8"));
for (const [section, values] of Object.entries(overlay)) {
  config[section] = Array.isArray(values) ? values : { ...(config[section] ?? {}), ...values };
}
config.rpc.biscuit_public_key = readFileSync(publicKeyFile, "utf8").trim();
config.rpc.biscuit_private_key_path = privateKeyPath;
process.stdout.write(dump(config, { lineWidth: 120 }));
