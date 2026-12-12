// The server is stopped and started again just before a deposit's grace time ends. The keeper must still pay it.
//   HOST_ID=ours-xxxx BASE_URL=... ADMIN_KEY=... NETWORK=testnet tsx src/restart.ts
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CKB } from "@showup/wallet";
import { network, sleep, withPeopleList } from "./lib.js";

const base = process.env.BASE_URL ?? "https://showup.38-49-216-59.sslip.io";
const admin = process.env.ADMIN_KEY ?? "";
const hostId = process.env.HOST_ID ?? "";
if (!admin || !hostId) throw new Error("set ADMIN_KEY and HOST_ID");
const net = await network();
const api = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
  try {
    const res = await fetch(`${base}${path}`, body === undefined ? { headers } : { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    return (await res.json()) as Record<string, any>;
  } catch {
    return { error: "DOWN" } as Record<string, any>;
  }
};
const out: Record<string, unknown> = {};

await withPeopleList(net, ["restart-guest"], async ([guest]) => {
  const g = guest!;
  const start = Date.now() + 5 * 60_000;
  const eventId = `restart-${Date.now().toString(36)}`;
  const made = await api(`/api/admin/ours/hosts/${hostId}/events`, { id: eventId, title: "Restart check", start, spots: 5, deposit: 10, graceMin: 1, freeCancelH: 0, lockCloseMin: 1, doorOpenMin: 5, label: "OURS" }, { "x-admin-key": admin });
  if (made.error) throw new Error(String(made.message));
  const r = await api(`/api/events/${eventId}/rsvp`, { guestRef: "restart-guest", label: "OURS" });
  let prep = await api(`/api/rsvps/${r.id}/prepare`, {});
  for (let i = 0; i < 100 && !prep.invoice; i++) {
    await sleep(3000);
    prep = await api(`/api/rsvps/${r.id}/prepare`, {});
  }
  await g.client.payInvoice({ channelId: g.channelId, invoice: prep.invoice, maxFee: CKB });
  for (let i = 0; i < 60 && (await api(`/api/rsvps/${r.id}/paid`, {})).state !== "locked"; i++) await sleep(1500);
  console.log("locked; waiting for the grace time to be about to end");
  const graceEnd = start + 60_000;
  await sleep(Math.max(0, graceEnd - 4000 - Date.now()));
  const stopped = Date.now();
  execFileSync("systemctl", ["restart", "showup-server"]);
  out.restarted_at_seconds_before_grace_end = Math.round((graceEnd - stopped) / 1000);
  let back = 0;
  while (Date.now() - stopped < 120_000) {
    const h = await api("/api/health");
    if (h.ok) {
      back = Date.now();
      break;
    }
    await sleep(500);
  }
  out.server_back_after_ms = back - stopped;
  let claimed = 0;
  while (Date.now() - stopped < 240_000) {
    const v = await api(`/api/rsvps/${r.id}`);
    if (v.state === "claimed_noshow") {
      claimed = Date.now();
      break;
    }
    await sleep(500);
  }
  out.claimed_ms_after_grace_end = claimed ? claimed - graceEnd : null;
  out.final_state = (await api(`/api/rsvps/${r.id}`)).state;
  console.log(JSON.stringify(out));
});
const dir = process.env.PROBE_RECORD_DIR ?? tmpdir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "restart-testnet.json"), JSON.stringify(out, null, 2));
if (out.final_state !== "claimed_noshow") {
  console.error("FAIL: the deposit was not paid after the restart");
  process.exit(1);
}
process.exit(0);
