import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha256";

// The show-up record. Each check-in gives the guest a "came" stamp signed by the engine. The stamp names the event only by a
// hidden tag: the hash of the event id and a random salt that stays in the guest's wallet. Public record rows hold tags, never
// a wallet key, so nobody can list the events one wallet went to. The guest shows the salt only to the host they RSVP with.

export interface StampBody {
  /** The host whose event it was. */
  host: string;
  /** Hash of the event id and the guest's salt. */
  tag: string;
  /** Unix seconds of the check-in. */
  came: number;
}

export interface Stamp extends StampBody {
  /** Hex of the engine's signature over the canonical text of the body. */
  sig: string;
}

/** What a guest's wallet shows to a host at RSVP: the stamp, plus the event id and salt that rebuild its tag. */
export interface ShownStamp extends Stamp {
  event: string;
  salt: string;
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (text: string) => Uint8Array.from(text.replace(/^0x/, "").match(/../g) ?? [], (h) => parseInt(h, 16));

export function eventTag(event: string, salt: string): string {
  return hex(sha256(new TextEncoder().encode(JSON.stringify(["showup-tag-1", event, salt]))));
}

export function newSalt(): string {
  return hex(ed25519.utils.randomPrivateKey().slice(0, 16));
}

/** The exact bytes that are signed. Fixed order, no spaces, so any program can rebuild them. */
export function stampText(body: StampBody): string {
  return JSON.stringify(["showup-stamp-1", body.host, body.tag, body.came]);
}

export function signStamp(body: StampBody, secretKey: string): Stamp {
  return { host: body.host, tag: body.tag, came: body.came, sig: hex(ed25519.sign(new TextEncoder().encode(stampText(body)), fromHex(secretKey))) };
}

export function verifyStamp(stamp: Stamp, publicKey: string): boolean {
  try {
    return ed25519.verify(fromHex(stamp.sig), new TextEncoder().encode(stampText(stamp)), fromHex(publicKey));
  } catch {
    return false;
  }
}

export interface EstablishedRule {
  /** Past events a host needs. */
  events: number;
  /** Guests who locked a real deposit, at each of those events. */
  guests: number;
  /** Days between the first and the last of those events. */
  days: number;
  /** Different established hosts a record needs. */
  hosts: number;
}

export const DEFAULT_RULE: EstablishedRule = { events: 3, guests: 5, days: 7, hosts: 2 };

/** One past event of a host: when it started, and how many guests locked a deposit. */
export interface PastEvent {
  start: number;
  locked: number;
}

/** A host counts when it has enough past events with enough locked guests, spread over enough days. */
export function isEstablished(past: readonly PastEvent[], now: number, rule: EstablishedRule = DEFAULT_RULE): boolean {
  const good = past.filter((e) => e.start < now && e.locked >= rule.guests).map((e) => e.start);
  if (good.length < rule.events) return false;
  return Math.max(...good) - Math.min(...good) >= rule.days * 86_400_000;
}

export type StampRefusal = "repeat" | "bad_signature" | "tag_mismatch" | "own_host" | "not_found" | "not_established";

export interface RecordCheck {
  /** True when the stamps that counted come from enough different established hosts. */
  ok: boolean;
  /** Stamps that counted. */
  came: number;
  /** Different established hosts among them. */
  hosts: number;
  refused: StampRefusal[];
}

/**
 * Checks the stamps a guest shows when booking with `forHost`. `found` says whether the tag is in that host's record as a
 * check-in at that event; `established` says whether that host counts. Only counts and reasons come back, never which events.
 */
export function checkRecord(
  stamps: readonly ShownStamp[],
  forHost: string,
  engineKey: string,
  found: (host: string, event: string, tag: string) => boolean,
  established: (host: string) => boolean,
  rule: EstablishedRule = DEFAULT_RULE,
): RecordCheck {
  const refused: StampRefusal[] = [];
  const seen = new Set<string>();
  const hosts = new Set<string>();
  let came = 0;
  for (const s of stamps) {
    let why: StampRefusal | null = null;
    if (seen.has(s.tag)) why = "repeat";
    else if (!verifyStamp(s, engineKey)) why = "bad_signature";
    else if (eventTag(s.event, s.salt) !== s.tag) why = "tag_mismatch";
    else if (s.host === forHost) why = "own_host";
    else if (!found(s.host, s.event, s.tag)) why = "not_found";
    else if (!established(s.host)) why = "not_established";
    seen.add(s.tag);
    if (why) refused.push(why);
    else {
      came++;
      hosts.add(s.host);
    }
  }
  return { ok: hosts.size >= rule.hosts, came, hosts: hosts.size, refused };
}
