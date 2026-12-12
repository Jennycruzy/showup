// Shared setup for the runnable checks against the local test network and testnet.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ccc } from "@ckb-ccc/core";
import { load } from "js-yaml";
import { FiberLspClient, MemoryStorage, fiberlsp } from "fiber-lsp-sdk";
import type { FiberLspConfig, Hex, Script } from "fiber-lsp-sdk";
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
        fundingCellDeps: funding.cell_deps as never,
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

/** Sends CKB from the test faucet key on the local chain and waits for it to be committed. */
let fundingQueue: Promise<unknown> = Promise.resolve();
export function fundOnDevnet(net: Network, to: Script, amount: bigint): Promise<void> {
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
  // The chain's own dependency group, not the public testnet's.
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
  tenantId: string;
  /** Tenant access token the engine would keep. */
  token?: string;
  client: FiberLspClient;
  channelId: Hex;
}

export function randomKey(): Hex {
  return `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")}` as Hex;
}

/** A guest or host: fresh key, funded, registered with the LSP, channel open. */
export async function newPerson(net: Network, name: string, fundingCkb = 1000n): Promise<Person> {
  const key = randomKey();
  const lock = lockForKey(key);
  await fundOnDevnet(net, lock, (fundingCkb + 200n) * CKB);
  let token: string | undefined;
  const lsp = new fiberlsp({
    storage: new MemoryStorage(),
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
  }, 180_000, 1000);
  return { name, key, lock, lsp, tenantId: tenant.tenantId, token, client, channelId: channel.channelId! };
}
