// Shared setup for the runnable checks against the local test network and testnet.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import { load } from "js-yaml";
import { FiberLspClient, MemoryStorage, fiberlsp } from "fiber-lsp-sdk";
import type { CellDep, FiberLspConfig, Hex, Script } from "fiber-lsp-sdk";
import {
  CKB,
  chainProvider,
  defaultLockDep,
  lockForKey,
  privateKeyFundingWallet,
  registrationThrough,
  rpcCall,
  type FundingConfig,
} from "@showup/wallet";

export const DEVNET_ROOT = "/opt/showup/offckb-data/offckb-nodejs/devnet";
export const DEVNET_NODE3 = join(DEVNET_ROOT, "fiber/nodes/3");

export interface Network {
  name: "devnet" | "testnet";
  ckbRpcUrl: string;
  lspRpcUrl: string;
  lspWsUrl?: string;
  operatorToken: string;
  fiberLsp: FiberLspConfig;
  funding: FundingConfig;
  /** Wallet that pays for the test keys. */
  faucetKey: Hex;
}

interface NodeConfig {
  ckb: { rpc_url: string };
  rpc: { listening_addr: string; ws_listening_addr?: string };
  fiber: { scripts: { name: string; script: Script; cell_deps: unknown[] }[] };
}

/** Reads the local test network the start script made. */
export async function devnet(): Promise<Network> {
  const node = load(readFileSync(join(DEVNET_NODE3, "config.yml"), "utf8")) as NodeConfig;
  const ckbRpcUrl = node.ckb.rpc_url;
  const lspRpcUrl = `http://${node.rpc.listening_addr}`;
  const operatorToken = readFileSync("/opt/showup/devnet-operator/operator.token", "utf8").trim();
  const info = await rpcCall<{
    pubkey: string;
    default_funding_lock_script: Script;
    auto_accept_channel_ckb_funding_amount: Hex;
    open_channel_auto_accept_min_ckb_funding_amount: Hex;
  }>(lspRpcUrl, "node_info", [], operatorToken);
  const status = await rpcCall<{ public_node_id: string }>(lspRpcUrl, "lsp_get_status", [], operatorToken);
  const funding = node.fiber.scripts.find((s) => s.name === "FundingLock")!;
  const commitment = node.fiber.scripts.find((s) => s.name === "CommitmentLock")!;
  const accounts = JSON.parse(
    execFileSync("/opt/showup/tools/node_modules/.bin/offckb", ["--json", "accounts", "--show-private-keys"], {
      env: { ...process.env, XDG_DATA_HOME: "/opt/showup/offckb-data", XDG_CONFIG_HOME: "/opt/showup/offckb-config", XDG_CACHE_HOME: "/opt/showup/offckb-cache" },
      encoding: "utf8",
      maxBuffer: 4 << 20,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim().split("\n").find((l) => l.includes('"command":"accounts"')) ?? "{}",
  ) as { accounts: { index: number; privkey: Hex; lockScript: { codeHash: Hex; hashType: Script["hash_type"]; args: Hex } }[] };
  const first = accounts.accounts[0]!;
  const lockCellDep = await defaultLockDep(ckbRpcUrl, {
    code_hash: first.lockScript.codeHash,
    hash_type: first.lockScript.hashType,
    args: first.lockScript.args,
  });
  return {
    name: "devnet",
    ckbRpcUrl,
    lspRpcUrl,
    lspWsUrl: node.rpc.ws_listening_addr ? `ws://${node.rpc.ws_listening_addr}` : undefined,
    operatorToken,
    faucetKey: first.privkey,
    fiberLsp: {
      rpcUrl: lspRpcUrl,
      ...(node.rpc.ws_listening_addr ? { wsUrl: `ws://${node.rpc.ws_listening_addr}` } : {}),
      nodePublicKey: status.public_node_id,
      network: {
        currency: "Fibd",
        fundingLock: funding.script,
        commitmentLock: commitment.script,
        commitmentCellDeps: funding.cell_deps.length,
        epochDurationMs: 4 * 3600_000,
        minimumShutdownFee: 100_000_000n,
        fundingCellDeps: (funding.cell_deps as unknown as { cell_dep: CellDep }[]).map((entry) => entry.cell_dep),
      },
    },
    funding: {
      ckbRpcUrl,
      lockCellDep,
      lspLock: info.default_funding_lock_script,
      channelLock: funding.script,
      remoteFundingAmount: BigInt(info.auto_accept_channel_ckb_funding_amount),
      minFundingAmount: BigInt(info.open_channel_auto_accept_min_ckb_funding_amount),
    },
  };
}

interface ShippedConfig {
  fiber: { scripts: { name: string; script: Script; cell_deps: ShippedDep[] }[] };
}
type ShippedDep =
  | { cell_dep: { out_point: { tx_hash: Hex; index: Hex }; dep_type: "code" | "dep_group" } }
  | { type_id: Script };

/** A dependency the node ships either as a cell or as a type id; the library wants the live cell's out point. */
async function resolveDep(ckbRpcUrl: string, dep: ShippedDep): Promise<CellDep> {
  if ("cell_dep" in dep) return dep.cell_dep;
  const found = await rpcCall<{ objects: { out_point: { tx_hash: Hex; index: Hex } }[] }>(ckbRpcUrl, "get_cells", [
    { script: dep.type_id, script_type: "type" },
    "asc",
    "0x2",
  ]);
  if (found.objects.length !== 1) throw new Error("a shipped dependency does not resolve to exactly one live cell");
  return { out_point: found.objects[0]!.out_point, dep_type: "code" };
}

/** The CKB test network, through our own LSP. Paths and addresses come from the environment. */
export async function testnet(env = process.env): Promise<Network> {
  const ckbRpcUrl = env.CKB_RPC_URL ?? "https://testnet.ckbapp.dev/";
  const lspRpcUrl = env.LSP_RPC_URL ?? "http://127.0.0.1:8227";
  const lspWsUrl = env.LSP_WS_URL ?? "ws://127.0.0.1:8229";
  const operatorToken = readFileSync(need(env, "LSP_OPERATOR_TOKEN_FILE"), "utf8").trim();
  const faucetKey = readFileSync(need(env, "FAUCET_KEY_FILE"), "utf8").trim() as Hex;
  // YAML reads an unquoted 0x value as a number; the node's file needs them kept as text.
  const shippedText = readFileSync(env.FNN_TESTNET_CONFIG ?? "/opt/showup/bin/config/testnet/config.yml", "utf8").replace(
    /^(\s*(?:- )?[a-z_]+:\s*)(0x[0-9a-fA-F]*)(\s*(?:#.*)?)$/gm,
    '$1"$2"$3',
  );
  const shipped = load(shippedText) as ShippedConfig;
  const info = await rpcCall<{
    default_funding_lock_script: Script;
    auto_accept_channel_ckb_funding_amount: Hex;
    open_channel_auto_accept_min_ckb_funding_amount: Hex;
  }>(lspRpcUrl, "node_info", [], operatorToken);
  const status = await rpcCall<{ public_node_id: string }>(lspRpcUrl, "lsp_get_status", [], operatorToken);
  const funding = shipped.fiber.scripts.find((s) => s.name === "FundingLock")!;
  const commitment = shipped.fiber.scripts.find((s) => s.name === "CommitmentLock")!;
  const fundingDeps = await Promise.all(funding.cell_deps.map((d) => resolveDep(ckbRpcUrl, d)));
  const lockCellDep = await defaultLockDep(ckbRpcUrl, lockForKey(faucetKey));
  return {
    name: "testnet",
    ckbRpcUrl,
    lspRpcUrl,
    lspWsUrl,
    operatorToken,
    faucetKey,
    fiberLsp: {
      rpcUrl: lspRpcUrl,
      wsUrl: lspWsUrl,
      nodePublicKey: status.public_node_id,
      network: {
        currency: "Fibt",
        fundingLock: funding.script,
        commitmentLock: commitment.script,
        commitmentCellDeps: commitment.cell_deps.length,
        epochDurationMs: 4 * 3600_000,
        minimumShutdownFee: 100_000_000n,
        fundingCellDeps: fundingDeps,
      },
    },
    funding: {
      ckbRpcUrl,
      lockCellDep,
      lspLock: info.default_funding_lock_script,
      channelLock: funding.script,
      remoteFundingAmount: BigInt(info.auto_accept_channel_ckb_funding_amount),
      minFundingAmount: BigInt(info.open_channel_auto_accept_min_ckb_funding_amount),
    },
  };
}

function need(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
}

/** The network the checks run on: NETWORK=testnet for the CKB test network, otherwise the local one. */
export const network = (): Promise<Network> => (process.env.NETWORK === "testnet" ? testnet() : devnet());

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until<T>(what: string, fn: () => Promise<T | undefined | false>, timeoutMs = 120_000, stepMs = 500): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(stepMs);
  }
}

/** Sends CKB from the faucet key and waits for the transaction to be committed. */
let fundingQueue: Promise<unknown> = Promise.resolve();
export function fundWallet(net: Network, to: Script, amount: bigint): Promise<void> {
  const next = fundingQueue.then(() => sendFunds(net, to, amount));
  fundingQueue = next.catch(() => undefined);
  return next;
}

async function sendFunds(net: Network, to: Script, amount: bigint): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await sendFundsOnce(net, to, amount);
    } catch (error) {
      if (attempt >= 6 || !/RBF|Resolve|Dead/i.test(String(error))) throw error;
      await sleep(2000);
    }
  }
}

async function sendFundsOnce(net: Network, to: Script, amount: bigint): Promise<void> {
  const client = new ccc.ClientPublicTestnet({ url: net.ckbRpcUrl, fallbacks: [] });
  const signer = new ccc.SignerCkbPrivateKey(client, net.faucetKey);
  const tx = ccc.Transaction.from({
    outputs: [{ lock: { codeHash: to.code_hash, hashType: to.hash_type, args: to.args } }],
    outputsData: [],
  });
  tx.outputs[0]!.capacity = amount;
  tx.outputsData = ["0x"];
  await tx.completeInputsByCapacity(signer);
  await tx.completeFeeBy(signer, 1000);
  // The chain's own dependency group (on the local chain it is not the public testnet's).
  tx.cellDeps = [
    ccc.CellDep.from({
      outPoint: { txHash: net.funding.lockCellDep.out_point.tx_hash, index: net.funding.lockCellDep.out_point.index },
      depType: "depGroup",
    }),
  ];
  const signed = await signer.signOnlyTransaction(tx);
  const hash = await client.sendTransactionNoCache(signed);
  await until("funding transaction", async () => {
    const r = await rpcCall<{ tx_status: { status: string } } | null>(net.ckbRpcUrl, "get_transaction", [hash]);
    return r?.tx_status.status === "committed";
  }, 60_000, 700);
}

export interface Person {
  name: string;
  key: Hex;
  lock: Script;
  lsp: fiberlsp;
  storage: MemoryStorage;
  tenantId: string;
  /** Tenant access token the engine would keep. */
  token?: string;
  client: FiberLspClient;
  channelId: Hex;
}

const PEOPLE_PASSWORD = "check-wallet";

function peopleDir(): string | undefined {
  const dir = process.env.PEOPLE_DIR;
  if (dir) mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function keepKey(name: string, key: Hex): void {
  const dir = peopleDir();
  if (!dir) return;
  const file = join(dir, `${name}-${Date.now()}.key`);
  writeFileSync(file, `${key}\n`, { mode: 0o600 });
}

/** Writes the wallet key and the library's own state to PEOPLE_DIR, so money in a channel can be recovered. */
export async function savePerson(p: Person): Promise<void> {
  const dir = peopleDir();
  if (!dir) return;
  const file = join(dir, `${p.name}.json`);
  const body = { name: p.name, key: p.key, tenantId: p.tenantId, token: p.token, channelId: p.channelId, backup: await p.storage.exportBackup(PEOPLE_PASSWORD) };
  writeFileSync(file, JSON.stringify(body), { mode: 0o600 });
}

/** Closes the channel, waits until the money is back on chain, then sends everything back to the faucet wallet. */
export async function closeAndSweep(net: Network, p: Person): Promise<void> {
  await p.client.closeChannel(p.channelId);
  await until(`${p.name} channel closed`, async () => (await p.client.listChannels()).find((c) => c.channelId === p.channelId)?.closed, net.name === "devnet" ? 120_000 : 1_200_000, 2000);
  await sweepTo(net, p.key, lockForKey(net.faucetKey));
  await p.lsp.cleanup(p.tenantId);
}

/** Sends every plain CKB cell of a key to another lock. */
export async function sweepTo(net: Network, key: Hex, to: Script): Promise<void> {
  const client = new ccc.ClientPublicTestnet({ url: net.ckbRpcUrl, fallbacks: [] });
  const signer = new ccc.SignerCkbPrivateKey(client, key);
  const tx = ccc.Transaction.from({
    outputs: [{ lock: { codeHash: to.code_hash, hashType: to.hash_type, args: to.args }, capacity: 100n * CKB }],
    outputsData: ["0x"],
  });
  await tx.completeInputsAll(signer);
  await tx.completeFeeChangeToOutput(signer, 0, 1000);
  tx.cellDeps = [ccc.CellDep.from({ outPoint: { txHash: net.funding.lockCellDep.out_point.tx_hash, index: net.funding.lockCellDep.out_point.index }, depType: "depGroup" })];
  const signed = await signer.signOnlyTransaction(tx);
  await client.sendTransactionNoCache(signed);
}

export function randomKey(): Hex {
  return `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")}` as Hex;
}

/** A guest or host: fresh key, funded, registered with the LSP, channel open. */
export async function newPerson(net: Network, name: string, fundingCkb = net.name === "devnet" ? 1000n : 300n): Promise<Person> {
  const key = randomKey();
  const lock = lockForKey(key);
  // The key is written down before any money is sent to it.
  keepKey(name, key);
  await fundWallet(net, lock, (fundingCkb + 200n) * CKB);
  let token: string | undefined;
  const storage = new MemoryStorage();
  const lsp = new fiberlsp({
    storage,
    chain: chainProvider(net.ckbRpcUrl),
    onConfirm: () => true,
    pollIntervalMs: 500,
    webSocketPollIntervalMs: 5000,
  });
  const registration = registrationThrough({
    rpcUrl: net.lspRpcUrl,
    operatorToken: net.operatorToken,
    onRegistered: (r) => {
      token = r.access_token;
    },
  });
  const tenant = await lsp.setup({ fiberLsp: net.fiberLsp, registration });
  const client = lsp.createClient(tenant.tenantId);
  const wallet = privateKeyFundingWallet(net.funding, key, fundingCkb * CKB);
  await client.openChannel({ wallet });
  const channel = await until(`${name} channel ready`, async () => {
    const channels = await client.listChannels();
    return channels.find((c) => c.ready && c.channelId);
  }, net.name === "devnet" ? 180_000 : 900_000, 1000);
  const person: Person = { name, key, lock, lsp, storage, tenantId: tenant.tenantId, token, client, channelId: channel.channelId! };
  await savePerson(person);
  return person;
}

/**
 * Makes the people a check needs, runs it, then always writes their state down, closes their
 * channels and sends what is left back to the faucet wallet.
 */
export async function withPeople<T extends string>(net: Network, names: readonly T[], run: (people: Record<T, Person>) => Promise<void>): Promise<void> {
  const made = await Promise.all(names.map((name) => newPerson(net, name)));
  const people = Object.fromEntries(made.map((p) => [p.name, p])) as Record<T, Person>;
  try {
    await run(people);
  } finally {
    for (const p of made) {
      await savePerson(p).catch((e) => console.error(`could not save ${p.name}:`, String(e)));
    }
    for (const p of made) {
      await closeAndSweep(net, p).catch((e) => console.error(`could not close ${p.name}:`, String(e)));
    }
  }
}

/** Cancels a held invoice the way the engine does, then lets the guest's wallet approve the refund. Returns the milliseconds it took. */
export async function releaseHeld(net: Network, guest: Person, host: Person, paymentHash: Hex): Promise<number> {
  const started = Date.now();
  await rpcCall(net.lspRpcUrl, "cancel_invoice", { payment_hash: paymentHash }, host.token);
  await until("host invoice cancelled", async () => (await host.client.getPayment({ paymentHash, direction: "incoming" }))?.status === "Cancelled", 60_000, 200);
  await until("refund finished", async () => {
    await guest.client.approveRefund({ paymentHash });
    return (await guest.client.getPayment({ paymentHash, direction: "outgoing" }))?.complete === true;
  }, 120_000, 1000);
  return Date.now() - started;
}
