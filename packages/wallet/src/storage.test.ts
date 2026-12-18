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

  it("wraps the backup key once per password, and every backup still reads back", async () => {
    const a = new MemoryStorage();
    const records = (a as unknown as { records: Map<string, unknown> }).records;
    records.set("tenant/a", { schema: 1, revision: 1, n: 1n });
    const first = await a.exportBackup("pw-one");
    records.set("tenant/a", { schema: 1, revision: 2, n: 2n });
    const second = await a.exportBackup("pw-one");
    // The same wrapped key in both: the password hash rounds ran once, not once per backup.
    expect(JSON.parse(second).key).toEqual(JSON.parse(first).key);
    expect(JSON.parse(second).payload.iv).not.toBe(JSON.parse(first).payload.iv);
    for (const [backup, n] of [[first, 1n], [second, 2n]] as const) {
      const b = new MemoryStorage();
      await b.importBackup(backup, "pw-one");
      expect(((await b.get("tenant/a")) as { n: bigint }).n).toBe(n);
    }
    await expect(new MemoryStorage().importBackup(second, "pw-two")).rejects.toThrow();
  });
});

