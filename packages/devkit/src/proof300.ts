// One event of 100, then 200, then 300 bookings on the local network, through our own server process (its own settings,
// database and keys), with no restart between the runs. Every deposit is a real Fiber payment on the local network.
//   tsx src/proof300.ts            (the local network must be up: ops/devnet/up.sh)
// Writes evidence/proof-300-devnet.json.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { devnet, sleep } from "./lib.js";

const root = resolve(import.meta.dirname, "../../..");
const net = await devnet();
const work = mkdtempSync(join(tmpdir(), "showup-300-"));
const hex = (n: number) => randomBytes(n).toString("hex");
const port = Number(process.env.SERVER_PORT ?? 18090);
const base = `http://127.0.0.1:${port}`;
const admin = hex(24);
const sizes = (process.env.SIZES ?? "100,200,300").split(",").map(Number);
const guests = Number(process.env.GUESTS ?? 12);

const settings = { label: "Local network", fiberLsp: { rpcUrl: net.lspRpcUrl, nodePublicKey: net.fiberLsp.nodePublicKey, network: net.fiberLsp.network }, funding: net.funding };
const networkFile = join(work, "network.json");
writeFileSync(networkFile, JSON.stringify(settings, (_k, v) => (typeof v === "bigint" ? v.toString() : v)), { mode: 0o600 });
const faucetFile = join(work, "faucet.key");
writeFileSync(faucetFile, `${net.faucetKey}\n`, { mode: 0o600 });

let server: ChildProcess | undefined;
process.on("exit", () => {
  if (server?.pid) {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
});
server = spawn("pnpm", ["--silent", "exec", "tsx", "apps/server/src/main.ts"], {
  cwd: root,
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    PORT: String(port),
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
    PROOF_SET: "l",
    PROOF_WALLETS: String(guests),
    PROOF_HOST_WALLETS: process.env.HOST_WALLETS ?? "40",
    PROOF_MAX_ADMIN: "300",
    JUDGE_POOL_SIZE: "0",
    FAUCET_AMOUNT_CKB: "700",
  },
});
const log: string[] = [];
for (const stream of [server.stdout!, server.stderr!]) stream.on("data", (d: Buffer) => log.push(...d.toString().split("\n").filter(Boolean)));
const get = async (path: string) => (await fetch(base + path)).json() as Promise<Record<string, any>>;

const out: Record<string, unknown> = { network: "local CKB network (devnet), Fiber node as Hosted LSP", startedAt: new Date().toISOString(), guestWallets: guests, runs: [] as unknown[] };
const t0 = Date.now();
for (let i = 0; ; i++) {
  const ready = await get("/api/proof/status").catch(() => null);
  const hostsReady = log.some((l) => l.includes("proof host wallets ready"));
  if (ready && ready.ready >= guests && hostsReady) break;
  if (i % 20 === 0) console.log(`waiting for wallets: ${ready?.ready ?? 0} of ${guests} guests, hosts ${hostsReady ? "ready" : "not yet"} (${Math.round((Date.now() - t0) / 1000)} s)`);
  if (Date.now() - t0 > 180 * 60_000) throw new Error(`wallets were not ready: ${log.slice(-5).join(" | ")}`);
  await sleep(3000);
}
out.walletsReadyAfterSeconds = Math.round((Date.now() - t0) / 1000);
console.log(`wallets ready after ${out.walletsReadyAfterSeconds} s`);

for (const n of sizes) {
  const started = await fetch(`${base}/api/admin/proof/run`, { method: "POST", headers: { "content-type": "application/json", "x-admin-key": admin }, body: JSON.stringify({ n, deposit: 2 }) }).then((r) => r.json() as Promise<Record<string, any>>);
  if (!started.id) throw new Error(`run ${n} did not start: ${JSON.stringify(started)}`);
  console.log(`run ${n}: ${started.id}`);
  let run: Record<string, any> = {};
  for (;;) {
    run = await get(`/api/proof/runs/${started.id}`);
    if (run.stage === "done" || run.stage === "failed") break;
    await sleep(10_000);
  }
  const rows = run.rows as { state: string; plan: string; lockMs: number | null; decideMs: number | null; moneyBackMs: number | null }[];
  const summary = { n, id: run.id, stage: run.stage, allLockedMs: run.allLockedMs, ...run.summary, released: rows.filter((r) => r.state.startsWith("released")).length, claimed: rows.filter((r) => r.state.startsWith("claimed")).length, notLocked: rows.filter((r) => r.state === "not locked").length, rows };
  (out.runs as unknown[]).push(summary);
  console.log(`run ${n}: ${run.stage}, locked ${run.summary?.lockedCount}, released ${summary.released}, claimed ${summary.claimed}, not locked ${summary.notLocked}`);
  writeFileSync(join(root, "evidence", "proof-300-devnet.json"), `${JSON.stringify({ ...out, finishedAt: new Date().toISOString() }, null, 2)}\n`);
}
out.receivingWalletsOpened = log.filter((l) => /host wallet .*(made|opened|ready)/i.test(l)).length;
out.finishedAt = new Date().toISOString();
writeFileSync(join(root, "evidence", "proof-300-devnet.json"), `${JSON.stringify(out, null, 2)}\n`);
console.log("done");
process.exit(0);
