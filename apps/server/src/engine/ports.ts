/** What the engine needs from the network. Real in production, replaced in tests. */
export type InvoiceStatus = "Open" | "Received" | "Paid" | "Cancelled" | "Expired" | "Unknown";

export interface InvoiceState {
  status: InvoiceStatus;
  /** The guest's money has reached our service for this hash and is on its way to the host's wallet. */
  transferInFlight: boolean;
}

export interface NodePorts {
  invoiceState(hash: string): Promise<InvoiceState>;
  /** Cancels the invoice at the LSP with the host's access token. Only called when it is safe, see `safeCancel`. */
  cancelInvoice(hash: string): Promise<void>;
  /** Expiry of every leg of the held transfer (guest to LSP and LSP to host), read back from the nodes. */
  legExpiries(hash: string): Promise<number[]>;
  /**
   * Hands the secret to a host wallet that we run, which settles the invoice. Returns false when the host's wallet is
   * not one we run; the engine then leaves a task for the host's own wallet.
   */
  settleForHost(hostId: string, hash: string, secret: string): Promise<boolean>;
  /** Same for cancelling at the host's side, for hosts whose wallet we run. */
  cancelForHost(hostId: string, hash: string): Promise<boolean>;
  /** Pays one attendee's ready invoice from the host's wallet, for hosts whose wallet we run. False when the wallet is not one we run. */
  payForHost?(hostId: string, invoice: string, hash: string, amountCkb: number): Promise<boolean>;
  /** Has the attendee's wallet taken this payment? Only for hosts whose wallet we run. */
  payoutDelivered?(hostId: string, hash: string): Promise<boolean>;
}

export type Release = "cancelled" | "waiting_for_host";

/**
 * The one rule about cancelling: never while the host's side has an untaken incoming transfer for that hash.
 * The host's wallet refuses a transfer for an invoice that is already cancelled and stops, so the host's wallet must
 * take the transfer first and cancel after it.
 *
 * "cancelled" means the invoice is cancelled and no transfer is left on its way: the guest's money is free.
 * "waiting_for_host" means the guest's money is still on its way back, or not yet safe to cancel: it comes back when
 * the host's wallet signs the removal, or by the time the transfer times out.
 */
export async function safeCancel(ports: NodePorts, hash: string): Promise<Release> {
  const before = await ports.invoiceState(hash);
  const gone = (s: InvoiceState) => (s.status === "Cancelled" || s.status === "Expired") && !s.transferInFlight;
  if (gone(before)) return "cancelled";
  if (before.status === "Cancelled" || before.status === "Expired") return "waiting_for_host";
  if (before.transferInFlight && before.status !== "Received") return "waiting_for_host";
  await ports.cancelInvoice(hash);
  return gone(await ports.invoiceState(hash)) ? "cancelled" : "waiting_for_host";
}
