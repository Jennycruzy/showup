import { ed25519 } from "@noble/curves/ed25519";

/** The code on the host's screen changes this often. */
export const DOOR_STEP_MS = 30_000;
/** A code older than this is refused. */
export const DOOR_MAX_AGE_MS = 60_000;
/** A code from the future by more than this (a clock that is a little fast) is refused. */
export const DOOR_MAX_FUTURE_MS = 5_000;

export interface DoorPass {
  event: string;
  /** Unix milliseconds, a multiple of the step. */
  t: number;
  /** Hex of the host's signature. */
  sig: string;
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (text: string) => Uint8Array.from(text.replace(/^0x/, "").match(/../g) ?? [], (h) => parseInt(h, 16));
const text = (pass: Pick<DoorPass, "event" | "t">) => new TextEncoder().encode(JSON.stringify(["showup-door-1", pass.event, pass.t]));

/** The host's browser makes the code with the host's own door key. The key never goes to our server. */
export function makeDoorPass(event: string, now: number, secretKey: string): DoorPass {
  const t = Math.floor(now / DOOR_STEP_MS) * DOOR_STEP_MS;
  return { event, t, sig: hex(ed25519.sign(text({ event, t }), fromHex(secretKey))) };
}

export type DoorCheck = "ok" | "old" | "future" | "wrong_event" | "bad_signature";

/** Checks a pass against the host's door public key, the event and the clock. */
export function checkDoorPass(pass: DoorPass, event: string, doorPublicKey: string, now: number): DoorCheck {
  if (pass.event !== event) return "wrong_event";
  let valid = false;
  try {
    valid = ed25519.verify(fromHex(pass.sig), text(pass), fromHex(doorPublicKey));
  } catch {
    valid = false;
  }
  if (!valid) return "bad_signature";
  if (pass.t - now > DOOR_MAX_FUTURE_MS) return "future";
  if (now - pass.t > DOOR_MAX_AGE_MS) return "old";
  return "ok";
}

/** True when the pass was truly signed by the host's door key, whatever its age. Used to judge a deposit taken after a check-in. */
export function isGenuinePass(pass: DoorPass, doorPublicKey: string): boolean {
  try {
    return ed25519.verify(fromHex(pass.sig), text(pass), fromHex(doorPublicKey));
  } catch {
    return false;
  }
}

export interface ArrivedMark {
  event: string;
  rsvp: string;
  at: number;
  sig: string;
}

const markText = (m: Pick<ArrivedMark, "event" | "rsvp" | "at">) => new TextEncoder().encode(JSON.stringify(["showup-arrived-1", m.event, m.rsvp, m.at]));

/** The host taps "Arrived" for a guest; the host's browser signs it with the door key. */
export function makeArrivedMark(event: string, rsvp: string, at: number, secretKey: string): ArrivedMark {
  return { event, rsvp, at, sig: hex(ed25519.sign(markText({ event, rsvp, at }), fromHex(secretKey))) };
}

export function checkArrivedMark(mark: ArrivedMark, event: string, rsvp: string, doorPublicKey: string, now: number): boolean {
  if (mark.event !== event || mark.rsvp !== rsvp) return false;
  if (Math.abs(now - mark.at) > DOOR_MAX_AGE_MS) return false;
  try {
    return ed25519.verify(fromHex(mark.sig), markText(mark), fromHex(doorPublicKey));
  } catch {
    return false;
  }
}

/** How a host's wallet proves it is the host when it asks for or finishes its tasks: a fresh signature with the door key. */
export function makeHostAuth(host: string, now: number, secretKey: string): string {
  const sig = hex(ed25519.sign(new TextEncoder().encode(JSON.stringify(["showup-host-auth-1", host, now])), fromHex(secretKey)));
  return `${now}.${sig}`;
}

export function checkHostAuth(header: string | undefined, host: string, doorPublicKey: string, now: number): boolean {
  const match = /^(\d{10,16})\.([0-9a-f]{128})$/.exec(header ?? "");
  if (!match) return false;
  const at = Number(match[1]);
  if (Math.abs(now - at) > DOOR_MAX_AGE_MS) return false;
  try {
    return ed25519.verify(fromHex(match[2]!), new TextEncoder().encode(JSON.stringify(["showup-host-auth-1", host, at])), fromHex(doorPublicKey));
  } catch {
    return false;
  }
}
