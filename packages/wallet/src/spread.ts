/**
 * A host's deposits are spread over a small set of receiving wallets, a new one every `perWallet` deposits (8 by default).
 * To everyone else they are one host. This keeps each wallet's history short and each channel well under its lock limit.
 */
/** Eight keeps a lock on the test network at or under 4 s (evidence/wallet-growth.json). */
export const DEPOSITS_PER_WALLET = 8;

export interface ReceivingWallet {
  /** Position in the host's list, starting at 0. */
  index: number;
  deposits: number;
}

/** Which receiving wallet takes the next deposit: the first with room, else a new one. */
export function nextReceivingWallet(wallets: readonly ReceivingWallet[], perWallet = DEPOSITS_PER_WALLET): { index: number; isNew: boolean } {
  if (perWallet < 1) throw new Error("a wallet must take at least one deposit");
  const open = [...wallets].sort((a, b) => a.index - b.index).find((w) => w.deposits < perWallet);
  if (open) return { index: open.index, isNew: false };
  return { index: wallets.length === 0 ? 0 : Math.max(...wallets.map((w) => w.index)) + 1, isNew: true };
}

export interface Payout {
  guest: string;
  amount: bigint;
}

export interface Spendable {
  wallet: number;
  amount: bigint;
}

export interface PayoutStep {
  wallet: number;
  guest: string;
  amount: bigint;
}

/**
 * Pays every guest from the receiving wallets that hold the money, never more than a wallet holds.
 * A payout that no single wallet can cover is cut into pieces across wallets; the pieces add up to the full amount.
 * Returns null when the wallets together cannot cover everything, so nothing is half paid.
 */
export function splitPayouts(payouts: readonly Payout[], wallets: readonly Spendable[]): PayoutStep[] | null {
  const left = wallets.map((w) => ({ ...w })).sort((a, b) => (a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : a.wallet - b.wallet));
  const total = left.reduce((sum, w) => sum + w.amount, 0n);
  if (payouts.reduce((sum, p) => sum + p.amount, 0n) > total) return null;
  const steps: PayoutStep[] = [];
  for (const payout of payouts) {
    let owed = payout.amount;
    for (const w of left) {
      if (owed === 0n) break;
      if (w.amount === 0n) continue;
      const part = w.amount < owed ? w.amount : owed;
      w.amount -= part;
      owed -= part;
      steps.push({ wallet: w.wallet, guest: payout.guest, amount: part });
    }
  }
  return steps;
}
