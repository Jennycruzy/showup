import { describe, expect, it, vi } from "vitest";
import type { Hex, ParsedInvoice, PaymentInfo } from "fiber-lsp-sdk";
import { WalletError, assertOneHop, finishRefund, finishRefunds, lockDeposit, safely } from "./session.js";

const lsp = "02" + "aa".repeat(32);
const hash = `0x${"11".repeat(32)}` as Hex;
const channelId = `0x${"22".repeat(32)}` as Hex;
const parsed = (hint: string | null, signed = true) => ({ trampolineHint: hint, signed }) as ParsedInvoice;
const info = (complete: boolean) => ({ complete, status: complete ? "Failed" : "Inflight" }) as PaymentInfo;

describe("one hop only", () => {
  it("accepts an invoice routed through our service", () => {
    expect(() => assertOneHop(parsed(lsp), lsp)).not.toThrow();
  });
  it("refuses another node, no hint, or an unsigned invoice", () => {
    for (const p of [parsed("03" + "bb".repeat(32)), parsed(null), parsed(lsp, false)]) {
      expect(() => assertOneHop(p, lsp)).toThrow(WalletError);
    }
    try {
      assertOneHop(parsed(null), lsp);
    } catch (e) {
      expect((e as WalletError).code).toBe("ROUTE_REFUSED");
    }
  });
});

describe("locking a deposit", () => {
  const options = { channelId, invoice: "inv", maxFee: 1n, lspPublicKey: lsp };

  it("sends nothing when the route is refused", async () => {
    const payInvoice = vi.fn();
    await expect(lockDeposit({ parseInvoice: () => parsed("03" + "cc".repeat(32)), payInvoice } as never, options)).rejects.toMatchObject({ code: "ROUTE_REFUSED" });
    expect(payInvoice).not.toHaveBeenCalled();
  });

  it("returns the payment when it goes through", async () => {
    const payInvoice = vi.fn(async () => info(false));
    expect((await lockDeposit({ parseInvoice: () => parsed(lsp), payInvoice } as never, options)).status).toBe("Inflight");
  });

  it("turns library errors into plain codes", async () => {
    const make = (error: unknown) => ({ parseInvoice: () => parsed(lsp), payInvoice: async () => Promise.reject(error) }) as never;
    await expect(lockDeposit(make(Object.assign(new Error("x"), { code: "NOT_READY" })), options)).rejects.toMatchObject({ code: "NOT_READY" });
    await expect(lockDeposit(make(new Error("no path found")), options)).rejects.toMatchObject({ code: "NO_ROUTE" });
    await expect(lockDeposit(make(new Error("boom")), options)).rejects.toMatchObject({ code: "LOCK_FAILED" });
  });
});

describe("taking a refund back", () => {
  it("repeats until the record is finished", async () => {
    const answers = [info(false), info(false), info(true)];
    const approveRefund = vi.fn(async () => answers.shift()!);
    const done = await finishRefund({ approveRefund }, hash, { sleep: async () => {} });
    expect(done.complete).toBe(true);
    expect(approveRefund).toHaveBeenCalledTimes(3);
  });

  it("says the deposit was taken when the payment finished as paid", async () => {
    const paid = { ...info(true), status: "Success" };
    await expect(finishRefund({ approveRefund: async () => paid }, hash, { sleep: async () => {} })).rejects.toMatchObject({ code: "TAKEN_AFTER_RELEASE" });
    await expect(finishRefunds({ approveRefunds: async () => [info(true), paid] }, [hash, hash], { sleep: async () => {} })).rejects.toMatchObject({ code: "TAKEN_AFTER_RELEASE" });
  });

  it("says the refund is pending when it takes too long", async () => {
    let t = 0;
    await expect(finishRefund({ approveRefund: async () => info(false) }, hash, { timeoutMs: 100, sleep: async () => void (t += 60), now: () => t })).rejects.toMatchObject({ code: "REFUND_PENDING" });
  });
});

describe("taking several refunds back", () => {
  it("repeats until every record is finished", async () => {
    const rounds = [[info(false), info(true)], [info(true), info(true)]];
    const approveRefunds = vi.fn(async () => rounds.shift()!);
    const done = await finishRefunds({ approveRefunds }, [hash, hash], { sleep: async () => {} });
    expect(done.every((d) => d.complete)).toBe(true);
    expect(approveRefunds).toHaveBeenCalledTimes(2);
  });
});

describe("safe reads", () => {
  it("gives the fallback instead of crashing", async () => {
    expect(await safely(async () => Promise.reject(new Error("verification")), [])).toEqual([]);
    expect(await safely(async () => [1], [])).toEqual([1]);
  });
});
