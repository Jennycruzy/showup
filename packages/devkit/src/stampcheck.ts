// The show-up record on the live test network site, through its public routes:
//  1. stamps from two established hosts halve a guest's deposit at a third host's "Trusted guests" event;
//  2. one host's stamps alone do not;
//  3. a stamp from the event's own host is refused;
//  4. a stamp with a changed field is refused (its signature no longer matches);
//  5. none of the keys of the wallets we run appears in a stamp, in the public record answers or in evidence/.
//   BASE_URL=... ADMIN_KEY=... PEOPLE_DIR=/folder/of/wallets tsx src/stampcheck.ts      writes evidence/record-stamps-testnet.json
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const base = process.env.BASE_URL ?? "https://showup.38-49-216-59.sslip.io";
const admin = process.env.ADMIN_KEY ?? "";
const peopleDir = process.env.PEOPLE_DIR ?? "";
if (!admin || !peopleDir) throw new Error("set ADMIN_KEY and PEOPLE_DIR");
const root = resolve(import.meta.dirname, "../../..");

type Stamp = { host: string; tag: string; came: number; sig: string; event: string; salt: string };
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(base + path, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
  return JSON.parse(text) as Record<string, any>;
};
const book = async (event: string) => (await call("POST", `/api/events/${event}/rsvp`, { guestRef: `record-check-${Math.random().toString(36).slice(2, 8)}`, label: "OURS" })).id as string;
const show = (rsvp: string, stamps: Stamp[]) => call("POST", `/api/rsvps/${rsvp}/record`, { stamps });

const judge = await call("GET", "/api/judge/stamps");
const stamps = judge.stamps as Stamp[];
const hosts = [...new Set(stamps.map((s) => s.host))];
if (hosts.length < 2) throw new Error(`need stamps from two established hosts, found ${hosts.join(", ") || "none"}`);
for (const h of hosts) if (!(await call("GET", `/api/hosts/${h}/standing`)).established) throw new Error(`${h} is not established`);
const results: Record<string, unknown>[] = [];

// 1 and 2: a judge test event with "Trusted guests" on, at a host the stamps do not come from.
const trusted = await call("POST", "/api/judge/event", { trusted: true });
const both = await show(await book(trusted.id), stamps);
results.push({ check: "stamps from two established hosts", event: trusted.id, stampHosts: hosts, ...both, passed: both.ok === true && both.amount === Math.ceil(both.deposit / 2) });
const one = await show(await book(trusted.id), stamps.filter((s) => s.host === hosts[0]));
results.push({ check: "stamps from one host only", event: trusted.id, stampHosts: [hosts[0]], ...one, passed: one.ok === false && one.amount === one.deposit });

// 3: an event at one of the stamps' own hosts. Its own stamp is refused, and the other host's stamp alone is not enough.
const ownHost = hosts[0]!;
const own = await call("POST", `/api/admin/ours/hosts/${ownHost}/events`, { id: `record-check-${Date.now().toString(36)}`, title: "Record check", start: Date.now() + 3 * 3600_000, spots: 5, deposit: 10, graceMin: 10, freeCancelH: 0, lockCloseMin: 30 }, { "x-admin-key": admin });
const atOwn = await show(await book(own.id), stamps);
results.push({ check: "a stamp from the event's own host", event: own.id, host: ownHost, ...atOwn, passed: atOwn.ok === false && atOwn.refused >= 1 });

// 4: a stamp with its time moved by a day.
const changed = stamps.map((s, i) => (i === 0 ? { ...s, came: s.came - 86_400 } : s));
const forged = await show(await book(trusted.id), changed);
results.push({ check: "a stamp with a changed field", event: trusted.id, ...forged, passed: forged.ok === false && forged.refused >= 1 && forged.amount === forged.deposit });

// 5: no key of a wallet we run in anything public.
const keys = readdirSync(peopleDir)
  .filter((f) => f.endsWith(".key"))
  .map((f) => readFileSync(join(peopleDir, f), "utf8").trim().replace(/^0x/, "").toLowerCase())
  .filter((k) => /^[0-9a-f]{64}$/.test(k));
const publicText = [JSON.stringify(judge), ...(await Promise.all(hosts.map((h) => fetch(`${base}/api/hosts/${h}/record`).then((r) => r.text()))))];
for (const f of readdirSync(join(root, "evidence"))) publicText.push(readFileSync(join(root, "evidence", f), "utf8"));
const all = publicText.join("\n").toLowerCase();
const found = keys.filter((k) => all.includes(k)).length;
results.push({ check: "no wallet key in stamps, records or evidence", keysChecked: keys.length, placesChecked: publicText.length, keysFound: found, passed: keys.length > 0 && found === 0 });

const out = { site: base, network: "CKB testnet", rule: judge.rule, checkedAt: new Date().toISOString(), passed: results.filter((r) => r.passed).length, of: results.length, results };
writeFileSync(join(root, "evidence", "record-stamps-testnet.json"), `${JSON.stringify(out, null, 2)}\n`);
for (const r of results) console.log(`${r.passed ? "PASS" : "FAIL"}: ${r.check}`);
console.log(`${out.passed} of ${out.of} passed`);
process.exit(out.passed === out.of ? 0 : 1);
