// The guest's wallet in this browser: made here, opened with a PIN, funded from the test faucet, one channel to our network service.
import { BrowserStorage, fiberlsp } from "fiber-lsp-sdk";
import type { Hex } from "fiber-lsp-sdk";
import { CKB, chainProvider, finishRefund, lockDeposit, lockForKey, newSalt, parseNetwork, passwordFromPin, privateKeyFundingWallet, readMeta, rpcCall, writeMeta, type NetworkJson } from "@showup/wallet";
import { api } from "./api.js";
import { openKey, sealKey } from "./logic.js";

const SEALED = "showup-wallet-key";
const TENANT = "showup-wallet-tenant";
/** What the wallet puts into its one channel: enough for a few deposits and the network's own reserve. */
const CHANNEL_CKB = 200n;

const local = {
  get: (k: string): string | null => {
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
      throw new Error("This browser will not keep the wallet between visits. Close the private window and try again.");
    }
  },
};

/** A channel the wallet can use: ready, or open with a payment still in flight. */
export const usable = (c: { ready?: boolean; state?: unknown }): boolean => Boolean(c.ready) || String(c.state).includes("ChannelReady");

export function hasWallet(): boolean {
  return readMeta(local) !== null && local.get(SEALED) !== null;
}

export class WrongPin extends Error {
  constructor() {
    super("That PIN is not right.");
  }
}

export class GuestWallet {
  private constructor(
    readonly key: Hex,
    private readonly password: string,
  ) {}

  /** A new wallet: its key is made here, in this browser, and sealed with the PIN. */
  static async create(pin: string): Promise<GuestWallet> {
    if (!/^\d{6}$/.test(pin)) throw new Error("A PIN is six digits.");
    const salt = newSalt();
    const key = `0x${Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;
    local.set(SEALED, await sealKey(key, pin, salt));
    writeMeta(local, { kind: "pin", salt });
    return new GuestWallet(key, passwordFromPin(pin, salt));
  }

  static async unlock(pin: string): Promise<GuestWallet> {
    const meta = readMeta(local);
    const sealed = local.get(SEALED);
    if (!meta || !sealed) throw new Error("There is no wallet in this browser yet.");
    const key = await openKey(sealed, pin, meta.salt);
    if (!key) throw new WrongPin();
    return new GuestWallet(key as Hex, passwordFromPin(pin, meta.salt));
  }

  get address(): ReturnType<typeof lockForKey> {
    return lockForKey(this.key);
  }

  async balanceCkb(): Promise<number> {
    const r = await rpcCall<{ capacity: string }>(`${location.origin}/api/chain-rpc`, "get_cells_capacity", [{ script: this.address, script_type: "lock" }]);
    return Number(BigInt(r.capacity) / CKB);
  }

  /** Test coins, labelled TEST everywhere they are shown. */
  async getTestCoins(): Promise<void> {
    await api("/api/faucet", { lock: this.address });
    for (let i = 0; i < 60 && (await this.balanceCkb()) === 0; i++) await new Promise((r) => setTimeout(r, 2000));
  }

  private session?: Awaited<ReturnType<GuestWallet["open"]>>;

  private async open() {
    const net = parseNetwork(await api<NetworkJson>("/api/network"), `${location.origin}/api/chain-rpc`);
    const storage = new BrowserStorage({ name: "showup-wallet", onUnlock: () => this.password });
    const lsp = new fiberlsp({ storage, chain: chainProvider(net.funding.ckbRpcUrl, { cache: true }), onConfirm: () => true, pollIntervalMs: 700, webSocketPollIntervalMs: 5000 });
    const saved = local.get(TENANT);
    const known = saved ? (await lsp.listTenants()).find((t) => t.tenantId === saved) : undefined;
    const tenant = known ?? (await lsp.setup({ fiberLsp: net.fiberLsp, registration: { register: (proof) => api("/api/tenants/register", proof) } }));
    local.set(TENANT, tenant.tenantId);
    return { net, lsp, client: lsp.createClient(tenant.tenantId), restored: !!known };
  }

  /** Opens the wallet and, the first time only, opens its channel. Calls `progress` with a plain sentence. */
  async ready(progress: (text: string) => void): Promise<void> {
    progress("Opening your wallet");
    this.session ??= await this.open();
    const { client, net } = this.session;
    const known = await client.listChannels();
    // A channel with a deposit in flight reports itself not ready; it is still the wallet's channel.
    if (known.some(usable)) return;
    if (known.length > 0) {
      // The wallet already has its channel; it is catching up after being opened again. Never make a second one.
      for (let waited = 0; waited < 120; waited += 1) {
        if ((await client.listChannels()).some(usable)) return;
        await new Promise((r) => setTimeout(r, 1000));
      }
      throw new Error("Your wallet is still catching up. Try again in a minute.");
    }
    if ((await this.balanceCkb()) < Number(CHANNEL_CKB) + 10) throw new Error("Your wallet needs test coins first.");
    progress("Setting up your wallet, once only");
    await client.openChannel({ wallet: privateKeyFundingWallet(net.funding, this.key, CHANNEL_CKB * CKB) });
    for (let waited = 0; ; waited += 3) {
      const c = (await client.listChannels())[0];
      if (c?.ready) return;
      progress(`Setting up your wallet, once only (${waited} s)`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }

  /** Pays the invoice; the deposit is locked once the host's side holds it. */
  async lock(invoice: string): Promise<void> {
    if (!this.session) throw new Error("Open the wallet first.");
    const { client, net } = this.session;
    const channel = (await client.listChannels()).find((c) => c.ready);
    if (!channel?.channelId) throw new Error("Your wallet is not ready yet.");
    await lockDeposit(client, { channelId: channel.channelId, invoice, maxFee: CKB, lspPublicKey: net.fiberLsp.nodePublicKey });
  }

  /** Takes a released deposit back into this wallet. */
  async takeBack(paymentHash: string): Promise<void> {
    if (!this.session) throw new Error("Open the wallet first.");
    await finishRefund(this.session.client, paymentHash as Hex, { intervalMs: 200, timeoutMs: 120_000 });
  }

  async channelBalanceCkb(): Promise<number | null> {
    const c = (await this.session?.client.listChannels())?.find((x) => x.ready);
    return c?.localBalance === undefined ? null : Number(c.localBalance / CKB);
  }
}
