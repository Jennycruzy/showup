import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const vendor = join(import.meta.dirname, "..", "vendor");

describe("shipped signer files", () => {
  const lines = readFileSync(join(vendor, "signer", "SHA256SUMS"), "utf8").trim().split("\n");

  it("lists the four generated files", () => {
    expect(lines).toHaveLength(4);
  });

  for (const line of lines) {
    const [sum, path] = line.split(/\s+/) as [string, string];
    it(`${path} matches the recorded build`, () => {
      const actual = createHash("sha256").update(readFileSync(join(vendor, path))).digest("hex");
      expect(actual).toBe(sum);
    });
  }
});
