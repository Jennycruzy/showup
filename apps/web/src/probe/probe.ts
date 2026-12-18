// A step-by-step wallet check for a phone browser. It uses the real wallet code against the real test network.
import { BrowserStorage, fiberlsp } from "fiber-lsp-sdk";
import type { Hex } from "fiber-lsp-sdk";
import { CKB, chainProvider, lockForKey, parseNetwork, privateKeyFundingWallet, rpcCall, type NetworkJson } from "@showup/wallet";

const logEl = document.getElementById("log") as HTMLPreElement;
const buttonsEl = document.getElementById("buttons") as HTMLDivElement;
const started = Date.now();
const lines: string[] = [];
const say = (text: string) => {
  const line = `${((Date.now() - started) / 1000).toFixed(1).padStart(6)} s  ${text}`;
  lines.push(line);
  logEl.textContent = lines.join("\n");
  logEl.scrollTop = logEl.scrollHeight;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const KEY = "wallet-check-key";
const TENANT = "wallet-check-tenant";
const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      say("this browser would not keep the wallet between visits (private window?)");
    }
  },
};

let key = (store.get(KEY) as Hex | null) ?? null;
let session: Awaited<ReturnType<typeof open>> | undefined;

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json();
  if (!res.ok) throw new Error(`${path}: ${json.message ?? res.status}`);
  return json as T;
}

async function open() {
  const json = await api<NetworkJson>("/api/network");
  const here = (url: string, scheme: string) => `${scheme}//${location.host}${new URL(url).pathname}`;
  json.fiberLsp.rpcUrl = here(json.fiberLsp.rpcUrl, location.protocol);
  if (json.fiberLsp.wsUrl) json.fiberLsp.wsUrl = here(json.fiberLsp.wsUrl, location.protocol === "https:" ? "wss:" : "ws:");
  const net = parseNetwork(json, `${location.origin}/api/chain-rpc`);
  const storage = new BrowserStorage({ name: "wallet-check", onUnlock: () => "wallet-check-only" });
  const lsp = new fiberlsp({ storage, chain: chainProvider(net.funding.ckbRpcUrl, { cache: true }), onConfirm: () => true, pollIntervalMs: 700, webSocketPollIntervalMs: 5000 });
  const saved = store.get(TENANT);
  const known = saved ? (await lsp.listTenants()).find((t) => t.tenantId === saved) : undefined;
  const tenant =
    known ??
    (await lsp.setup({
      fiberLsp: net.fiberLsp,
      registration: { register: (proof) => api("/api/tenants/register", proof) },
    }));
  store.set(TENANT, tenant.tenantId);
  const client = lsp.createClient(tenant.tenantId);
  return { net, lsp, client, tenantId: tenant.tenantId, restored: !!known };
}

async function balance(): Promise<bigint> {
  const lock = lockForKey(key!);
  const r = await rpcCall<{ capacity: string }>(`${location.origin}/api/chain-rpc`, "get_cells_capacity", [{ script: lock, script_type: "lock" }]);
  return BigInt(r.capacity);
}

function addButton(label: string, run: () => Promise<void>, alt = false) {
  const b = document.createElement("button");
  b.textContent = label;
  if (alt) b.className = "alt";
  b.onclick = async () => {
    b.disabled = true;
    try {
      await run();
    } catch (error) {
      say(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      b.disabled = false;
    }
  };
  buttonsEl.append(b);
}

say(`browser: ${navigator.userAgent}`);
say(`secure page: ${String(isSecureContext)}, indexedDB: ${String("indexedDB" in window)}, webcrypto: ${String(!!crypto?.subtle)}, locks: ${String("locks" in navigator)}`);

addButton("1 Make wallet", async () => {
  if (!key) {
    key = `0x${Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;
    store.set(KEY, key);
    say("wallet made in this browser");
  } else say("wallet already here");
});

addButton("2 Get test coins", async () => {
  if (!key) throw new Error("make the wallet first");
  const r = await api<{ txHash: string; amountCkb: number }>("/api/faucet", { lock: lockForKey(key) });
  say(`test coins sent: ${r.amountCkb} CKB (TEST), waiting for the chain`);
  for (let i = 0; i < 60; i++) {
    if ((await balance()) > 0n) break;
    await sleep(2000);
  }
  say(`balance now ${Number((await balance()) / CKB)} CKB (TEST)`);
});

addButton("3 Set up wallet", async () => {
  if (!key) throw new Error("make the wallet first");
  const t = Date.now();
  session = await open();
  say(session.restored ? "wallet restored from this browser" : "wallet registered with the network");
  const channels = await session.client.listChannels();
  if (!channels.some((c) => c.ready)) {
    const wallet = privateKeyFundingWallet(session.net.funding, key, 200n * CKB);
    await session.client.openChannel({ wallet });
    for (;;) {
      const now = await session.client.listChannels();
      const c = now[0];
      say(`setting up: ${c?.state ?? "starting"}${c?.ready ? " (ready)" : ""}`);
      if (c?.ready) break;
      await sleep(4000);
    }
    say(`wallet ready after ${((Date.now() - t) / 1000).toFixed(0)} s`);
  } else say("wallet was already set up");
});

let held: { hash: Hex } | undefined;

addButton("4 Lock a deposit", async () => {
  if (!session) throw new Error("set up the wallet first");
  const channel = (await session.client.listChannels()).find((c) => c.ready)!;
  const made = await api<{ invoice: string; hash: Hex }>("/api/probe/invoice", { amountCkb: 10 });
  const t = Date.now();
  await session.client.payInvoice({ channelId: channel.channelId!, invoice: made.invoice, maxFee: 1n * CKB });
  held = { hash: made.hash };
  for (;;) {
    const r = await api<{ status: string }>("/api/probe/status", { hash: made.hash });
    if (r.status === "Received") break;
    await sleep(500);
  }
  say(`locked: the host sees the deposit ${((Date.now() - t) / 1000).toFixed(1)} s after you paid`);
});

addButton("5 Give it back", async () => {
  if (!session || !held) throw new Error("lock a deposit first");
  const t = Date.now();
  await api("/api/probe/release", { hash: held.hash });
  say("host released the deposit, waiting for this wallet to take it back");
  for (let i = 0; i < 90; i++) {
    const p = await session.client.approveRefund({ paymentHash: held.hash });
    if (p.complete) {
      say(`deposit is back and the record is finished after ${((Date.now() - t) / 1000).toFixed(1)} s`);
      held = undefined;
      return;
    }
    await sleep(1500);
  }
  throw new Error("the refund did not finish in 2 minutes");
});

addButton("6 Reload page (restore test)", async () => {
  location.reload();
}, true);

addButton("7 Passkey test", async () => {
  if (!("credentials" in navigator) || !window.PublicKeyCredential) throw new Error("this browser has no passkeys");
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const created = (await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: { name: "Wallet check" },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "wallet-check", displayName: "Wallet check" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
      extensions: { prf: { eval: { first: salt } } } as never,
    },
  })) as PublicKeyCredential;
  const ext = created.getClientExtensionResults() as { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } };
  say(`passkey made. prf enabled: ${String(ext.prf?.enabled)}; prf result at creation: ${ext.prf?.results?.first ? ext.prf.results.first.byteLength + " bytes" : "none"}`);
  const got = (await navigator.credentials.get({
    publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), allowCredentials: [{ id: created.rawId, type: "public-key" }], userVerification: "preferred", extensions: { prf: { eval: { first: salt } } } as never },
  })) as PublicKeyCredential;
  const e2 = got.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } };
  const first = e2.prf?.results?.first;
  say(`sign-in with passkey. prf secret: ${first ? first.byteLength + " bytes, same on repeat: checking" : "none"}`);
  if (first) {
    const again = (await navigator.credentials.get({
      publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), allowCredentials: [{ id: created.rawId, type: "public-key" }], userVerification: "preferred", extensions: { prf: { eval: { first: salt } } } as never },
    })) as PublicKeyCredential;
    const second = (again.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } }).prf?.results?.first;
    const same = !!second && new Uint8Array(first).every((v, i) => v === new Uint8Array(second)[i]);
    say(`second sign-in gives the same secret: ${String(same)}`);
  }
}, true);

addButton("Copy result", async () => {
  await navigator.clipboard.writeText(lines.join("\n"));
  say("copied");
}, true);
