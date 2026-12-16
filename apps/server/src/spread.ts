/** Tries a job on wallet `start`, then on the next ones; a wallet that fails is put in `bad` and skipped from then on. */
export async function onFirstWorking<T>(count: number, start: number, bad: Set<number>, attempt: (idx: number) => Promise<T>): Promise<T> {
  let last: unknown;
  for (let k = 0; k < count; k++) {
    const idx = (start + k) % count;
    if (bad.has(idx)) continue;
    try {
      return await attempt(idx);
    } catch (error) {
      last = error;
      bad.add(idx);
    }
  }
  throw last ?? new Error("no wallet is working");
}
