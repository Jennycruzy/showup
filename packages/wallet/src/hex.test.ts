import { describe, expect, it } from "vitest";
import { bytesToHex, hexToBytes } from "../vendor/fiber-lsp-sdk/dist/utils.js";

const slowHex = (v: Uint8Array) => `0x${Array.from(v, (b) => b.toString(16).padStart(2, "0")).join("")}`;

describe("turning a wallet's saved state into text and back", () => {
  it("gives the same text as before, and the same bytes back", () => {
    for (const size of [0, 1, 31, 32, 1000, 65_536]) {
      const bytes = crypto.getRandomValues(new Uint8Array(size));
      const hex = bytesToHex(bytes);
      expect(hex).toBe(slowHex(bytes));
      expect(hexToBytes(hex)).toEqual(bytes);
      expect(hexToBytes(hex.slice(2).toUpperCase())).toEqual(bytes);
    }
    expect(() => hexToBytes("0xabc")).toThrow();
    expect(() => hexToBytes("0xzz")).toThrow();
  });

  it("is quick for a state of a few megabytes", () => {
    const bytes = new Uint8Array(4_000_000).map((_, i) => i & 255);
    const began = performance.now();
    const hex = bytesToHex(bytes);
    hexToBytes(hex);
    expect(performance.now() - began).toBeLessThan(3000);
  });
});
