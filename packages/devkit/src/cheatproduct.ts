// The cheat check on the local network, through our own server process and a browser wallet.
// Starts our server against the local network (its own settings, database and key), makes a host and an event, and runs the browser
// check: a released deposit is settled to the host anyway (the test-only switch), the guest's wallet notices, the guest publishes the proof.
//   tsx src/cheatproduct.ts          (the local network must be up: ops/devnet/up.sh)
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, request } from "node:http";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { devnet, sleep } from "./lib.js";

const root = resolve(import.meta.dirname, "../../..");
const net = await devnet();
const work = mkdtempSync(join(tmpdir(), "showup-cheat-"));
const hex = (n: number) => randomBytes(n).toString("hex");
const serverPort = Number(process.env.SERVER_PORT ?? 18080);
const proxyPort = Number(process.env.PROXY_PORT ?? 18227);
const base = `http://127.0.0.1:${serverPort}`;
const admin = hex(24);
const record = process.env.PROBE_RECORD_DIR ?? join(work, "records");
mkdirSync(record, { recursive: true });

// A browser may not call the node directly, so a plain door with the headers a browser needs stands in front of it.
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type, x-requested-with", "access-control-allow-methods": "POST, OPTIONS" };
const door = createServer((req, res) => {
  if (req.method === "OPTIONS") return void res.writeHead(204, cors).end();
  const began = Date.now();
  if (process.env.WATCH) res.on("close", () => console.log(`door: ${req.method} answered ${res.statusCode} after ${Date.now() - began} ms (finished: ${res.writableFinished})`));
  const up = request(net.lspRpcUrl, { method: req.method, headers: { "content-type": req.headers["content-type"] ?? "application/json", ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}) } }, (answer) => {
    res.writeHead(answer.statusCode ?? 502, { ...cors, "content-type": answer.headers["content-type"] ?? "application/json" });
    answer.pipe(res);
  });
  up.on("error", () => res.writeHead(502, cors).end());
  req.pipe(up);
});
await new Promise<void>((r) => door.listen(proxyPort, "127.0.0.1", r));

const settings = {
  label: "Local network",
  fiberLsp: {
    rpcUrl: `http://127.0.0.1:${proxyPort}`,
    nodePublicKey: net.fiberLsp.nodePublicKey,
    network: net.fiberLsp.network,
  },
  funding: net.funding,
};
const networkFile = join(work, "network.json");
writeFileSync(networkFile, JSON.stringify(settings, (_k, v) => (typeof v === "bigint" ? v.toString() : v)), { mode: 0o600 });
const faucetFile = join(work, "faucet.key");
writeFileSync(faucetFile, `${net.faucetKey}\n`, { mode: 0o600 });

let server: ChildProcess | undefined;
const stop = () => {
  if (server?.pid) {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
  door.close();
};
process.on("exit", stop);

server = spawn("pnpm", ["--silent", "exec", "tsx", "apps/server/src/main.ts"], {
  cwd: root,
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    PORT: String(serverPort),
    HOST: "127.0.0.1",
    PUBLIC_BASE_URL: base,
    CKB_RPC_URL: net.ckbRpcUrl,
    LSP_RPC_URL: net.lspRpcUrl,
    LSP_BISCUIT: net.operatorToken,
    FAUCET_KEY_FILE: faucetFile,
    NETWORK_FILE: networkFile,
    NETWORK_LABEL: "Local network",
    ENGINE_SECRET_KEY: hex(32),
    ENGINE_SIGN_KEY: hex(32),
    ADMIN_KEY: admin,
    DB_PATH: join(work, "showup.db"),
    DATA_DIR: work,
    DATA_PASSWORD: hex(16),
    WEB_DIR: join(root, "apps/web/dist"),
    ATTACK_TEST: "1",
    PROOF_WALLETS: "0",
    JUDGE_POOL_SIZE: "0",
    FAUCET_AMOUNT_CKB: "700",
  },
});
const log: string[] = [];
for (const stream of [server.stdout!, server.stderr!]) stream.on("data", (d: Buffer) => log.push(...d.toString().split("\n").filter(Boolean)));

try {
  let up = false;
  for (let i = 0; i < 300 && !up; i++) {
    up = await fetch(`${base}/api/health`).then((r) => r.ok, () => false);
    if (!up) await sleep(1000);
  }
  if (!up) throw new Error(`our server did not come up:\n${log.slice(-15).join("\n")}`);
  console.log("our server is up against the local network");
  const hostId = `ours-cheat-${Date.now().toString(36)}`;
  const made = await fetch(`${base}/api/admin/ours/hosts`, { method: "POST", headers: { "content-type": "application/json", "x-admin-key": admin }, body: JSON.stringify({ id: hostId, name: "Local cheat check" }) });
  if (!made.ok) throw new Error(`the host was not made: ${await made.text()}`);
  // Not spawnSync: the door in front of the node runs in this process and must keep answering while the browser works.
  const code = await new Promise<number | null>((done) =>
    spawn("pnpm", ["--silent", "exec", "tsx", "src/cheatapp.ts"], {
    cwd: join(root, "packages/devkit"),
    stdio: "inherit",
    env: { ...process.env, BASE_URL: base, ADMIN_KEY: admin, HOST_ID: hostId, PROBE_RECORD_DIR: record, RECORD_NAME: "cheat-devnet.json", SHOTS: process.env.SHOTS ?? join(work, "shots"), PEOPLE: process.env.PEOPLE ?? join(work, "people") },
    }).on("exit", done),
  );
  if (code !== 0) throw new Error(`the browser check failed (exit ${code})`);
  console.log("done; the record is in", record);
} catch (e) {
  console.error(String(e));
  console.error(log.slice(-25).join("\n"));
  process.exitCode = 1;
} finally {
  stop();
  await sleep(500);
  process.exit(process.exitCode ?? 0);
}
