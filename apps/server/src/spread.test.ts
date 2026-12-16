import { describe, expect, it } from "vitest";
import { onFirstWorking } from "./spread.js";

describe("spreading a job over wallets", () => {
  it("uses the wallet it is given when that one works", async () => {
    expect(await onFirstWorking(5, 3, new Set(), async (i) => i)).toBe(3);
  });

  it("moves on from a wallet that fails, and does not come back to it", async () => {
    const bad = new Set<number>();
    const tried: number[] = [];
    const attempt = async (i: number) => {
      tried.push(i);
      if (i === 2) throw new Error("this wallet cannot sign");
      return i;
    };
    expect(await onFirstWorking(5, 2, bad, attempt)).toBe(3);
    expect(bad).toEqual(new Set([2]));
    expect(await onFirstWorking(5, 2, bad, attempt)).toBe(3);
    expect(tried).toEqual([2, 3, 3]);
  });

  it("wraps around the end, and gives the last error when none works", async () => {
    expect(await onFirstWorking(3, 2, new Set([2]), async (i) => i)).toBe(0);
    await expect(onFirstWorking(2, 0, new Set(), async () => Promise.reject(new Error("no nonce")))).rejects.toThrow("no nonce");
  });
});
