import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("pnpm verify", () => {
  it("passes offline on the evidence as it is committed", () => {
    const out = execFileSync("pnpm", ["--silent", "exec", "tsx", "scripts/verify.ts", "--offline"], { cwd: join(import.meta.dirname, ".."), encoding: "utf8" });
    expect(out).toContain("PASS: every evidence file matches its recorded hash");
    expect(out).toContain("PASS: the README's Measured section is exactly what the evidence gives");
    expect(out).toContain("All 2 checks passed");
  }, 60_000);
});
