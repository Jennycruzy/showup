// The small, plain pieces of the app that do not need a page: reading addresses, door links, money text, and keeping the wallet key safe.
import { passwordFromPin } from "@showup/wallet";

export type Route =
  | { page: "event"; event: string }
  | { page: "lock"; rsvp: string }
  | { page: "here"; event: string }
  | { page: "door"; event: string }
  | { page: "try" }
  | { page: "wallet" }
  | { page: "proof" }
  | { page: "real" }
  | { page: "lightning" }
  | { page: "record"; host: string }
  | { page: "hostnew" }
  | { page: "hostevent"; event: string }
  | { page: "rsvp"; rsvp: string }
  | { page: "home" };

export function parseRoute(path: string): Route {
  const parts = path.split("?")[0]!.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] === "try" || (parts[0] === "app" && parts[1] === "try")) return { page: "try" };
  if (parts[0] === "proof") return { page: "proof" };
  if (parts[0] === "real") return { page: "real" };
  if (parts[0] === "lightning") return { page: "lightning" };
  if (parts[0] === "h" && parts[1] && parts[2] === "record") return { page: "record", host: parts[1] };
  if (parts[0] === "e" && parts[1]) return { page: "event", event: parts[1] };
  if (parts[0] === "app" && parts[1] === "lock" && parts[2]) return { page: "lock", rsvp: parts[2] };
  if (parts[0] === "app" && parts[1] === "here" && parts[2]) return { page: "here", event: parts[2] };
  if (parts[0] === "app" && parts[1] === "wallet") return { page: "wallet" };
  if (parts[0] === "app" && parts[1] === "rsvp" && parts[2]) return { page: "rsvp", rsvp: parts[2] };
  if (parts[0] === "app" && parts[1] === "host" && parts[2] === "new") return { page: "hostnew" };
  if (parts[0] === "app" && parts[1] === "host" && parts[2] && parts[3] === "door") return { page: "door", event: parts[2] };
  if (parts[0] === "app" && parts[1] === "host" && parts[2] && !parts[3]) return { page: "hostevent", event: parts[2] };
  return { page: "home" };
}

export interface DoorPass {
  event: string;
  t: number;
  sig: string;
}

const toBase64Url = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64Url = (text: string) => new TextDecoder().decode(Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));

/** The address a phone camera opens when it scans the door screen. */
export function doorLink(origin: string, pass: DoorPass): string {
  return `${origin}/app/here/${encodeURIComponent(pass.event)}?p=${toBase64Url(JSON.stringify(pass))}`;
}

/** Reads a door pass from a pasted or scanned address (or just its code). Null when it is not one. */
export function passFromText(text: string): DoorPass | null {
  const raw = text.trim();
  const code = raw.includes("p=") ? (/(?:^|[?&])p=([A-Za-z0-9_-]+)/.exec(raw)?.[1] ?? "") : raw;
  try {
    const pass = JSON.parse(fromBase64Url(code)) as DoorPass;
    return typeof pass.event === "string" && Number.isInteger(pass.t) && /^[0-9a-f]{128}$/.test(pass.sig) ? pass : null;
  } catch {
    return null;
  }
}

/** Whole CKB with thousands separated: "300 CKB". Never a fraction on a money screen. */
export function ckb(amount: number): string {
  return `${Math.round(amount).toLocaleString("en-US")} CKB`;
}

export function clock(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** The plain words for each state a guest can see. */
export function stateWords(state: string, decision: string | null, refundWaiting: boolean): { title: string; body: string } {
  if (state === "locked" && decision?.startsWith("released")) {
    return refundWaiting
      ? { title: "Release decided", body: "Your deposit is on its way back. It arrives as soon as the host's wallet signs it off." }
      : { title: "Releasing", body: "Your deposit is being released. This takes a few seconds." };
  }
  if (state === "locked" && decision?.startsWith("claimed")) return { title: "Going to the host", body: "The grace time ended without a check-in, so the deposit is going to the host." };
  switch (state) {
    case "booked":
      return { title: "Spot held", body: "Lock your deposit to keep it." };
    case "waiting_lock":
      return { title: "Waiting for the lock window", body: "You can lock closer to the start." };
    case "locked":
      return { title: "Locked, not spent", body: "The deposit sits in your wallet's payment, not with the host. Check in at the door and it is released." };
    case "released_checkin":
      return { title: "Released", body: "You checked in. Your deposit is back in your wallet." };
    case "released_cancel":
      return { title: "Released", body: "Your deposit is back. Nothing was charged." };
    case "released_shop":
      return { title: "Released", body: "The host released your deposit." };
    case "claimed_noshow":
      return { title: "Paid to the host", body: "No check-in by the end of the grace time, so the deposit went to the host." };
    case "claimed_late_cancel":
      return { title: "Paid to the host", body: "You cancelled after the free-cancel time, so the deposit went to the host." };
    case "expired_unlocked":
      return { title: "Spot freed", body: "Nothing was charged." };
    case "timed_out":
      return { title: "Released", body: "The deposit passed its final deadline and was released." };
    default:
      return { title: "Checking…", body: "We could not read this deposit's state yet." };
  }
}

// ---- keeping the wallet key safe in this browser ----------------------------------------------------------------

const enc = new TextEncoder();
const hexBytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));
const hexOf = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

async function aesKey(pin: string, saltHex: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", hexBytes(passwordFromPin(pin, saltHex)), "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** The wallet's on-chain key, sealed with a key made from the PIN. */
export async function sealKey(secretHex: string, pin: string, saltHex: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(pin, saltHex), enc.encode(secretHex)));
  return `${hexOf(iv)}.${hexOf(body)}`;
}

/** The sealed key opened again; null when the PIN is not the one it was sealed with. */
export async function openKey(sealed: string, pin: string, saltHex: string): Promise<string | null> {
  const [iv, body] = sealed.split(".");
  if (!iv || !body) return null;
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: hexBytes(iv) }, await aesKey(pin, saltHex), hexBytes(body));
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

// ---- refund reminder ----------------------------------------------------------------------------------------------

const icsTime = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");

/**
 * A calendar entry for the refund: a released deposit comes back once the wallet signs, so the guest gets a nudge shortly after the
 * grace time ends, with the link that opens the wallet.
 */
export function refundReminder(input: { title: string; graceEnd: number; link: string; uid: string }): string {
  const at = input.graceEnd + 15 * 60_000;
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//SHOWUP//refund reminder//EN",
    "BEGIN:VEVENT",
    `UID:${input.uid}@showup`,
    `DTSTAMP:${icsTime(Date.now())}`,
    `DTSTART:${icsTime(at)}`,
    `DTEND:${icsTime(at + 15 * 60_000)}`,
    `SUMMARY:${icsText(`Finish your refund: ${input.title}`)}`,
    `DESCRIPTION:${icsText(`Open your wallet to take back any deposit that was released.\n${input.link}`)}`,
    `URL:${input.link}`,
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "DESCRIPTION:Finish your refund",
    "TRIGGER:PT0S",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

/** One payment in plain words. A deposit that was released shows as a payment that did not go through: its money never left. */
export function paymentLine(direction: string, status: string, amount: string): string {
  if (direction === "outgoing") {
    if (status === "Success") return `Paid ${amount}`;
    if (status === "Failed" || status === "Cancelled") return `${amount} not spent: back in your wallet`;
    if (status === "Inflight" || status === "Created") return `${amount} locked, not spent`;
    return `Sent ${amount}: ${status}`;
  }
  if (status === "Success" || status === "Received" || status === "Paid") return `Received ${amount}`;
  if (status === "Open") return `Ready to receive ${amount} (a share of no-show money, if any comes)`;
  if (status === "Cancelled" || status === "Expired" || status === "Failed") return `Not used: ${amount} that was never sent`;
  return `Received ${amount}: ${status}`;
}
