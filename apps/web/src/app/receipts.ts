// Release receipts: the engine signs every release. The wallet keeps each receipt, checked against the engine's published key,
// before it takes the money back, and keeps it for 30 days. If a released deposit is ever settled anyway, the receipt and the
// secret are the proof.
import { verifyNotice, type Notice } from "@showup/engine/src/browser.js";
import { api } from "./api.js";

const KEY = "showup-receipts";
export const KEEP_MS = 30 * 24 * 3600_000;

interface Saved {
  notice: Notice;
  savedAt: number;
}

function load(): Record<string, Saved> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, Saved>;
  } catch {
    return {};
  }
}

function store(all: Record<string, Saved>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* the wallet still works; it just cannot keep the receipt */
  }
}

let enginePublicKey: Promise<string> | undefined;
export const engineKey = (): Promise<string> => (enginePublicKey ??= api<{ publicKey: string }>("/.well-known/showup-engine.json").then((r) => r.publicKey));

/** Every release is receipted, whether it came from a check-in, the host, a cancel or an event cancelled. */
export const isRelease = (n: Pick<Notice, "outcome">): boolean => n.outcome.startsWith("released");

/** Keeps every release receipt in these notices whose signature checks out. Returns how many were kept and how many did not check out. */
export async function keepReceipts(notices: Notice[], now = Date.now()): Promise<{ kept: number; rejected: number }> {
  const key = await engineKey();
  const all = load();
  let kept = 0;
  let rejected = 0;
  for (const n of notices.filter(isRelease)) {
    if (!verifyNotice(n, key)) {
      rejected++;
      continue;
    }
    all[n.hash] = { notice: n, savedAt: now };
    kept++;
  }
  for (const [hash, s] of Object.entries(all)) if (now - s.savedAt > KEEP_MS) delete all[hash];
  store(all);
  return { kept, rejected };
}

export const savedReceipts = (): Notice[] => Object.values(load()).map((s) => s.notice);

export interface TakenDeposit {
  receipt: Notice;
  preimage: string;
}

/** What a wallet needs to ask the network about a released deposit. */
export interface PaymentLookup {
  status(hash: string): Promise<string | undefined>;
  secret(hash: string): Promise<string | null>;
  hashOf(secret: string): string;
}

/** Every released deposit whose payment shows as settled with a secret that fits: it was taken after it was released. */
export async function findTaken(lookup: PaymentLookup, receipts: Notice[] = savedReceipts()): Promise<TakenDeposit[]> {
  const taken: TakenDeposit[] = [];
  for (const receipt of receipts) {
    const status = await lookup.status(receipt.hash);
    if (status !== "Success" && status !== "Paid") continue;
    const preimage = await lookup.secret(receipt.hash);
    if (preimage && lookup.hashOf(preimage).toLowerCase() === receipt.hash.toLowerCase()) taken.push({ receipt, preimage });
  }
  return taken;
}

export async function publishProof(t: TakenDeposit): Promise<{ count: number }> {
  return api<{ count: number }>("/api/public/proofs", { receipt: t.receipt, preimage: t.preimage });
}
