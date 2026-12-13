import { describe, expect, it } from "vitest";
import { processHostTasks, type HostTask, type PayoutTask, type HostTaskApi, type HostWallet, type TakenState } from "./hosttasks.js";

function harness(tasks: HostTask[], states: Record<string, TakenState> = {}) {
  const calls: string[] = [];
  const api: HostTaskApi = {
    tasks: async () => tasks,
    done: async (rsvp, kind, invoice) => void calls.push(`done:${kind}:${rsvp}${invoice ? `:${invoice}` : ""}`),
  };
  const wallet: HostWallet = {
    createInvoice: async (hash) => (calls.push(`invoice:${hash}`), `inv-${hash}`),
    state: async (hash) => states[hash] ?? "taken",
    settle: async (hash, secret) => void calls.push(`settle:${hash}:${secret}`),
    cancel: async (hash) => void calls.push(`cancel:${hash}`),
  };
  return { calls, api, wallet };
}
const t = (kind: HostTask["kind"], n: string): HostTask => (kind === "settle" ? { rsvp: n, kind, hash: `h${n}`, secret: `s${n}`, since: 1 } : kind === "cancel" ? { rsvp: n, kind, hash: `h${n}`, since: 1 } : { rsvp: n, kind, hash: `h${n}`, amount: 5, finalExpiryDeltaMs: 1000, since: 1 });

describe("the host wallet's round", () => {
  it("makes invoices first, then settles, then cancels", async () => {
    const h = harness([t("cancel", "1"), t("settle", "2"), t("invoice", "3")]);
    const r = await processHostTasks(h.api, h.wallet);
    expect(r).toMatchObject({ invoices: 1, settles: 1, cancels: 1, waiting: [] });
    expect(h.calls.map((c) => c.split(":")[0])).toEqual(["invoice", "done", "settle", "done", "cancel", "done"]);
  });

  it("hands the invoice back to the engine", async () => {
    const h = harness([t("invoice", "1")]);
    await processHostTasks(h.api, h.wallet);
    expect(h.calls).toContain("done:invoice:1:inv-h1");
  });

  it("never cancels or settles before it has taken the guest's transfer", async () => {
    const h = harness([t("cancel", "1"), t("settle", "2")], { h1: "not_yet", h2: "not_yet" });
    const r = await processHostTasks(h.api, h.wallet);
    expect(h.calls).toEqual([]);
    expect(r.waiting.map((w) => w.kind).sort()).toEqual(["cancel", "settle"]);
    expect(r.waiting[0]!.why).toMatch(/not reached/);
  });

  it("closes a task whose deposit is already gone without touching the network", async () => {
    const h = harness([t("cancel", "1")], { h1: "gone" });
    const r = await processHostTasks(h.api, h.wallet);
    expect(h.calls).toEqual(["done:cancel:1"]);
    expect(r.cancels).toBe(1);
  });

  it("keeps going when one task fails and reports why", async () => {
    const h = harness([t("cancel", "1"), t("cancel", "2")]);
    h.wallet.cancel = async (hash) => {
      if (hash === "h1") throw new Error("node did not answer");
      h.calls.push(`cancel:${hash}`);
    };
    const r = await processHostTasks(h.api, h.wallet);
    expect(r.cancels).toBe(1);
    expect(r.waiting).toEqual([{ rsvp: "1", kind: "cancel", why: "node did not answer" }]);
  });

  it("does nothing when there is nothing to do", async () => {
    const h = harness([]);
    expect(await processHostTasks(h.api, h.wallet)).toEqual({ invoices: 0, cancels: 0, settles: 0, payouts: 0, waiting: [] });
  });
});

describe("paying attendees their share", () => {
  const payout = (id: number): PayoutTask => ({ id, rsvp: `r${id}`, amount: 5, invoice: `inv${id}`, hash: `0x${id}` });

  it("pays each ready invoice after the deposits are dealt with, and says each is sent", async () => {
    const h = harness([t("settle", "1")]);
    const paid: string[] = [];
    h.wallet.pay = async (invoice, amount) => void paid.push(`${invoice}:${amount}`);
    h.api.payouts = async () => [payout(1), payout(2)];
    h.api.payoutDone = async (id) => void h.calls.push(`sent:${id}`);
    const r = await processHostTasks(h.api, h.wallet);
    expect(r.payouts).toBe(2);
    expect(paid).toEqual(["inv1:5", "inv2:5"]);
    expect(h.calls.map((c) => c.split(":")[0])).toEqual(["settle", "done", "sent", "sent"]);
  });

  it("leaves a payment for the next round when the wallet refuses it, and goes on", async () => {
    const h = harness([]);
    h.wallet.pay = async (invoice) => {
      if (invoice === "inv1") throw new Error("this invoice asks for a different amount");
    };
    h.api.payouts = async () => [payout(1), payout(2)];
    h.api.payoutDone = async (id) => void h.calls.push(`sent:${id}`);
    const r = await processHostTasks(h.api, h.wallet);
    expect(r.payouts).toBe(1);
    expect(r.waiting).toEqual([{ rsvp: "r1", kind: "payout", why: "this invoice asks for a different amount" }]);
    expect(h.calls).toEqual(["sent:2"]);
  });

  it("does nothing about payouts when the wallet cannot pay", async () => {
    const h = harness([]);
    h.api.payouts = async () => [payout(1)];
    h.api.payoutDone = async () => undefined;
    expect((await processHostTasks(h.api, h.wallet)).payouts).toBe(0);
  });
});
