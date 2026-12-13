// Judge wallets: so a judge can lock a deposit in seconds instead of waiting for test coins and a channel, the server keeps a few
// wallets ready (made, funded, channel open). A judge takes one: it is made here once, handed to the judge's browser over TLS,
// and removed from this server in the same request. The key is never logged.

export interface PoolWallet {
  name: string;
  /** Exports the wallet's whole state, sealed with `password`, for its new owner. */
  handover(password: string): Promise<{ key: string; tenantId: string; channelId: string; token: string | undefined; backup: string }>;
  /** Closes the wallet here and removes every file that holds its key. */
  forget(): Promise<void>;
}

export interface JudgeBundle {
  key: string;
  tenantId: string;
  channelId: string;
  token: string | undefined;
  backup: string;
  /** Opens `backup`. Made for this handover only. */
  password: string;
}

export interface PoolOptions {
  /** How many ready wallets to keep. */
  size: number;
  /** Makes one wallet: funded, registered, channel open. */
  make(name: string): Promise<PoolWallet>;
  /** Wallets made earlier that are still on disk, to put back after a restart. */
  restore?(): Promise<PoolWallet[]>;
  newPassword?(): string;
  log?: (text: string) => void;
  now?: () => number;
}

export class JudgePool {
  private readonly ready: PoolWallet[] = [];
  private making = 0;
  private n = 0;

  constructor(private readonly o: PoolOptions) {}

  async start(): Promise<void> {
    for (const w of (await this.o.restore?.()) ?? []) this.ready.push(w);
    this.o.log?.(`judge wallets ready after start: ${this.ready.length}`);
  }

  status(): { ready: number; target: number; making: number } {
    return { ready: this.ready.length, target: this.o.size, making: this.making };
  }

  /** Makes wallets, one at a time, until the pool is full. Safe to call as often as you like. */
  refill(): void {
    if (this.making > 0) return;
    if (this.ready.length >= this.o.size) return;
    this.making++;
    const name = `judge-${(this.o.now ?? Date.now)().toString(36)}-${++this.n}`;
    void this.o
      .make(name)
      .then((w) => {
        this.ready.push(w);
        this.o.log?.(`judge wallet ready (${this.ready.length} of ${this.o.size})`);
        return true;
      })
      .catch((e) => {
        // No tight loop on a failure: the next scheduled refill tries again.
        this.o.log?.(`a judge wallet could not be made: ${String(e).slice(0, 160)}`);
        return false;
      })
      .then((ok) => {
        this.making--;
        if (ok && this.ready.length < this.o.size) this.refill();
      });
  }

  /** Hands one wallet over and forgets it. Null when none is ready. */
  async take(): Promise<JudgeBundle | null> {
    const wallet = this.ready.shift();
    if (!wallet) {
      this.refill();
      return null;
    }
    const password = this.o.newPassword?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");
    try {
      const bundle = { ...(await wallet.handover(password)), password };
      await wallet.forget();
      this.o.log?.(`judge wallet ${wallet.name} handed over`);
      return bundle;
    } catch (error) {
      // A wallet that could not be handed over is not given to anyone else.
      this.o.log?.(`judge wallet ${wallet.name} could not be handed over: ${String(error).slice(0, 120)}`);
      await wallet.forget().catch(() => undefined);
      return null;
    } finally {
      this.refill();
    }
  }
}
