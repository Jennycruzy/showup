// The wallet in this browser: made here, opened with a PIN, funded from the test faucet, one channel to our network service.
// A guest and a host can use the same browser; each has its own wallet. A host's wallet also holds the host's door key.
import { BrowserStorage, fiberlsp } from "fiber-lsp-sdk";
import type { Hex } from "fiber-lsp-sdk";
import { CKB, WALLET_POLLING, chainProvider, finishRefund, lockDeposit, lockForKey, newSalt, parseNetwork, passwordFromPin, privateKeyFundingWallet, readMeta, rpcCall, writeMeta, type HostWallet, type NetworkJson } from "@showup/wallet";
import { makeArrivedMark, makeDoorPass, makeHostAuth, newSigningKey, type DoorPass } from "@showup/engine/src/browser.js";
import { ccc } from "@ckb-ccc/core";
import { api } from "./api.js";
import { lap } from "./shell.js";
import { findTaken, type TakenDeposit } from "./receipts.js";
import { PAYOUT_SIZES, PAYOUTS_PER_SIZE } from "@showup/engine/src/payouts.js";
import { openKey, sealKey } from "./logic.js";

export type Role = "guest" | "host";
/** The guest's names are the ones the first version used, so wallets already made keep working. */
const names = (role: Role) =>
  role === "guest"
    ? { sealed: "showup-wallet-key", tenant: "showup-wallet-tenant", meta: "showup-unlock", db: "showup-wallet", channel: "showup-wallet-channel" }
    : { sealed: "showup-host-key", tenant: "showup-host-tenant", meta: "showup-host-unlock", db: "showup-host-wallet", channel: "showup-host-channel" };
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
const metaStore = (role: Role) => ({ get: (k: string) => local.get(k === "showup-unlock" ? names(role).meta : k), set: (k: string, v: string) => local.set(k === "showup-unlock" ? names(role).meta : k, v) });

/** A channel the wallet can use: ready, or open with a payment still in flight. */
export const usable = (c: { ready?: boolean; state?: unknown }): boolean => Boolean(c.ready) || String(c.state).includes("ChannelReady");

export function hasWallet(role: Role = "guest"): boolean {
  return readMeta(metaStore(role)) !== null && local.get(names(role).sealed) !== null;
}

export class WrongPin extends Error {
  constructor() {
    super("That PIN is not right.");
  }
}

const randomHex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");

export class BrowserWallet {
  /** When setting up began, so every progress line counts from the same start. */
  private setupBegan?: number;
  private setupSecs(): number {
    this.setupBegan ??= Date.now();
    return Math.round((Date.now() - this.setupBegan) / 1000);
  }
  /** The host's door key (a host wallet only). It never leaves this browser. */
  readonly doorSecret?: string;
  /** Called with every tenant access token the network service hands out, so a host can pass the new one on to the engine. */
  onToken?: (token: string) => void;
  token?: string;

  private constructor(
    readonly role: Role,
    readonly key: Hex,
    private readonly password: string,
    doorSecret?: string,
  ) {
    this.doorSecret = doorSecret;
  }

  /** A new wallet: its key is made here, in this browser, and sealed with the PIN. */
  static async create(pin: string, role: Role = "guest"): Promise<BrowserWallet> {
    if (!/^\d{6}$/.test(pin)) throw new Error("A PIN is six digits.");
    const salt = newSalt();
    const key = `0x${randomHex(32)}` as Hex;
    const door = role === "host" ? newSigningKey().secretKey : undefined;
    local.set(names(role).sealed, await sealKey(door ? `${key}:${door}` : key, pin, salt));
    writeMeta(metaStore(role), { kind: "pin", salt });
    return new BrowserWallet(role, key, passwordFromPin(pin, salt), door);
  }

  /**
   * A ready test wallet taken from our server (JUDGE): its key and state are handed to this browser once and sealed here with the
   * PIN. It is the only kind of wallet our server ever makes for someone else.
   */
  static async fromHandover(bundle: { key: string; tenantId: string; channelId?: string; backup: string; password: string }, pin: string, role: Role = "guest"): Promise<BrowserWallet> {
    if (!/^\d{6}$/.test(pin)) throw new Error("A PIN is six digits.");
    const salt = newSalt();
    const password = passwordFromPin(pin, salt);
    const storage = new BrowserStorage({ name: names(role).db, onUnlock: () => password });
    await storage.importBackup(bundle.backup, bundle.password);
    local.set(names(role).sealed, await sealKey(bundle.key, pin, salt));
    writeMeta(metaStore(role), { kind: "pin", salt });
    local.set(names(role).tenant, bundle.tenantId);
    // The channel comes with the wallet: until it shows up, the wallet waits for it and never opens a second one.
    local.set(names(role).channel, (bundle as { channelId?: string }).channelId ?? "");
    return new BrowserWallet(role, bundle.key as Hex, password);
  }

  static async unlock(pin: string, role: Role = "guest"): Promise<BrowserWallet> {
    const meta = readMeta(metaStore(role));
    const sealed = local.get(names(role).sealed);
    if (!meta || !sealed) throw new Error("There is no wallet in this browser yet.");
    const opened = await openKey(sealed, pin, meta.salt);
    if (!opened) throw new WrongPin();
    const [key, door] = opened.split(":");
    return new BrowserWallet(role, key as Hex, passwordFromPin(pin, meta.salt), door);
  }

  /** True for a ready test wallet: it came with its channel and its money, so it needs no test coins. */
  get cameWithChannel(): boolean {
    return !!local.get(names(this.role).channel);
  }

  get address(): ReturnType<typeof lockForKey> {
    return lockForKey(this.key);
  }

  async balanceCkb(): Promise<number> {
    const r = await rpcCall<{ capacity: string }>(`${location.origin}/api/chain-rpc`, "get_cells_capacity", [{ script: this.address, script_type: "lock" }]);
    return Number(BigInt(r.capacity) / CKB);
  }

  /**
   * Test coins, labelled TEST everywhere they are shown. A wallet that was already sent coins (the page was opened again before they
   * arrived) just waits for them: asking twice is not an error.
   */
  async getTestCoins(progress: (text: string) => void = () => undefined): Promise<void> {
    try {
      await api("/api/faucet", { lock: this.address });
    } catch (error) {
      if ((error as { code?: string }).code !== "ALREADY_FUNDED") throw error;
    }
    this.setupSecs();
    for (let waited = 0; waited < 600 && (await this.balanceCkb()) === 0; waited += 2) {
      if (waited % 4 === 0) progress(`Getting test coins for your wallet (${this.setupSecs()} s). Setting up a new wallet usually takes 2 to 3 minutes.`);
      await new Promise((r) => setTimeout(r, 2000));
    }
    if ((await this.balanceCkb()) === 0) throw new Error("The test coins have not arrived yet. Your wallet keeps them; try again in a few minutes.");
  }

  private session?: Awaited<ReturnType<BrowserWallet["open"]>>;

  private async open() {
    const n = names(this.role);
    lap("open: start");
    const json = await api<NetworkJson>("/api/network");
    // The site answers on more than one address; the wallet always talks to the node through the address this page came from.
    const here = (url: string, scheme: string) => `${scheme}//${location.host}${new URL(url).pathname}`;
    json.fiberLsp.rpcUrl = here(json.fiberLsp.rpcUrl, location.protocol);
    if (json.fiberLsp.wsUrl) json.fiberLsp.wsUrl = here(json.fiberLsp.wsUrl, location.protocol === "https:" ? "wss:" : "ws:");
    const net = parseNetwork(json, `${location.origin}/api/chain-rpc`);
    const storage = new BrowserStorage({ name: n.db, onUnlock: () => this.password });
    const lsp = new fiberlsp({ storage, chain: chainProvider(net.funding.ckbRpcUrl, { cache: true }), onConfirm: () => true, ...WALLET_POLLING });
    lap("open: network read");
    const saved = local.get(n.tenant);
    const known = saved ? (await lsp.listTenants()).find((t) => t.tenantId === saved) : undefined;
    lap(`open: tenants listed, saved wallet ${known ? "found" : "not found"}`);
    const tenant =
      known ??
      (await lsp.setup({
        fiberLsp: net.fiberLsp,
        registration: {
          register: async (proof) => {
            const result = await api<{ access_token: string }>("/api/tenants/register", proof);
            this.token = result.access_token;
            this.onToken?.(result.access_token);
            return result as never;
          },
        },
      }));
    local.set(n.tenant, tenant.tenantId);
    lap("open: tenant ready");
    return { net, lsp, client: lsp.createClient(tenant.tenantId), restored: !!known };
  }

  /**
   * Opens the wallet and, the first time only, opens its channel. Calls `progress` with a plain sentence.
   * An opening that fails is started again (up to three times): two wallets opening at once can collide at the network service.
   */
  async ready(progress: (text: string) => void): Promise<void> {
    progress("Opening your wallet");
    this.session ??= await this.open();
    lap("ready: session open");
    const { client, net } = this.session;
    const failed = (c: { failureReason?: string; state?: unknown; closed?: boolean }) => !!c.failureReason || /fail/i.test(String(c.state)) || !!c.closed;
    let reopen = false;
    // A channel opened just now is only ready once the wallet has checked its funding; one that was already there may be busy with a deposit.
    let opened = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const all = await client.listChannels();
      lap(`ready: channels ${all.map((c) => `${String(c.state)}/${c.ready}`).join(",") || "none"}`);
      const known = all.filter((c) => !failed(c));
      // A channel with a deposit in flight reports itself not ready; it is still the wallet's channel.
      if (known.some(usable)) return;
      if (known.length === 0 && local.get(names(this.role).channel)) {
        // A wallet that came with its channel (a ready test wallet): give it time to catch up, never open another.
        for (let waited = 0; waited < 120 && (await client.listChannels()).filter((c) => !failed(c)).length === 0; waited += 1) await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      if (known.length === 0 || reopen) {
        reopen = false;
        if ((await this.balanceCkb()) < Number(CHANNEL_CKB) + 10) throw new Error("Your wallet needs test coins first.");
        progress(attempt === 1 ? "Setting up your wallet, once only" : "Setting up your wallet again");
        opened = true;
        await client.openChannel({ wallet: privateKeyFundingWallet(net.funding, this.key, CHANNEL_CKB * CKB) });
      }
      // Wait for this channel; a wallet that already has one is only catching up after being opened again.
      for (let waited = 0; waited < 240; waited += 3) {
        const now = await client.listChannels();
        if (now.some((c) => !failed(c) && (opened ? c.ready : usable(c)))) return;
        if (!now.some((c) => !failed(c))) break; // every opening failed: start again
        progress(`Setting up your wallet, once only (${this.setupSecs()} s). This opens a payment channel on the CKB test network; a new wallet usually takes 2 to 3 minutes.`);
        await new Promise((r) => setTimeout(r, 3000));
        if (waited >= 237) reopen = true; // nothing happened for four minutes: ask for a new opening
      }
    }
    throw new Error("Your wallet could not be set up. Nothing was charged. Try again in a minute.");
  }

  private get open_() {
    if (!this.session) throw new Error("Open the wallet first.");
    return this.session;
  }

  /** Pays the invoice; the deposit is locked once the host's side holds it. */
  async lock(invoice: string): Promise<void> {
    const { client, net } = this.open_;
    const channel = (await client.listChannels()).find(usable);
    if (!channel?.channelId) throw new Error("Your wallet is not ready yet.");
    // The wallet may still be finishing its last step (a new channel, a payment just settled): ask again for up to 30 seconds.
    for (let attempt = 0; ; attempt++) {
      try {
        await lockDeposit(client, { channelId: channel.channelId, invoice, maxFee: CKB, lspPublicKey: net.fiberLsp.nodePublicKey });
        return;
      } catch (error) {
        if ((error as { code?: string }).code !== "NOT_READY" || attempt >= 15) throw error;
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }

  /** Takes a released deposit back into this wallet. */
  async takeBack(paymentHash: string): Promise<void> {
    await finishRefund(this.open_.client, paymentHash as Hex, { intervalMs: 200, timeoutMs: 120_000 });
  }

  // ---- a host's wallet -------------------------------------------------------------------------------------------

  /** The wallet as the host's task round uses it: make invoices, see what was taken, settle or cancel. */
  asHostWallet(): HostWallet {
    const { client, net } = this.open_;
    const channelId = async () => (await client.listChannels()).find(usable)?.channelId as Hex;
    return {
      createInvoice: async (hash, amount, delta) =>
        (await client.createInvoice({ channelId: await channelId(), amount: BigInt(amount) * CKB, paymentHash: hash as Hex, expirySeconds: 3600 * 24 * 6, finalTlcExpiryDeltaMs: delta })).invoice,
      state: async (hash) => {
        const p = await client.getPayment({ paymentHash: hash as Hex, direction: "incoming" });
        if (!p) return "not_yet";
        if (p.status === "Received") return "taken";
        return p.status === "Open" ? "not_yet" : "gone";
      },
      settle: async (hash, secret) => void (await client.settleInvoice({ paymentHash: hash as Hex, preimage: secret as Hex })),
      pay: async (invoice, amountCkb, hash) => {
        const parsed = client.parseInvoice(invoice);
        if (parsed.paymentHash.toLowerCase() !== hash.toLowerCase() || parsed.amount !== BigInt(amountCkb) * CKB) throw new Error("This invoice does not ask for the amount that is owed.");
        await client.payInvoice({ channelId: await channelId(), invoice, maxFee: CKB, concurrent: true });
      },
      cancel: async (hash) => {
        // The engine may already have cancelled it at the network service; this wallet's own step is to approve the removal.
        if (this.token) await rpcCall(net.fiberLsp.rpcUrl, "cancel_invoice", { payment_hash: hash }, this.token).catch(() => undefined);
        await client.getPayment({ paymentHash: hash as Hex, direction: "incoming" }).catch(() => undefined);
      },
    };
  }

  /** The signed sign-in header for the host's calls to the engine. */
  hostAuth(hostId: string): Record<string, string> {
    if (!this.doorSecret) throw new Error("This is not a host wallet.");
    return { "x-host-auth": makeHostAuth(hostId, Date.now(), this.doorSecret) };
  }

  /** The code on the host's screen: signed here with the host's own door key. */
  doorPass(event: string): DoorPass {
    if (!this.doorSecret) throw new Error("This is not a host wallet.");
    return makeDoorPass(event, Date.now(), this.doorSecret);
  }

  arrivedMark(event: string, rsvp: string) {
    if (!this.doorSecret) throw new Error("This is not a host wallet.");
    return makeArrivedMark(event, rsvp, Date.now(), this.doorSecret);
  }

  /** The cheat check: any deposit with a saved release receipt whose payment was settled anyway. */
  async checkTaken(): Promise<TakenDeposit[]> {
    const { client } = this.open_;
    return findTaken({
      status: async (h) => (await client.getPayment({ paymentHash: h as Hex, direction: "outgoing" }).catch(() => null))?.status,
      secret: (h) => client.revealedSecret({ paymentHash: h as Hex }).catch(() => null),
      hashOf: (secret) => ccc.hashCkb(ccc.bytesFrom(secret)) as string,
    });
  }

  // ---- no-show money paid to this wallet --------------------------------------------------------------------------

  /**
   * The small invoices a guest who came hands over, so the no-show money can be paid even while the phone is off.
   * Each has its own secret, kept in this browser; the wallet settles them when it next opens.
   */
  async makePayoutInvoices(): Promise<{ amount: number; invoice: string; hash: string }[]> {
    const { client } = this.open_;
    const channel = (await client.listChannels()).find(usable);
    if (!channel?.channelId) throw new Error("Your wallet is not ready yet.");
    const kept = JSON.parse(local.get("showup-payout-secrets") ?? "{}") as Record<string, string>;
    const made: { amount: number; invoice: string; hash: string }[] = [];
    for (const amount of PAYOUT_SIZES) {
      for (let i = 0; i < PAYOUTS_PER_SIZE; i++) {
        const secret = `0x${randomHex(32)}` as Hex;
        const hash = ccc.hashCkb(ccc.bytesFrom(secret)) as Hex;
        const inv = await client.createInvoice({ channelId: channel.channelId, amount: BigInt(amount) * CKB, paymentHash: hash, expirySeconds: 2 * 86_400, finalTlcExpiryDeltaMs: 2 * 86_400_000 });
        kept[hash] = secret;
        made.push({ amount, invoice: inv.invoice, hash });
      }
    }
    local.set("showup-payout-secrets", JSON.stringify(kept));
    return made;
  }

  /** Takes every payment that has arrived for one of the ready invoices. Returns how many CKB were taken. */
  async settlePayouts(): Promise<number> {
    const { client } = this.open_;
    const kept = JSON.parse(local.get("showup-payout-secrets") ?? "{}") as Record<string, string>;
    const arrived = (
      await Promise.all(
        Object.entries(kept).map(async ([hash, secret]) => {
          const p = await client.getPayment({ paymentHash: hash as Hex, direction: "incoming" }).catch(() => null);
          return p?.status === "Received" ? { hash: hash as Hex, secret: secret as Hex, ckb: Number(p.amount / CKB) } : null;
        }),
      )
    ).filter((x) => x !== null);
    // All the waiting payments are settled together.
    await Promise.all(arrived.map((a) => client.settleInvoice({ paymentHash: a.hash, preimage: a.secret }).catch(() => undefined)));
    return arrived.reduce((sum, a) => sum + a.ckb, 0);
  }

  /** Closes the wallet's channel: what is in it goes back on the chain. Only when no deposit is locked. */
  async closeChannel(): Promise<void> {
    const { client } = this.open_;
    const channel = (await client.listChannels()).find(usable);
    if (!channel?.channelId) throw new Error("This wallet has no open channel.");
    await client.closeChannel(channel.channelId);
  }

  /** Every payment this wallet has made or taken, newest first, for the wallet page. */
  async history(): Promise<{ hash: string; direction: string; status: string; ckb: number }[]> {
    const { client } = this.open_;
    return (await client.listPayments()).map((p) => ({ hash: String(p.paymentHash), direction: p.direction, status: p.status, ckb: Number(p.amount / CKB) }));
  }

  async channelBalanceCkb(): Promise<number | null> {
    const c = (await this.session?.client.listChannels())?.find(usable);
    return c?.localBalance === undefined ? null : Number(c.localBalance / CKB);
  }
}

/** The guest's wallet, under its first name. */
export const GuestWallet = BrowserWallet;
export type GuestWallet = BrowserWallet;
