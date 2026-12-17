import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { checkRecord, isEstablished, signStamp, type EstablishedRule, type PastEvent, type ShownStamp } from "@showup/engine";
import type { Store } from "./engine/store.js";

const MAX_STAMPS = 50;

/** The show-up record on the server: hands a guest their "came" stamp, checks the stamps a guest shows at RSVP. */
export class ShowUpRecord {
  constructor(
    private readonly store: Store,
    private readonly signKey: string,
    readonly rule: EstablishedRule,
    private readonly now: () => number = Date.now,
  ) {}

  /** The signed stamp of a guest who came, or null. */
  stampOf(rsvpId: string) {
    const r = this.store.rsvp(rsvpId);
    if (!r || !r.tag || !r.came) return null;
    const ev = this.store.event(r.event)!;
    const at = r.decided_at ?? r.locked_at ?? this.now();
    return signStamp({ host: ev.host, tag: r.tag, came: Math.floor(at / 1000) }, this.signKey);
  }

  /** True when a guest with this tag came to this event of this host. */
  found(host: string, event: string, tag: string): boolean {
    return !!this.store.db.prepare("select 1 from rsvps r join events e on e.id = r.event where e.id = ? and e.host = ? and r.tag = ? and r.came = 1").get(event, host, tag);
  }

  pastEvents(host: string): PastEvent[] {
    return this.store.db
      .prepare("select e.start as start, (select count(*) from rsvps r where r.event = e.id and r.locked_at is not null) as locked from events e where e.host = ?")
      .all(host) as unknown as PastEvent[];
  }

  established(host: string): boolean {
    return isEstablished(this.pastEvents(host), this.now(), this.rule);
  }

  /**
   * Stamps of guests we run ourselves (OURS), one from each established host that has any, for the judge page. They are real
   * stamps from real check-ins of our test guests, and the page says so.
   */
  oursStamps(max: number): ShownStamp[] {
    const rows = this.store.db
      .prepare("select r.id as rsvp, e.id as event, e.host as host, s.salt as salt from rsvps r join events e on e.id = r.event join ours_salts s on s.rsvp = r.id where r.came = 1 and r.label = 'OURS' and r.tag is not null order by random()")
      .all() as unknown as { rsvp: string; event: string; host: string; salt: string }[];
    const out: ShownStamp[] = [];
    const used = new Set<string>();
    for (const row of rows) {
      if (out.length >= max || used.has(row.host) || !this.established(row.host)) continue;
      const stamp = this.stampOf(row.rsvp);
      if (!stamp) continue;
      used.add(row.host);
      out.push({ ...stamp, event: row.event, salt: row.salt });
    }
    return out;
  }

  check(stamps: readonly ShownStamp[], forHost: string, engineKey: string) {
    return checkRecord(stamps, forHost, engineKey, (h, e, t) => this.found(h, e, t), (h) => this.established(h), this.rule);
  }
}

const stampShape = z.object({
  host: z.string().min(1).max(80),
  tag: z.string().regex(/^[0-9a-f]{64}$/),
  came: z.number().int(),
  sig: z.string().regex(/^[0-9a-f]{128}$/),
  event: z.string().min(1).max(80),
  salt: z.string().regex(/^[0-9a-f]{8,64}$/),
});

export function registerStampRoutes(app: FastifyInstance, record: ShowUpRecord, store: Store, engineKey: string): void {
  app.get("/api/rsvps/:rsvp/stamp", async (req) => ({ stamp: record.stampOf((req.params as { rsvp: string }).rsvp) }));

  app.get("/api/judge/stamps", async () => {
    const stamps = record.oursStamps(Math.max(2, record.rule.hosts));
    return { stamps, need: record.rule.hosts, rule: record.rule, label: "OURS", note: "Stamps from check-ins of our own test guests at our own past events. Your own check-in stamp is yours." };
  });

  app.get("/api/hosts/:host/standing", async (req) => {
    const { host } = req.params as { host: string };
    return { established: record.established(host), rule: record.rule };
  });

  /**
   * The guest shows their stamps when booking. Only counts come back. At an event with "Trusted guests" on, a record that
   * passes halves this guest's deposit; the guest still locks a real deposit.
   */
  app.post("/api/rsvps/:rsvp/record", async (req, reply) => {
    const body = z.object({ stamps: z.array(stampShape).max(MAX_STAMPS) }).safeParse(req.body);
    const r = store.rsvp((req.params as { rsvp: string }).rsvp);
    if (!body.success || !r) return reply.code(400).send({ error: "BAD_REQUEST", message: "That record could not be read." });
    const ev = store.event(r.event)!;
    const result = record.check(body.data.stamps, ev.host, engineKey);
    const canChange = (r.state === "booked" || r.state === "waiting_lock") && !r.invoice;
    let amount = r.amount ?? ev.deposit;
    if (result.ok && ev.trusted === "half" && canChange) {
      amount = Math.max(1, Math.ceil(ev.deposit / 2));
      store.db.prepare("update rsvps set amount = ? where id = ?").run(amount, r.id);
    }
    return { ok: result.ok, came: result.came, hosts: result.hosts, refused: result.refused.length, trusted: ev.trusted ?? "off", amount, deposit: ev.deposit, need: record.rule.hosts };
  });
}
