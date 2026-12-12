import { describe, expect, it } from "vitest";
import { nextReceivingWallet, splitPayouts } from "./spread.js";

describe("which receiving wallet takes the next deposit", () => {
  it("starts with the first wallet", () => {
    expect(nextReceivingWallet([])).toEqual({ index: 0, isNew: true });
  });
  it("fills one wallet to 25 and then opens the next", () => {
    expect(nextReceivingWallet([{ index: 0, deposits: 24 }])).toEqual({ index: 0, isNew: false });
    expect(nextReceivingWallet([{ index: 0, deposits: 25 }])).toEqual({ index: 1, isNew: true });
    expect(nextReceivingWallet([{ index: 0, deposits: 25 }, { index: 1, deposits: 25 }])).toEqual({ index: 2, isNew: true });
  });
  it("uses room freed in an earlier wallet", () => {
    expect(nextReceivingWallet([{ index: 0, deposits: 20 }, { index: 1, deposits: 3 }])).toEqual({ index: 0, isNew: false });
  });
  it("takes 300 deposits with 12 wallets", () => {
    const wallets: { index: number; deposits: number }[] = [];
    for (let i = 0; i < 300; i++) {
      const next = nextReceivingWallet(wallets);
      if (next.isNew) wallets.push({ index: next.index, deposits: 0 });
      wallets.find((w) => w.index === next.index)!.deposits++;
    }
    expect(wallets).toHaveLength(12);
    expect(Math.max(...wallets.map((w) => w.deposits))).toBe(25);
  });
});

describe("paying guests from several wallets", () => {
  const wallets = [{ wallet: 0, amount: 100n }, { wallet: 1, amount: 60n }, { wallet: 2, amount: 40n }];

  it("pays everything and never more than a wallet holds", () => {
    const steps = splitPayouts([{ guest: "a", amount: 70n }, { guest: "b", amount: 70n }, { guest: "c", amount: 40n }], wallets)!;
    for (const w of wallets) expect(steps.filter((s) => s.wallet === w.wallet).reduce((n, s) => n + s.amount, 0n)).toBeLessThanOrEqual(w.amount);
    for (const [guest, amount] of [["a", 70n], ["b", 70n], ["c", 40n]] as const) expect(steps.filter((s) => s.guest === guest).reduce((n, s) => n + s.amount, 0n)).toBe(amount);
  });
  it("cuts a payout that no wallet can cover alone", () => {
    const steps = splitPayouts([{ guest: "a", amount: 150n }], wallets)!;
    expect(steps.length).toBeGreaterThan(1);
    expect(steps.reduce((n, s) => n + s.amount, 0n)).toBe(150n);
  });
  it("pays nothing when the wallets together cannot cover it", () => {
    expect(splitPayouts([{ guest: "a", amount: 201n }], wallets)).toBeNull();
  });
});
