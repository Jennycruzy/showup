import type { InvoiceState, NodePorts } from "./ports.js";

/** A small stand-in for the LSP and the host's wallet, with the same stop the real host's signer has. */
export class FakeNetwork implements NodePorts {
  invoices = new Map<string, { status: InvoiceState["status"]; inFlight: boolean; cancelledWhileUntaken: boolean }>();
  hostOnline = true;
  /** Hosts whose wallet we run: settle and cancel happen at once. */
  oursHosts = new Set<string>();
  cancelCalls: string[] = [];
  payCalls: { hostId: string; hash: string; amount: number }[] = [];
  delivered = new Set<string>();
  settleCalls: string[] = [];
  now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  make(hash: string): void {
    this.invoices.set(hash, { status: "Open", inFlight: false, cancelledWhileUntaken: false });
  }

  guestPays(hash: string): void {
    const inv = this.must(hash);
    inv.inFlight = true;
    if (this.hostOnline) inv.status = "Received";
  }

  /** The host's wallet opens and takes what is waiting. Throws the way the real signer does when the invoice is already cancelled. */
  hostOpens(): void {
    this.hostOnline = true;
    for (const [hash, inv] of this.invoices) {
      if (inv.inFlight && inv.status !== "Received") {
        if (inv.cancelledWhileUntaken) throw new Error(`${hash}: new TLC is resolved, expired or outside authorized expiry bounds`);
        inv.status = "Received";
      }
    }
  }

  /** The host's own wallet cancels a deposit it has taken. */
  hostCancels(hash: string): void {
    const inv = this.must(hash);
    if (inv.status === "Received" || inv.status === "Open") inv.status = "Cancelled";
    inv.inFlight = false;
  }

  hostSettles(hash: string): void {
    const inv = this.must(hash);
    if (inv.status === "Received") inv.status = "Paid";
    inv.inFlight = false;
  }

  async invoiceState(hash: string): Promise<InvoiceState> {
    const inv = this.must(hash);
    return { status: inv.status, transferInFlight: inv.inFlight };
  }

  async cancelInvoice(hash: string): Promise<void> {
    this.cancelCalls.push(hash);
    const inv = this.must(hash);
    if (inv.inFlight && inv.status !== "Received") inv.cancelledWhileUntaken = true;
    // At the LSP the invoice is cancelled at once. The guest's money comes back only when the host's side signs the removal.
    inv.status = "Cancelled";
  }

  async payForHost(hostId: string, _invoice: string, hash: string, amountCkb: number): Promise<boolean> {
    if (!this.oursHosts.has(hostId) || !this.hostOnline) return false;
    this.payCalls.push({ hostId, hash, amount: amountCkb });
    return true;
  }

  async payoutDelivered(_hostId: string, hash: string): Promise<boolean> {
    return this.delivered.has(hash);
  }

  async legExpiries(): Promise<number[]> {
    return [this.now() + 8 * 24 * 3_600_000, this.now() + 5 * 24 * 3_600_000];
  }

  async settleForHost(hostId: string, hash: string): Promise<boolean> {
    this.settleCalls.push(hash);
    if (!this.oursHosts.has(hostId) || !this.hostOnline) return false;
    this.hostSettles(hash);
    return true;
  }

  async cancelForHost(hostId: string, hash: string): Promise<boolean> {
    if (!this.oursHosts.has(hostId) || !this.hostOnline) return false;
    this.hostCancels(hash);
    return true;
  }

  private must(hash: string) {
    const inv = this.invoices.get(hash);
    if (!inv) throw new Error(`no invoice ${hash}`);
    return inv;
  }
}
