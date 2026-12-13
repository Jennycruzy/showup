import { FiberRpc } from "@showup/fiber";
import { CKB, rpcCall } from "@showup/wallet";
import type { Person } from "@showup/wallet/node";

/** A host wallet that we run: the hosts labelled OURS and the test wallets handed to judges. */
export interface OursWallet {
  makeInvoice(hash: string, amountCkb: number, finalDeltaMs: number): Promise<string>;
  settle(hash: string, secret: string): Promise<void>;
  /** Cancels at the LSP and lets the wallet's own signer approve the removal. */
  cancel(hash: string): Promise<void>;
  rpc(): FiberRpc;
  /** The wallet's tenant at the network service. */
  tenantId: string;
}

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
    rpc: () => new FiberRpc({ url: lspRpcUrl, token: person.token }),
    tenantId: person.tenantId,
  };
}

export class OursHosts {
  private readonly wallets = new Map<string, Promise<OursWallet>>();
  private readonly ready = new Map<string, OursWallet>();

  constructor(
    private readonly open: (hostId: string) => Promise<OursWallet>,
    /** Only these hosts have a wallet that we run. For every other host nothing is ever made or touched. */
    private readonly isOurs: (hostId: string) => boolean = () => true,
  ) {}

  wallet(hostId: string): Promise<OursWallet> {
    if (!this.isOurs(hostId)) return Promise.reject(new Error("this host's wallet is not one we run"));
    let w = this.wallets.get(hostId);
    if (!w) {
      w = this.open(hostId);
      this.wallets.set(hostId, w);
      w.then((opened) => this.ready.set(hostId, opened), () => this.wallets.delete(hostId));
    }
    return w;
  }

  async makeInvoice(hostId: string, hash: string, amountCkb: number, finalDeltaMs: number): Promise<string> {
    return (await this.wallet(hostId)).makeInvoice(hash, amountCkb, finalDeltaMs);
  }

  /** The wallets of our hosts that are open now: the network service must not put these to sleep while we work with them. */
  tenantIds(): Set<string> {
    return new Set([...this.ready.values()].map((w) => w.tenantId));
  }

  /** The access client for a host we run, for reading its invoices. Undefined for any other host. */
  rpcFor(hostId: string): FiberRpc | undefined {
    return this.ready.get(hostId)?.rpc();
  }

  async settle(hostId: string, hash: string, secret: string): Promise<boolean> {
    if (!this.isOurs(hostId)) return false;
    await (await this.wallet(hostId)).settle(hash, secret);
    return true;
  }

  async cancel(hostId: string, hash: string): Promise<boolean> {
    if (!this.isOurs(hostId)) return false;
    await (await this.wallet(hostId)).cancel(hash);
    return true;
  }
}

