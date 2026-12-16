import { describe, expect, it } from "vitest";
import { MemoryStorage } from "fiber-lsp-sdk";

describe("the wallet's memory storage", () => {
  it("lets a check read a record without copying it, while a normal read still gives a copy", async () => {
    const storage = new MemoryStorage() as MemoryStorage & { peek(key: string): unknown };
    expect(storage.peek("tenant/none")).toBeNull();
    const records = (storage as unknown as { records: Map<string, unknown> }).records;
    const record = { schema: 1, revision: 4, payments: Array.from({ length: 1000 }, (_, i) => ({ i })) };
    records.set("tenant/a", record);
    expect(storage.peek("tenant/a")).toBe(record);
    const copy = (await storage.get("tenant/a")) as typeof record;
    expect(copy).not.toBe(record);
    expect(copy.revision).toBe(4);
  });
});
