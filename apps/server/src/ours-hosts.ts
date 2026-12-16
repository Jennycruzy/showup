import { FiberRpc } from "@showup/fiber";
import { CKB, rpcCall, WALLET_POLLING } from "@showup/wallet";
import type { Person } from "@showup/wallet/node";

/** A host wallet that we run: the hosts labelled OURS and the test wallets handed to judges. */
export interface OursWallet {
  makeInvoice(hash: string, amountCkb: number, finalDeltaMs: number): Promise<string>;
  settle(hash: string, secret: string): Promise<void>;
  /** Cancels at the LSP and lets the wallet's own signer approve the removal. */
  cancel(hash: string): Promise<void>;
  /** Pays an attendee's ready invoice after checking that it asks for exactly the amount owed. */
  pay(invoice: string, amountCkb: number, hash: string): Promise<void>;
  /** Has the attendee's wallet taken this payment? */
  delivered(hash: string): Promise<boolean>;
  /** Writes the wallet's state to disk now. A wallet that is stopped before its last change is written comes back behind the network service and can no longer sign. */
  save(): Promise<void>;
  rpc(): FiberRpc;
  /** Fast: look for something to sign every second. Not fast: every five seconds, while nobody is using the wallet. */
  setPolling?(fast: boolean): void;
  /** The wallet's tenant at the network service. */
  tenantId: string;
}

/** How often a wallet that nobody is using looks for something to sign. An open socket still wakes it at once. */
const IDLE_POLL_MS = 5000;
/** A wallet unused this long drops to the slow look. */
export const IDLE_AFTER_MS = 45_000;

export function walletFromPerson(person: Person, lspRpcUrl: string): OursWallet {
  return {
    async makeInvoice(hash, amountCkb, finalDeltaMs) {
      const made = await person.client.createInvoice({ channelId: person.channelId, amount: BigInt(amountCkb) * CKB, paymentHash: hash as `0x${string}`, expirySeconds: 3600 * 24 * 6, finalTlcExpiryDeltaMs: finalDeltaMs });
      return made.invoice;
    },
    async settle(hash, secret) {
      await person.client.settleInvoice({ paymentHash: hash as `0x${string}`, preimage: secret as `0x${string}` });
    },
    async cancel(hash) {
      await rpcCall(lspRpcUrl, "cancel_invoice", { payment_hash: hash }, person.token);
      // The wallet's next sync approves the removal; asking for the payment makes it sync now.
      await person.client.getPayment({ paymentHash: hash as `0x${string}`, direction: "incoming" }).catch(() => undefined);
    },
    async pay(invoice, amountCkb, hash) {
      const parsed = person.client.parseInvoice(invoice);
      if (parsed.paymentHash.toLowerCase() !== hash.toLowerCase() || parsed.amount !== BigInt(amountCkb) * CKB) throw new Error("This invoice does not ask for the amount that is owed.");
      await person.client.payInvoice({ channelId: person.channelId, invoice, maxFee: CKB, concurrent: true });
    },
    async delivered(hash) {
      const p = await person.client.getPayment({ paymentHash: hash as `0x${string}`, direction: "outgoing" }).catch(() => null);
      return p?.status === "Success";
    },
    rpc: () => new FiberRpc({ url: lspRpcUrl, token: person.token }),
    save: () => person.save(),
    setPolling(fast) {
      const options = (person.client as unknown as { options?: { pollIntervalMs?: number; webSocketPollIntervalMs?: number }; schedule?(delay: number): void });
      if (!options.options) return;
      options.options.pollIntervalMs = fast ? WALLET_POLLING.pollIntervalMs : IDLE_POLL_MS;
      options.options.webSocketPollIntervalMs = fast ? WALLET_POLLING.webSocketPollIntervalMs : IDLE_POLL_MS;
      if (fast) options.schedule?.(0);
    },
    tenantId: person.tenantId,
  };
}

/** The name a receiving wallet goes by: the host's own for the first, then one more for each further wallet. */
export const walletKey = (hostId: string, idx: number): string => (idx === 0 ? hostId : `${hostId}#${idx}`);

/**
 * The wallets of the hosts we run. A host has one receiving wallet at first and another each time the last one is full, so no wallet
 * holds a long history (a wallet gets slower with every deposit it has held).
 */
export class OursHosts {
  private readonly wallets = new Map<string, Promise<OursWallet>>();
  private readonly ready = new Map<string, OursWallet>();

  constructor(
    private readonly open: (hostId: string, idx: number) => Promise<OursWallet>,
    /** Only these hosts have a wallet that we run. For every other host nothing is ever made or touched. */
    private readonly isOurs: (hostId: string) => boolean = () => true,
    /** Which receiving wallet holds a deposit's invoice (or pays a payout's invoice). */
    private readonly receivingWalletOf: (hash: string) => number = () => 0,
  ) {}

  private readonly lastUsed = new Map<string, number>();
  private readonly slow = new Set<string>();

  wallet(hostId: string, idx = 0): Promise<OursWallet> {
    if (!this.isOurs(hostId)) return Promise.reject(new Error("this host's wallet is not one we run"));
    const key = walletKey(hostId, idx);
    let w = this.wallets.get(key);
    if (!w) {
      w = this.open(hostId, idx);
      this.wallets.set(key, w);
      w.then((opened) => this.ready.set(key, opened), () => this.wallets.delete(key));
    }
    return w.then((opened) => {
      this.lastUsed.set(key, Date.now());
      if (this.slow.delete(key)) opened.setPolling?.(true);
      return opened;
    });
  }

  /** Puts wallets nobody has used for a while on the slow look. Called now and then. */
  sweepIdle(now = Date.now()): void {
    for (const [key, wallet] of this.ready) {
      if (this.slow.has(key) || now - (this.lastUsed.get(key) ?? 0) < IDLE_AFTER_MS) continue;
      this.slow.add(key);
      wallet.setPolling?.(false);
    }
  }

  async makeInvoice(hostId: string, hash: string, amountCkb: number, finalDeltaMs: number, idx = 0): Promise<string> {
    return (await this.wallet(hostId, idx)).makeInvoice(hash, amountCkb, finalDeltaMs);
  }

  /** Writes every open wallet's state to disk. Run before the server stops. */
  async flush(): Promise<void> {
    await Promise.all([...this.ready.values()].map((w) => w.save().catch(() => undefined)));
  }

  /** The wallets of our hosts that are open now: the network service must not put these to sleep while we work with them. */
  tenantIds(): Set<string> {
    return new Set([...this.ready.values()].map((w) => w.tenantId));
  }

  /** The access client for a host's receiving wallet, for reading its invoices. Undefined for any other host. */
  rpcFor(hostId: string, idx = 0): FiberRpc | undefined {
    return this.ready.get(walletKey(hostId, idx))?.rpc();
  }

  async settle(hostId: string, hash: string, secret: string): Promise<boolean> {
    if (!this.isOurs(hostId)) return false;
    await (await this.wallet(hostId, this.receivingWalletOf(hash))).settle(hash, secret);
    return true;
  }

  async pay(hostId: string, invoice: string, hash: string, amountCkb: number): Promise<boolean> {
    if (!this.isOurs(hostId)) return false;
    await (await this.wallet(hostId, this.receivingWalletOf(hash))).pay(invoice, amountCkb, hash);
    return true;
  }

  async delivered(hostId: string, hash: string): Promise<boolean> {
    if (!this.isOurs(hostId)) return false;
    return (await this.wallet(hostId, this.receivingWalletOf(hash))).delivered(hash);
  }

  async cancel(hostId: string, hash: string): Promise<boolean> {
    if (!this.isOurs(hostId)) return false;
    await (await this.wallet(hostId, this.receivingWalletOf(hash))).cancel(hash);
    return true;
  }
}
