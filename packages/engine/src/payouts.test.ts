import { describe, expect, it } from "vitest";
import { MAX_PAYOUT, PAYOUTS_PER_SIZE, PAYOUT_SIZES, planPayout, sharedAmount, splitNoShowMoney, type ReadyInvoice } from "./payouts.js";

const stock = (): ReadyInvoice[] => PAYOUT_SIZES.flatMap((size) => Array.from({ length: PAYOUTS_PER_SIZE }, (_, i) => ({ id: `${size}-${i}`, amount: size })));

describe("how much is shared", () => {
  it("is all, none or half of the no-show money", () => {
    expect(sharedAmount(40, "came")).toBe(40);
    expect(sharedAmount(40, "me")).toBe(0);
    expect(sharedAmount(40, "half")).toBe(20);
    expect(sharedAmount(41, "half")).toBe(20);
  });
  it("refuses a pool that is not a whole number", () => {
    expect(() => sharedAmount(1.5, "half")).toThrow();
    expect(() => sharedAmount(-1, "half")).toThrow();
  });
});

describe("what each attendee gets", () => {
  it("is the same for everyone, and the host keeps the rest", () => {
    expect(splitNoShowMoney(40, "half", 4)).toEqual({ each: 5, total: 20, host: 20 });
    expect(splitNoShowMoney(40, "came", 6)).toEqual({ each: 6, total: 36, host: 4 });
    expect(splitNoShowMoney(40, "me", 6)).toEqual({ each: 0, total: 0, host: 40 });
  });
  it("never pays out more than the pool", () => {
    for (const mode of ["came", "me", "half"] as const) {
      for (let pool = 0; pool < 60; pool++) for (let n = 0; n < 9; n++) {
        const s = splitNoShowMoney(pool, mode, n);
        expect(s.total + s.host).toBe(pool);
        expect(s.total).toBeLessThanOrEqual(pool);
      }
    }
  });
  it("gives the host everything when nobody came", () => {
    expect(splitNoShowMoney(30, "came", 0)).toEqual({ each: 0, total: 0, host: 30 });
  });
});

describe("which ready invoices pay an amount", () => {
  it("uses the largest sizes first and covers any amount the stock can make exactly", () => {
    for (let amount = 0; amount <= MAX_PAYOUT; amount++) {
      const plan = planPayout(amount, stock());
      expect(plan.short).toBe(0);
      expect(plan.invoices.reduce((s, i) => s + i.amount, 0)).toBe(amount);
    }
  });
  it("pays 45 CKB as one 25 and four 5s, never more than four of a size", () => {
    const plan = planPayout(45, stock());
    expect(plan.invoices.map((i) => i.amount)).toEqual([25, 5, 5, 5, 5]);
    expect(plan.short).toBe(0);
  });
  it("pays what it can and says how much is short when the stock runs out", () => {
    const plan = planPayout(MAX_PAYOUT + 100, stock());
    expect(plan.paid).toBe(MAX_PAYOUT);
    expect(plan.short).toBe(100);
  });
  it("never pays more than the amount, and ignores an invoice that would overshoot", () => {
    const plan = planPayout(3, [{ id: "a", amount: 5 }, { id: "b", amount: 1 }, { id: "c", amount: 1 }]);
    expect(plan.invoices.map((i) => i.id)).toEqual(["b", "c"]);
    expect(plan.short).toBe(1);
  });
  it("pays nothing for nothing", () => {
    expect(planPayout(0, stock())).toEqual({ invoices: [], paid: 0, short: 0 });
  });
});
