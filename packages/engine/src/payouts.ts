// No-show money goes to the people who came. These are the sums: how much is shared, how much each attendee gets,
// and which of the attendee's ready-made small invoices pay it. All amounts are whole CKB.

export type NoShowTo = "came" | "me" | "half";

export const NO_SHOW_CHOICES: readonly NoShowTo[] = ["came", "me", "half"];
export const DEFAULT_NO_SHOW_TO: NoShowTo = "half";

/** The small invoices an attendee's wallet makes ahead: up to this many of each size. */
export const PAYOUT_SIZES: readonly number[] = [125, 25, 5, 1];
export const PAYOUTS_PER_SIZE = 4;
/** The most one attendee's ready invoices can carry: four of each size. */
export const MAX_PAYOUT = PAYOUT_SIZES.reduce((sum, size) => sum + size * PAYOUTS_PER_SIZE, 0);

/** How much of the no-show money is shared among the people who came. The rest stays with the host. */
export function sharedAmount(pool: number, mode: NoShowTo): number {
  if (!Number.isInteger(pool) || pool < 0) throw new Error("the pool is a whole number of CKB");
  if (mode === "came") return pool;
  if (mode === "me") return 0;
  return Math.floor(pool / 2);
}

export interface Split {
  /** What each attendee gets. */
  each: number;
  /** What is shared in all (each times the number of attendees). */
  total: number;
  /** What the host keeps: the host's own part, plus any whole-CKB remainder of the sharing. */
  host: number;
}

export function splitNoShowMoney(pool: number, mode: NoShowTo, attendees: number): Split {
  const shared = attendees > 0 ? sharedAmount(pool, mode) : 0;
  const each = attendees > 0 ? Math.floor(shared / attendees) : 0;
  const total = each * attendees;
  return { each, total, host: pool - total };
}

export interface ReadyInvoice {
  id: string;
  amount: number;
}

export interface PayoutPlan {
  /** The invoices to pay, largest first. */
  invoices: ReadyInvoice[];
  /** What these invoices carry. */
  paid: number;
  /** What the attendee is still owed because the ready invoices cannot make up the amount. Zero when all is covered. */
  short: number;
}

/**
 * Picks the attendee's ready invoices for an amount: the largest sizes first, never one that overshoots.
 * When the invoices cannot make the exact amount, the plan pays as much as it can and says how much is short, never more than owed.
 */
export function planPayout(amount: number, ready: readonly ReadyInvoice[]): PayoutPlan {
  let left = amount;
  const chosen: ReadyInvoice[] = [];
  for (const invoice of [...ready].sort((a, b) => b.amount - a.amount || a.id.localeCompare(b.id))) {
    if (invoice.amount <= left) {
      chosen.push(invoice);
      left -= invoice.amount;
    }
  }
  return { invoices: chosen, paid: amount - left, short: left };
}
