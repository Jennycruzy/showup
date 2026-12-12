// Makes the access key pair for an LSP node and the operator token the engine uses.
//   node ops/biscuit.mjs init  <keys-dir>   writes biscuit-private.key, biscuit-public.key, operator.token
//   node ops/biscuit.mjs token <keys-dir>   writes a fresh operator token from the existing private key
// Nothing secret is printed.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BiscuitBuilder, PrivateKey, SignatureAlgorithm } from "@biscuit-auth/biscuit-wasm";

const [cmd, dir] = process.argv.slice(2);
if (!cmd || !dir) {
  console.error("usage: biscuit.mjs init|token <keys-dir>");
  process.exit(2);
}
mkdirSync(dir, { recursive: true, mode: 0o700 });
const priv = [join(dir, "biscuit-private.key"), join(dir, "private.key")].find(existsSync) ?? join(dir, "biscuit-private.key");
const pub = join(dir, "biscuit-public.key");
const tok = join(dir, "operator.token");

function write(path, text) {
  writeFileSync(path, text + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
}

function operatorToken(privateKey, extra = "") {
  const builder = new BiscuitBuilder();
  builder.addCode(`read("node"); read("lsp"); write("lsp"); read("channels");${extra}`);
  return builder.build(privateKey).toBase64();
}

const prefixed = (prefix, text) => (text.includes("/") ? text : `${prefix}/${text}`);

if (cmd === "init") {
  if (existsSync(priv)) {
    console.error("a key pair already exists; refusing to overwrite");
    process.exit(1);
  }
  const key = new PrivateKey(SignatureAlgorithm.Ed25519);
  write(priv, prefixed("ed25519-private", key.toString()));
  write(pub, prefixed("ed25519", key.getPublicKey().toString()));
  write(tok, operatorToken(key));
  console.log("key pair and operator token written to", dir);
} else if (cmd === "admin-token") {
  // A wider token for the owner's own repairs (channels). Written next to the others, never given to the server.
  const key = PrivateKey.fromString(readFileSync(priv, "utf8").trim());
  write(join(dir, "admin.token"), operatorToken(key, ' read("channels"); write("channels"); read("peers"); read("payments");'));
  console.log("admin token written to", dir);
} else if (cmd === "token") {
  const key = PrivateKey.fromString(readFileSync(priv, "utf8").trim());
  write(tok, operatorToken(key));
  console.log("operator token written to", dir);
} else {
  process.exit(2);
}
