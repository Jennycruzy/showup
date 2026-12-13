// Webhooks: a host (or a booking system the host uses) can ask to be told, with a signed message, every time one of its deposits changes
// state. The message is signed with the same key as the release receipts, so one published key checks both.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { signWebhook } from "@showup/engine";
import type { RsvpRow, Store } from "./engine/store.js";

/** An address we are willing to send to: https, a real name, and nothing on a private or local network. */
export async function safeUrl(text: string, resolve: (host: string) => Promise<string[]> = async (h) => (await lookup(h, { all: true })).map((a) => a.address)): Promise<URL | null> {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return null;
  const addresses = isIP(host) ? [host] : await resolve(host).catch(() => []);
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) return null;
  return url;
}

export function isPrivateAddress(ip: string): boolean {
  const v4 = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const lower = ip.toLowerCase();
  return lower === "::1" || lower === "::" || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80") || lower.startsWith("::ffff:127.") || lower.startsWith("::ffff:10.") || lower.startsWith("::ffff:192.168.");
}

export interface WebhookOptions {
  signKey: string;
  fetcher?: typeof fetch;
  resolve?: (host: string) => Promise<string[]>;
  now?: () => number;
  /** Milliseconds to wait before attempts 2 and 3. */
  backoffMs?: number[];
}

export class Webhooks {
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;

  constructor(
    private readonly store: Store,
    private readonly o: WebhookOptions,
  ) {
    this.fetcher = o.fetcher ?? fetch;
    this.now = o.now ?? Date.now;
  }

  /** Starts listening to the store: every move of a deposit of a host with a webhook is sent. */
  attach(): void {
    const previous = this.store.onMove;
    this.store.onMove = (rsvp, from) => {
      previous?.(rsvp, from);
      void this.send(rsvp, from).catch(() => undefined);
    };
  }

  async send(rsvp: RsvpRow, from: string): Promise<void> {
    const event = this.store.event(rsvp.event);
    const url = event ? this.store.webhookOf(event.host) : null;
    if (!event || !url) return;
    const safe = await safeUrl(url, this.o.resolve);
    if (!safe) return void this.log(event.host, rsvp, "refused: not a public https address", 0, url);
    const body = JSON.stringify({ type: "rsvp.state", rsvp: rsvp.id, event: event.id, host: event.host, label: rsvp.label, from, state: rsvp.state, decision: rsvp.pending_to, at: this.now(), network: "CKB testnet" });
    const delays = [0, ...(this.o.backoffMs ?? [1000, 5000])];
    let status = "no answer";
    let attempts = 0;
    for (const wait of delays) {
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      attempts++;
      const timestamp = String(this.now());
      try {
        const res = await this.fetcher(safe, {
          method: "POST",
          redirect: "error",
          headers: { "content-type": "application/json", "x-showup-timestamp": timestamp, "x-showup-signature": signWebhook(timestamp, body, this.o.signKey) },
          body,
          signal: AbortSignal.timeout(5000),
        });
        status = String(res.status);
        if (res.ok) break;
      } catch (error) {
        status = `error: ${String((error as Error).message ?? error).slice(0, 60)}`;
      }
    }
    this.log(event.host, rsvp, status, attempts, url);
  }

  private log(host: string, rsvp: RsvpRow, status: string, attempts: number, url: string): void {
    this.store.db.prepare("insert into webhook_log (host, rsvp, state, url, status, attempts, at) values (?,?,?,?,?,?,?)").run(host, rsvp.id, rsvp.state, url, status, attempts, this.now());
  }
}
