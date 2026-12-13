import type { Engine } from "./engine.js";

export interface KeeperOptions {
  intervalMs?: number;
  /** Called with each new alert text. */
  onAlert: (alert: { id: number; at: number; kind: string; body: string }) => void;
  log?: (text: string) => void;
  now?: () => number;
}

export interface Keeper {
  stop(): void;
  /** Runs one pass now. Safe to call while the timer runs: passes never overlap. */
  runOnce(): Promise<void>;
  readonly lastRun: () => number | null;
}

/** The keeper loop: one pass every few seconds, never two at once, never dies on an error. */
export function startKeeper(engine: Engine, options: KeeperOptions): Keeper {
  const log = options.log ?? (() => undefined);
  const now = options.now ?? Date.now;
  let running: Promise<void> | null = null;
  let last: number | null = null;
  let seenAlert = 0;

  const pass = async () => {
    try {
      const out = await engine.tick();
      last = now();
      if (out.claimed || out.released || out.expired) log(`keeper: claimed ${out.claimed}, released ${out.released}, expired ${out.expired}`);
      // A pass that takes long delays every decision after it: say which part was slow.
      if (out.ms && out.ms.locks + out.ms.deposits + out.ms.share > 3000) log(`keeper: a slow pass: ${out.ms.locks} ms on locks, ${out.ms.deposits} ms on deposits, ${out.ms.share} ms on sharing`);
    } catch (error) {
      log(`keeper: a pass failed and will be repeated: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const alert of engine.store.openAlerts()) {
      if (alert.id > seenAlert) {
        seenAlert = alert.id;
        options.onAlert(alert);
      }
    }
  };
  const runOnce = () => {
    if (!running) running = pass().finally(() => (running = null));
    return running;
  };
  const timer = setInterval(() => void runOnce(), options.intervalMs ?? 10_000);
  void runOnce();
  return { stop: () => clearInterval(timer), runOnce, lastRun: () => last };
}
