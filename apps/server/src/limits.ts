/** Counts events per key inside a sliding window. Kept in memory: a restart gives everyone a fresh count. */
export class RateLimit {
  private readonly seen = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Records one event and says whether it is allowed. */
  hit(key: string): boolean {
    const now = this.now();
    const recent = (this.seen.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) {
      this.seen.set(key, recent);
      return false;
    }
    recent.push(now);
    this.seen.set(key, recent);
    return true;
  }

  /** Takes back the last event of a key: used when the thing it allowed did not happen. */
  release(key: string): void {
    const list = this.seen.get(key);
    list?.pop();
  }
}
