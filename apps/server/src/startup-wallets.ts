import type { Store } from "./engine/store.js";

/**
 * The receiving wallets of our own hosts that hold something the keeper must finish: a locked deposit, or a share of no-show money
 * that is still owed or sent but not yet taken. The first wallet of each host is always among them.
 */
export function startupWallets(store: Store): { host: string; idx: number }[] {
  return store.db
    .prepare(
      `select h.id as host, 0 as idx from hosts h where h.ours = 1
       union select e.host, r.recv from rsvps r join events e on e.id = r.event join hosts h on h.id = e.host
         where h.ours = 1 and r.state = 'locked' and r.recv is not null
       union select e.host, p.recv from payouts p join events e on e.id = p.event join hosts h on h.id = e.host
         where h.ours = 1 and p.state in ('owed', 'sent')
       order by 1, 2`,
    )
    .all() as unknown as { host: string; idx: number }[];
}
