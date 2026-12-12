// Every state of a deposit, on the real test network, through the hosted engine and a wallet we run as host.
//   BASE_URL=https://... ADMIN_KEY=... NETWORK=testnet tsx src/states.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hex } from "fiber-lsp-sdk";
import { CKB, finishRefund } from "@showup/wallet";
import { fundWallet, network, sleep, withPeopleList, type Person } from "./lib.js";

const base = process.env.BASE_URL ?? "https://showup.38-49-216-59.sslip.io";
const admin = process.env.ADMIN_KEY ?? "";
if (!admin) throw new Error("set ADMIN_KEY");
const net = await network();
void fundWallet;

const api = async <T = Record<string, any>>(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T & { error?: string; message?: string }> => {
  const res = await fetch(`${base}${path}`, body === undefined ? { headers } : { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return (await res.json()) as never;
};
const adminHdr = { "x-admin-key": admin };
const out: Record<string, unknown>[] = [];
const say = (event: string, extra: Record<string, unknown> = {}) => {
  const row = { at: new Date().toISOString(), event, ...extra };
  out.push(row);
  console.log(JSON.stringify(row));
};
const until = async (what: string, fn: () => Promise<boolean>, ms = 300_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(1500);
  }
};

const GUESTS = ["checkin", "cancel", "arrived", "waive", "noshow", "latecancel", "nolock"] as const;
await withPeopleList(net, GUESTS.map((g) => `g-${g}`), async (people) => {
  const by = Object.fromEntries(GUESTS.map((g, i) => [g, people[i]!])) as Record<(typeof GUESTS)[number], Person>;
  const hostId = `ours-${Date.now().toString(36)}`;
  await api("/api/admin/ours/hosts", { id: hostId, name: "SHOWUP test host" }, adminHdr);
  const start = Date.now() + 14 * 60_000;
  const eventId = `ev-${hostId}`;
  const made = await api(`/api/admin/ours/hosts/${hostId}/events`, { id: eventId, title: "Test event", place: "Lagos", start, spots: 20, deposit: 10, graceMin: 2, freeCancelH: 0, lockCloseMin: 1, doorOpenMin: 14, label: "OURS" }, adminHdr);
  if (made.error) throw new Error(`the event was refused: ${made.message}`);
  say("event made", { eventId, label: made.label, startsInMin: 14 });

  const rsvps: Record<string, { id: string; hash: string }> = {};
  for (const g of GUESTS) {
    const r = await api(`/api/events/${eventId}/rsvp`, { guestRef: `g-${g}`, label: "OURS" });
    rsvps[g] = { id: r.id, hash: r.hash };
    say("booked", { guest: g, state: r.state });
  }
  const lock = async (g: (typeof GUESTS)[number]) => {
    const guest = by[g];
    let prep = await api(`/api/rsvps/${rsvps[g]!.id}/prepare`, {});
    // A host wallet we run is made the first time it is needed, which takes a few minutes: the answer is "still preparing".
    for (let i = 0; i < 200 && !prep.error && !prep.invoice; i++) {
      await sleep(3000);
      prep = await api(`/api/rsvps/${rsvps[g]!.id}/prepare`, {});
    }
    if (prep.error || !prep.invoice) throw new Error(`${g}: ${prep.message ?? "no invoice"}`);
    const t = Date.now();
    await guest.client.payInvoice({ channelId: guest.channelId, invoice: prep.invoice, maxFee: CKB });
    await until(`${g} locked`, async () => (await api(`/api/rsvps/${rsvps[g]!.id}/paid`, {})).state === "locked", 180_000);
    say("locked", { guest: g, ms: Date.now() - t });
  };
  // The first lock also makes the host's wallet (a new channel), which takes a few minutes. The others follow in order.
  for (const g of GUESTS.filter((x) => x !== "nolock")) await lock(g);
  say("booked and never locked, left alone", { guest: "nolock" });

  const after = async (ms: number) => sleep(Math.max(0, ms));
  const refundBack = async (g: (typeof GUESTS)[number], decidedAt: number) => {
    const p = (await by[g].client.listPayments()).find((x) => x.paymentHash === rsvps[g]!.hash);
    if (!p) return null;
    const t = Date.now();
    // The decision is made; the wallet takes the money back once the engine's notice is there and the host's wallet has signed.
    await finishRefund(by[g].client, rsvps[g]!.hash as Hex, { timeoutMs: 240_000 });
    return { ms_from_decision_to_money_back: Date.now() - decidedAt, wallet_step_ms: Date.now() - t };
  };
  const state = async (g: (typeof GUESTS)[number]) => (await api(`/api/rsvps/${rsvps[g]!.id}`)).state as string;
  const finalOf = async (g: (typeof GUESTS)[number], want: string) => {
    await until(`${g} ${want}`, async () => (await state(g)) === want, 120_000);
    say("state reached", { guest: g, state: want });
  };

  // 1. before the start: free cancel (released_cancel), arrived (released_shop), waive (released_shop)
  const t1 = Date.now();
  await api(`/api/rsvps/${rsvps.cancel!.id}/cancel`, {});
  await finalOf("cancel", "released_cancel");
  say("money back", { guest: "cancel", ...(await refundBack("cancel", t1)) });
  const t2 = Date.now();
  await api(`/api/ours/rsvps/${rsvps.arrived!.id}/arrived`, {});
  await finalOf("arrived", "released_shop");
  say("money back", { guest: "arrived", ...(await refundBack("arrived", t2)) });
  // waive is a host call; hosts we run sign it here with the admin path
  const waiveRes = await api(`/api/admin/ours/rsvps/${rsvps.waive!.id}/waive`, {}, adminHdr);
  say("waive", { result: waiveRes.state ?? waiveRes.error });
  await finalOf("waive", "released_shop");
  say("money back", { guest: "waive", ...(await refundBack("waive", Date.now())) });

  // 2. at the door
  await after(start - Date.now() + 5_000);
  const pass = await api<{ event: string; t: number; sig: string }>(`/api/ours/events/${eventId}/door`);
  const t3 = Date.now();
  const ci = await api(`/api/rsvps/${rsvps.checkin!.id}/checkin`, { pass });
  say("check in answered", { state: ci.state, decision: ci.decision, ms: Date.now() - t3 });
  await finalOf("checkin", "released_checkin");
  say("money back", { guest: "checkin", ...(await refundBack("checkin", t3)) });

  // 3. late cancel inside the grace time, then the no-show at its end
  const lc = await api(`/api/rsvps/${rsvps.latecancel!.id}/cancel`, {});
  say("late cancel answered", { decision: lc.decision });
  await finalOf("latecancel", "claimed_late_cancel");
  await after(start + 2 * 60_000 + 3_000 - Date.now());
  await finalOf("noshow", "claimed_noshow");
  const nolock = await state("nolock");
  say("never locked", { guest: "nolock", state: nolock });
  await until("nolock expired", async () => (await state("nolock")) === "expired_unlocked", 60_000).catch(() => undefined);
  say("state reached", { guest: "nolock", state: await state("nolock") });
});
const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "states-testnet.json"), JSON.stringify(out, null, 2));
process.exit(0);
