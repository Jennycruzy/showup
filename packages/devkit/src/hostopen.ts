// A host that is not one we run: its wallet is closed when the guest cancels early, then it opens and processes its tasks.
// How long from the host opening to the guest having the money back?   (test network)
//   BASE_URL=... NETWORK=testnet tsx src/hostopen.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeHostAuth, newSigningKey } from "@showup/engine";
import type { Hex } from "fiber-lsp-sdk";
import { CKB, finishRefund, processHostTasks, rpcCall, type HostTask, type HostWallet } from "@showup/wallet";
import { network, sleep, withPeopleList, type Person } from "./lib.js";

const base = process.env.BASE_URL ?? "https://showup.38-49-216-59.sslip.io";
const net = await network();
const door = newSigningKey();
const hostId = `real-${Date.now().toString(36)}`;
const api = async (path: string, body?: unknown, auth = false) => {
  const headers: Record<string, string> = auth ? { "x-host-auth": makeHostAuth(hostId, Date.now(), door.secretKey) } : {};
  const res = await fetch(`${base}${path}`, body === undefined ? { headers } : { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return (await res.json()) as Record<string, any>;
};
const out: Record<string, unknown> = {};

function walletOf(host: Person): HostWallet {
  return {
    createInvoice: async (hash, amount, delta) => (await host.client.createInvoice({ channelId: host.channelId, amount: BigInt(amount) * CKB, paymentHash: hash as Hex, expirySeconds: 3600 * 24 * 6, finalTlcExpiryDeltaMs: delta })).invoice,
    state: async (hash) => {
      const p = await host.client.getPayment({ paymentHash: hash as Hex, direction: "incoming" });
      if (!p) return "not_yet";
      if (p.status === "Received") return "taken";
      return p.status === "Open" ? "not_yet" : "gone";
    },
    settle: async (hash, secret) => void (await host.client.settleInvoice({ paymentHash: hash as Hex, preimage: secret as Hex })),
    cancel: async (hash) => {
      // The engine may already have cancelled it at the node; the wallet's own step is to approve the removal.
      await rpcCall(net.lspRpcUrl, "cancel_invoice", { payment_hash: hash }, host.token).catch(() => undefined);
      await host.client.getPayment({ paymentHash: hash as Hex, direction: "incoming" }).catch(() => undefined);
    },
  };
}
const tasksApi = {
  tasks: async () => ((await api(`/api/hosts/${hostId}/tasks`, undefined, true)).tasks ?? []) as HostTask[],
  done: async (rsvp: string, kind: HostTask["kind"], invoice?: string) => void (await api(`/api/hosts/${hostId}/tasks/done`, { rsvp, kind, invoice }, true)),
};

await withPeopleList(net, ["ho-guest", "ho-host"], async ([guest, host]) => {
  const g = guest!;
  const h = host!;
  const made = await api("/api/hosts", { id: hostId, name: "A real host", doorPub: door.publicKey });
  if (made.error) throw new Error(String(made.message));
  const ev = await api(`/api/hosts/${hostId}/events`, { id: `ev-${hostId}`, title: "Early cancel", start: Date.now() + 6 * 3600_000, spots: 5, deposit: 10, graceMin: 30, freeCancelH: 1 }, true);
  if (ev.error) throw new Error(String(ev.message));
  await api(`/api/hosts/${hostId}/wallet`, { token: h.token }, true);
  const r = await api(`/api/events/${ev.id}/rsvp`, { guestRef: "ho-guest", label: "OURS" });
  await api(`/api/rsvps/${r.id}/prepare`, {});
  const w = walletOf(h);
  await processHostTasks(tasksApi, w); // the host's wallet is open: it makes the invoice
  const prep = await api(`/api/rsvps/${r.id}/prepare`, {});
  if (!prep.invoice) throw new Error("the host's wallet did not make the invoice");
  await g.client.payInvoice({ channelId: g.channelId, invoice: prep.invoice, maxFee: CKB });
  for (let i = 0; i < 60 && (await api(`/api/rsvps/${r.id}/paid`, {})).state !== "locked"; i++) await sleep(1500);
  out.locked = (await api(`/api/rsvps/${r.id}`)).state;
  console.log("locked; the host's wallet closes");
  await h.lsp.cleanup(h.tenantId);
  const cancelled = Date.now();
  const res = await api(`/api/rsvps/${r.id}/cancel`, {});
  out.after_cancel = { state: res.state, decision: res.decision, refundWaiting: res.refundWaiting, refundBy: res.refundBy };
  console.log(JSON.stringify(out.after_cancel));
  await sleep(20_000);
  const stillWaiting = await api(`/api/rsvps/${r.id}`);
  out.after_20_s_closed = { state: stillWaiting.state, refundWaiting: stillWaiting.refundWaiting };
  const publicPage = await api(`/api/hosts/${hostId}/public`);
  out.public_page = publicPage.sentence;
  console.log(publicPage.sentence);
  // The host's wallet opens: it processes its tasks at once.
  const opened = Date.now();
  h.client = h.lsp.createClient(h.tenantId);
  let report = await processHostTasks(tasksApi, w);
  for (let i = 0; i < 40 && report.cancels === 0; i++) {
    await sleep(500);
    report = await processHostTasks(tasksApi, w);
  }
  out.host_round = report;
  await finishRefund(g.client, r.hash as Hex, { timeoutMs: 120_000, intervalMs: 200 });
  out.host_open_to_money_back_ms = Date.now() - opened;
  out.cancel_to_money_back_ms = Date.now() - cancelled;
  for (let i = 0; i < 40 && (await api(`/api/rsvps/${r.id}`)).state !== "released_cancel"; i++) await sleep(500);
  out.final_state = (await api(`/api/rsvps/${r.id}`)).state;
  console.log(JSON.stringify(out));
});
const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "hostopen-testnet.json"), JSON.stringify(out, null, 2));
if (out.final_state !== "released_cancel") process.exit(1);
process.exit(0);
