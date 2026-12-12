import { scrypt } from "@noble/hashes/scrypt.js";

const encoder = new TextEncoder();
const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** Where the wallet keeps the small, non-secret facts it needs to unlock: which way, and the salt. */
export interface KeyValueStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export type UnlockKind = "pin" | "passkey";

export interface UnlockMeta {
  kind: UnlockKind;
  /** Hex. Random per wallet. Not secret. */
  salt: string;
}

const META_KEY = "showup-unlock";

/** The storage password a short PIN stands for. Slow on purpose; a 6 digit PIN still has only a million possibilities. */
export function passwordFromPin(pin: string, saltHex: string, cost = 2 ** 15): string {
  if (!/^\d{6}$/.test(pin)) throw new Error("A PIN is six digits.");
  const salt = Uint8Array.from(saltHex.match(/../g) ?? [], (h) => parseInt(h, 16));
  return toHex(scrypt(encoder.encode(pin), salt, { N: cost, r: 8, p: 1, dkLen: 32 }));
}

/** The storage password a passkey's secret stands for (the passkey extension gives 32 bytes). */
export function passwordFromPasskey(secret: ArrayBuffer | Uint8Array): string {
  const bytes = secret instanceof Uint8Array ? secret : new Uint8Array(secret);
  if (bytes.length !== 32) throw new Error("The passkey gave an unexpected secret.");
  return toHex(bytes);
}

export function newSalt(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(16)));
}

export function readMeta(store: KeyValueStore): UnlockMeta | null {
  const raw = store.get(META_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as UnlockMeta;
    return (parsed.kind === "pin" || parsed.kind === "passkey") && /^[0-9a-f]{32}$/.test(parsed.salt) ? parsed : null;
  } catch {
    return null;
  }
}

export function writeMeta(store: KeyValueStore, meta: UnlockMeta): void {
  store.set(META_KEY, JSON.stringify(meta));
}
