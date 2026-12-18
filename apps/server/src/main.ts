import { readFileSync } from "node:fs";
import { debugRegisterTenant } from "fiber-lsp-sdk";
import { FiberRpc, sleepIdleWallets } from "@showup/fiber";
import { ccc } from "@ckb-ccc/core";
import { CKB, finishRefunds, parseNetwork, rpcCall, type NetworkJson } from "@showup/wallet";
import { Person, loadTestnetNetwork, type LspNetwork } from "@showup/wallet/node";
import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { publicKeyOf } from "@showup/engine";
import { buildApp, type Deps } from "./app.js";
import { onFirstWorking } from "./spread.js";
import { startupWallets } from "./startup-wallets.js";
import { openDb } from "./engine/db.js";
import { Engine } from "./engine/engine.js";
import { evidenceRow, writeEvidence } from "./engine/evidence.js";
import { startKeeper } from "./engine/keeper.js";
import { LspPorts } from "./engine/lsp-ports.js";
import { Store } from "./engine/store.js";
import { openToken, registerEngineRoutes } from "./engine-routes.js";
import { registerProofRoutes } from "./proofs.js";
import { registerRealRoutes } from "./real-routes.js";
import { registerLumaImport } from "./luma-import.js";
import { registerLightningRoutes } from "./lightning-routes.js";
import { registerV1Routes } from "./v1-routes.js";
import { Webhooks } from "./webhooks.js";
import { ProofRunner, type ProofPayer } from "./proof-run.js";
import { registerProofRunRoutes } from "./proof-routes.js";
import { Recorder } from "./record.js";
import { registerRecordRoutes } from "./record-routes.js";
import { publishRoot } from "@showup/record";
import { JudgePool } from "./judge-pool.js";
import { registerJudgeRoutes } from "./judge-routes.js";
import { OursHosts, walletFromPerson } from "./ours-hosts.js";
import { OursDoorKeys, registerJudgeEvents, registerOursAdmin } from "./ours-admin.js";
import { readConfig } from "./config.js";
import { ShowUpRecord, registerStampRoutes } from "./stamp-routes.js";
import { Faucet } from "./faucet.js";

const config = readConfig();
const publicUrl = new URL(config.PUBLIC_BASE_URL);
const wsProtocol = publicUrl.protocol === "https:" ? "wss:" : "ws:";

let cached: { at: number; value: LspNetwork } | undefined;
let refreshing: Promise<LspNetwork> | undefined;
const loadNetwork = () =>
  (refreshing ??= (config.NETWORK_FILE
    ? Promise.resolve(parseNetwork(JSON.parse(readFileSync(config.NETWORK_FILE, "utf8")) as NetworkJson, config.CKB_RPC_URL))
    : loadTestnetNetwork({
    ckbRpcUrl: config.CKB_RPC_URL,
    lspRpcUrl: config.LSP_RPC_URL,
    operatorToken: config.LSP_BISCUIT,
    publicRpcUrl: `${publicUrl.origin}/lsp/rpc`,
    publicWsUrl: `${wsProtocol}//${publicUrl.host}/lsp/ws`,
    shippedConfigPath: config.FNN_TESTNET_CONFIG,
  })
  )
    .then((value) => {
      cached = { at: Date.now(), value };
      return value;
    })
    .finally(() => (refreshing = undefined)));
/**
 * The network facts every wallet asks for first. Reading them takes about ten seconds (several calls to the public chain node), so an
 * answer is never waited for once there is one: a stale answer is given at once and a fresh one is fetched in the background.
 */
async function network(): Promise<LspNetwork> {
  if (!cached) return loadNetwork();
  if (Date.now() - cached.at > 60_000) void loadNetwork().catch(() => undefined);
  return cached.value;
}

const node = new FiberRpc({ url: config.LSP_RPC_URL, token: config.LSP_BISCUIT });
const net = await network();
const faucet = new Faucet(
  config.CKB_RPC_URL,
  readFileSync(config.FAUCET_KEY_FILE, "utf8").trim(),
  config.FAUCET_AMOUNT_CKB,
  { txHash: net.funding.lockCellDep.out_point.tx_hash, index: Number(BigInt(net.funding.lockCellDep.out_point.index)) },
);

// A host we run ourselves, for the wallet check page. It is made in the background on first start.
let probeHost: Deps["probeHost"];
const keepAwake = new Set<string>();
void (async () => {
  const env = {
    net: { label: config.NETWORK_LABEL, fiberLsp: net.fiberLsp, funding: net.funding },
    lspRpcUrl: config.LSP_RPC_URL,
    operatorToken: config.LSP_BISCUIT,
    dir: `${config.DATA_DIR}/people`,
    password: config.DATA_PASSWORD,
    async fund(lock: Parameters<Faucet["send"]>[0], amount: bigint) {
      const sent = await faucet.send(lock, Number(amount / CKB));
      for (let i = 0; i < 90; i++) {
        const r = await rpcCall<{ tx_status: { status: string } } | null>(config.CKB_RPC_URL, "get_transaction", [sent.txHash]);
        if (r?.tx_status.status === "committed") return;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      throw new Error("the test coins did not arrive");
    },
  };
  const made = async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        return Person.exists(env, "probe-host") ? await Person.restore(env, "probe-host") : await Person.create(env, "probe-host", 300n);
      } catch (error) {
        if (attempt >= 8) throw error;
        console.error(`probe host not ready (try ${attempt}):`, String(error).slice(0, 160));
        await new Promise((resolve) => setTimeout(resolve, 30_000));
      }
    }
  };
  const host = await made();
  keepAwake.add(host.tenantId);
  probeHost = {
    async invoice(amountCkb) {
      const secret = `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")}`;
      const hash = ccc.hashCkb(ccc.bytesFrom(secret)) as `0x${string}`;
      const made = await host.client.createInvoice({ channelId: host.channelId, amount: BigInt(amountCkb) * CKB, paymentHash: hash, expirySeconds: 1800, finalTlcExpiryDeltaMs: 3 * 86_400_000 });
      return { invoice: made.invoice, hash };
    },
    async status(hash) {
      return (await host.client.getPayment({ paymentHash: hash as `0x${string}`, direction: "incoming" }))?.status ?? "Unknown";
    },
    async release(hash) {
      await host.cancelInvoice(hash as `0x${string}`);
    },
  };
  console.log("probe host ready");
})().catch((e) => console.error("probe host failed:", String(e)));

// The engine: deposits, rules, keeper.
mkdirSync(config.DATA_DIR, { recursive: true });
const store = new Store(openDb(config.DB_PATH));
// Two wallets opening their channels at the same moment can collide at the network service, so wallets are made one at a time.
let makingWallet: Promise<unknown> = Promise.resolve();
const makeWallet = (env: Parameters<typeof Person.create>[0], name: string, funding: bigint): Promise<Person> => {
  const next = makingWallet.then(() => Person.create(env, name, funding));
  makingWallet = next.catch(() => undefined);
  return next;
};
/** A wallet kept in reserve looks rarely until it is handed over. */
const quiet = (person: Person): Person => (person.setPolling(false), person);
const personEnv = {
  net: { label: config.NETWORK_LABEL, fiberLsp: net.fiberLsp, funding: net.funding },
  lspRpcUrl: config.LSP_RPC_URL,
  operatorToken: config.LSP_BISCUIT,
  dir: `${config.DATA_DIR}/people`,
  password: config.DATA_PASSWORD,
  async fund(lock: Parameters<Faucet["send"]>[0], amount: bigint) {
    const sent = await faucet.send(lock, Number(amount / CKB));
    for (let i = 0; i < 90; i++) {
      const r = await rpcCall<{ tx_status: { status: string } } | null>(config.CKB_RPC_URL, "get_transaction", [sent.txHash]);
      if (r?.tx_status.status === "committed") return;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    throw new Error("the test coins did not arrive");
  },
};
const walletName = (hostId: string, idx: number) => (idx === 0 ? `ours-${hostId}` : `ours-${hostId}-r${idx}`);
const oursHosts = new OursHosts(
  async (hostId, idx) => {
    const name = walletName(hostId, idx);
    const person = Person.exists(personEnv, name) ? await Person.restore(personEnv, name) : await makeWallet(personEnv, name, 300n);
    return walletFromPerson(person, config.LSP_RPC_URL);
  },
  (hostId) => store.host(hostId)?.ours === 1,
  (hash) => store.receivingWalletOf(hash),
);
// The wallets we run that hold an open deposit or a share still to pay come back at start, so the keeper can finish decisions it
// recorded before a restart. Every other wallet opens when it is next needed: one process holding every wallet ever made spent its
// time writing wallet copies, and the network service keeps only about a hundred live connections.
for (const { host, idx } of startupWallets(store)) {
  if (!Person.exists(personEnv, walletName(host, idx))) continue;
  void oursHosts.wallet(host, idx).catch((e) => console.error(`host wallet for ${host} (${idx}) did not come back:`, String(e)));
}
const ports = new LspPorts({
  operator: node,
  hostRpc: (hostId, hash) => {
    const ours = oursHosts.rpcFor(hostId, store.receivingWalletOf(hash));
    if (ours) return ours;
    const sealed = store.host(hostId)?.wallet_ref;
    return sealed ? new FiberRpc({ url: config.LSP_RPC_URL, token: openToken(sealed, config.ENGINE_SECRET_KEY) }) : undefined;
  },
  hostOf: (hash) => {
    const r = store.rsvpByHash(hash);
    return r ? store.event(r.event)?.host : undefined;
  },
  ours: oursHosts,
});
const engine = new Engine(store, ports, {
  sealKey: config.ENGINE_SECRET_KEY,
  signKey: config.ENGINE_SIGN_KEY,
  testAttack: config.ATTACK_TEST === "1",
  log: (line) => console.log(line),
  onFinal: (rsvp, log, pendingSince) => writeEvidence(`${config.DATA_DIR}/evidence/runs.jsonl`, evidenceRow(rsvp, log, pendingSince)),
});
if (config.ATTACK_TEST === "1") console.warn("ATTACK_TEST is on: released deposits of ours are settled to the host anyway. This is for the cheat-check test only.");
const alertLog = `${config.DATA_DIR}/ALERTS.log`;
const keeper = startKeeper(engine, {
  intervalMs: 10_000,
  log: (text) => console.log(text),
  onAlert: (alert) => {
    const line = `${new Date(alert.at).toISOString()} [${alert.kind}] ${alert.body}`;
    console.log(`ALERT ${line}`);
    appendFileSync(alertLog, `${line}\n`);
  },
});
const janitor = setInterval(() => void sleepIdleWallets({ rpc: node, threshold: config.JANITOR_THRESHOLD, keep: () => new Set([...keepAwake, ...oursHosts.tenantIds()]), log: (t) => console.log(t) }).catch((e) => console.error("janitor:", String(e))), 30_000);
let closing: Promise<void> | undefined;
const shutDown = () => {
  closing ??= (async () => {
    keeper.stop();
    clearInterval(janitor);
    clearInterval(judgeRefill);
    clearInterval(recordTimer);
    // A decision is written before it is carried out, so stopping here loses nothing: the keeper finishes it after the start.
    await app.close().catch(() => undefined);
    // The wallets we run are written to disk before the process ends: a wallet that stops behind the network service cannot sign again.
    await Promise.race([Promise.all([oursHosts.flush(), ...proofPersons.map((p) => p.save().catch(() => undefined))]), new Promise((resolve) => setTimeout(resolve, 45_000))]);
    process.exit(0);
  })();
};
process.on("SIGTERM", shutDown);
process.on("SIGINT", shutDown);

const app = buildApp({
  webDir: config.WEB_DIR,
  faucetPerIpDay: config.FAUCET_WALLETS_PER_IP_DAY,
  registerPerIpHour: config.REGISTER_WALLETS_PER_IP_HOUR,
  publicBaseUrl: config.PUBLIC_BASE_URL,
  networkLabel: config.NETWORK_LABEL,
  network,
  registerTenant: (params) => debugRegisterTenant({ rpcUrl: config.LSP_RPC_URL, token: config.LSP_BISCUIT, params }),
  chain: (method, params) => rpcCall(config.CKB_RPC_URL, method, params),
  sendTestCoins: (lock) => faucet.send(lock),
  lspStatus: () => node.lspStatus(),
  keeperLastRun: () => keeper.lastRun(),
  get probeHost() {
    return probeHost;
  },
});

registerProofRoutes(app, engine, publicKeyOf(config.ENGINE_SIGN_KEY));
registerRealRoutes(app, store, { events: config.ESTABLISHED_EVENTS, guests: config.ESTABLISHED_GUESTS, days: config.ESTABLISHED_DAYS, hosts: config.RECORD_HOSTS });
registerLumaImport(app);
registerLightningRoutes(app, new URL("../../../evidence/lightning-lane.json", import.meta.url).pathname);
// Other systems: a key to book with, and signed messages at every change.
new Webhooks(store, { signKey: config.ENGINE_SIGN_KEY }).attach();
registerV1Routes(app, engine, { publicBaseUrl: config.PUBLIC_BASE_URL });

// The host's public record: once a day the day's rows are hashed into a CKB cell.
const recordClient = new ccc.ClientPublicTestnet({ url: config.CKB_RPC_URL, fallbacks: [] });
const recordSigner = config.RECORD_KEY_FILE ? new ccc.SignerCkbPrivateKey(recordClient, readFileSync(config.RECORD_KEY_FILE, "utf8").trim()) : undefined;
const recorder = new Recorder(store, async (root, previous) => {
  if (!recordSigner) throw new Error("this server has no record key");
  // The record key pays for its cells with test coins from the faucet, the first time and whenever it runs low.
  const lock = (await recordSigner.getRecommendedAddressObj()).script;
  if ((await recordSigner.getBalance()) < 400n * CKB) await faucet.send({ code_hash: lock.codeHash, hash_type: lock.hashType, args: lock.args } as never, 800);
  const cell = await publishRoot(recordClient, recordSigner, root, previous);
  // The next day's cell spends this one, so wait until the chain has it.
  for (let i = 0; i < 60; i++) {
    const found = await recordClient.getTransaction(cell.txHash).catch(() => undefined);
    if (found?.status === "committed") break;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return cell;
});
registerRecordRoutes(app, store, recorder, { adminKey: config.ADMIN_KEY });
const recordTimer = setInterval(() => void recorder.catchUp().then((done) => done.length && console.log(`record: wrote ${done.length} day(s)`)).catch((e) => console.error("record:", String(e).slice(0, 160))), 5 * 60_000);

const oursKeys = new OursDoorKeys(`${config.DATA_DIR}/ours-door-keys.json`);
// The stress proof: a host of ours with several receiving wallets, and a few guest wallets of ours that pay the deposits.
const PROOF_HOST = `proof-host${config.PROOF_SET}`;
if (!store.host(PROOF_HOST)) engine.createHost({ id: PROOF_HOST, name: "Proof host", doorPub: oursKeys.make(PROOF_HOST), ours: true });
const proofPayers: ProofPayer[] = [];
const proofPersons: Person[] = [];
const proofRunsFile = `${config.DATA_DIR}/evidence/proof-runs.json`;
// Made in the background: the guest wallets that pay (the ones already made come back at once), and the host's receiving wallets
// (a run of 50 needs seven, a scripted run of 300 needs thirty-eight). The two lines of work go side by side.
const proofPayErrors = new Set<string>();
void (async () => {
  for (let k = 0; k < config.PROOF_WALLETS; k++) {
    try {
      const name = `proof${config.PROOF_GUEST_SET ?? config.PROOF_SET}-guest-${k}`;
      const person = Person.exists(personEnv, name) ? await Person.restore(personEnv, name) : await makeWallet(personEnv, name, 300n);
      person.setPolling(false);
      proofPersons.push(person);
      proofPayers.push({
        ok: () => !person.paused(),
        pay: async (invoice) => {
          try {
            await person.client.payInvoice({ channelId: person.channelId, invoice, maxFee: CKB, concurrent: true });
          } catch (e) {
            const why = String(e).slice(0, 140);
            if (!proofPayErrors.has(why)) console.error(`a proof payment was refused (${name}):`, why);
            proofPayErrors.add(why);
            throw e;
          }
        },
        takeBack: async (hashes) => void (await finishRefunds(person.client, hashes as `0x${string}`[], { intervalMs: 200, timeoutMs: 180_000 })),
      });
      keepAwake.add(person.tenantId);
    } catch (e) {
      console.error("a proof guest wallet could not be made:", String(e).slice(0, 120));
    }
  }
  console.log(`proof guest wallets ready: ${proofPayers.length}`);
})();
setInterval(() => oursHosts.sweepIdle(), 15_000).unref();
// The guest wallets wait quietly and look often only while a run is going.
let proofPollingFast = false;
let proofTicks = 0;
setInterval(() => {
  const running = proofRunner.busy();
  if (running !== proofPollingFast) {
    proofPollingFast = running;
    for (const p of proofPersons) p.setPolling(running);
  } else if (++proofTicks % 15 === 0) for (const p of proofPersons) p.applyPolling();
}, 1000).unref();
const proofHostWallets = config.PROOF_HOST_WALLETS ?? Math.ceil(config.PROOF_MAX_ADMIN / config.RECEIVING_WALLET_SIZE);
const badProofWallets = new Set<number>();
void (async () => {
  for (let idx = 0; idx < proofHostWallets; idx++) await oursHosts.wallet(PROOF_HOST, idx).catch((e) => console.error("proof host wallet:", String(e).slice(0, 120)));
  console.log("proof host wallets ready");
})();
const proofRunner = new ProofRunner({
  engine,
  hostId: PROOF_HOST,
  doorSecret: () => oursKeys.secret(PROOF_HOST)!,
  // A run's deposits are spread evenly over the proof host's wallets that are already open, so a run never waits for a new wallet.
  // A wallet that fails is set aside for the rest of the run and the deposit goes to the next one.
  makeInvoice: (hostId, hash, amountCkb, finalDeltaMs, slot) =>
    onFirstWorking(proofHostWallets, slot, badProofWallets, async (idx) => {
      store.setReceivingWallet(hash, idx);
      return oursHosts.makeInvoice(hostId, hash, amountCkb, finalDeltaMs, idx);
    }),
  payers: proofPayers,
  adminMax: config.PROOF_MAX_ADMIN,
  log: (line) => console.log(line),
  save: (runs) => {
    try {
      writeFileSync(proofRunsFile, JSON.stringify(runs));
    } catch {
      /* the runs stay in memory */
    }
  },
});
registerProofRunRoutes(app, proofRunner, { walletsReady: () => proofPayers.length, walletsWanted: config.PROOF_WALLETS, adminKey: config.ADMIN_KEY });

// Judge wallets: kept ready so a judge can lock a deposit in seconds.
const judgePool = new JudgePool({
  size: config.JUDGE_POOL_SIZE,
  make: async (name) => quiet(await makeWallet(personEnv, name, 300n)),
  restore: async () => {
    const dir = personEnv.dir;
    const names = existsSync(dir) ? readdirSync(dir).filter((f) => /^judge-.*\.json$/.test(f)).map((f) => f.replace(/\.json$/, "")) : [];
    // Only as many as the pool keeps: each open wallet holds one of the network service's 100 live sockets.
    return Promise.all(names.slice(0, config.JUDGE_POOL_SIZE).map(async (n) => quiet(await Person.restore(personEnv, n))));
  },
  log: (t) => console.log(t),
});
registerJudgeRoutes(app, judgePool, Date.now, 30);
void judgePool.start().then(() => judgePool.refill());
const judgeRefill = setInterval(() => judgePool.refill(), 30_000);
registerEngineRoutes(app, engine, publicKeyOf(config.ENGINE_SIGN_KEY), Date.now, {
  // A host's deposits are spread over receiving wallets, a new one each time the last is full (RECEIVING_WALLET_SIZE deposits each).
  makeOursInvoice: (hostId, hash, amountCkb, finalDeltaMs) => {
    const idx = store.assignReceivingWallet(hostId, hash, config.RECEIVING_WALLET_SIZE);
    // Making a wallet takes minutes: start the next one now, so the guest who fills this one never waits for it.
    void oursHosts.wallet(hostId, idx + 1).catch((e) => console.error(`spare receiving wallet for ${hostId} failed:`, String(e)));
    return oursHosts.makeInvoice(hostId, hash, amountCkb, finalDeltaMs, idx);
  },
  sealKey: config.ENGINE_SECRET_KEY,
});
const showUpRecord = new ShowUpRecord(store, config.ENGINE_SIGN_KEY, { events: config.ESTABLISHED_EVENTS, guests: config.ESTABLISHED_GUESTS, days: config.ESTABLISHED_DAYS, hosts: config.RECORD_HOSTS });
registerStampRoutes(app, showUpRecord, store, publicKeyOf(config.ENGINE_SIGN_KEY));
registerOursAdmin(app, engine, { adminKey: config.ADMIN_KEY, keys: oursKeys, warm: (hostId) => void oursHosts.wallet(hostId).catch((e) => console.error(`host wallet for ${hostId} failed:`, String(e))) });
registerJudgeEvents(app, engine, { keys: oursKeys, warm: (hostId) => void oursHosts.wallet(hostId).catch((e) => console.error(`host wallet for ${hostId} failed:`, String(e))) });

await app.listen({ port: config.PORT, host: config.HOST });
console.log(`showup server listening on ${config.HOST}:${config.PORT}`);
