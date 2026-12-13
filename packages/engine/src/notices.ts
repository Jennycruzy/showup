import { ed25519 } from "@noble/curves/ed25519";

export type NoticeKind = "released" | "checked_in";

export interface NoticeBody {
  /** The RSVP's id. */
  rsvp: string;
  /** The deposit's payment hash. */
  hash: string;
  kind: NoticeKind;
  /** The outcome words: released_checkin, released_cancel, ... */
  outcome: string;
  /** Unix milliseconds. */
  at: number;
}

export interface Notice extends NoticeBody {
  /** Hex of the engine's signature over the canonical text of the body. */
  sig: string;
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (text: string) => Uint8Array.from(text.replace(/^0x/, "").match(/../g) ?? [], (h) => parseInt(h, 16));

/** The exact bytes that are signed. Fixed order, no spaces, so any program can rebuild them. */
export function noticeText(body: NoticeBody): string {
  return JSON.stringify(["showup-notice-1", body.rsvp, body.hash, body.kind, body.outcome, body.at]);
}

export function newSigningKey(): { secretKey: string; publicKey: string } {
  const secret = ed25519.utils.randomPrivateKey();
  return { secretKey: hex(secret), publicKey: hex(ed25519.getPublicKey(secret)) };
}

export function publicKeyOf(secretKey: string): string {
  return hex(ed25519.getPublicKey(fromHex(secretKey)));
}

export function signNotice(body: NoticeBody, secretKey: string): Notice {
  return { ...body, sig: hex(ed25519.sign(new TextEncoder().encode(noticeText(body)), fromHex(secretKey))) };
}

/** True when the notice was signed by the engine key and has not been changed. */
export function verifyNotice(notice: Notice, publicKey: string): boolean {
  try {
    const { sig, ...body } = notice;
    return ed25519.verify(fromHex(sig), new TextEncoder().encode(noticeText(body)), fromHex(publicKey));
  } catch {
    return false;
  }
}
