// A host's public record: each finished day, its rows, the CKB cell that holds their hash, and a button that re-hashes the rows here in
// the browser and compares the result with the cell read from the chain. Nothing on this page asks you to trust our server.
import { decodeCell, matches, type DayRecord } from "@showup/record";
import { ccc } from "@ckb-ccc/core";
import { api } from "./api.js";
import { esc, failure, header, show } from "./shell.js";

interface Day {
  day: string;
  root: string;
  counts: { released: number; claimed: number; waived: number };
  rows: number;
  tx: string;
  index: number;
  explorer: string;
}

/** Reads the cell's data from the chain (through the public node) and compares it with the rows, hashed here. */
export async function verifyDay(host: string, day: Day): Promise<{ ok: boolean; text: string }> {
  const published = await api<DayRecord & { cell: { tx: string; index: number } | null }>(`/h/${encodeURIComponent(host)}/record/${day.day}.json`);
  const tx = await api<{ result: { transaction: { outputs_data: string[] }; tx_status: { status: string } } | null }>("/api/chain-rpc", { jsonrpc: "2.0", id: 1, method: "get_transaction", params: [day.tx] });
  const found = tx.result;
  if (!found || found.tx_status.status !== "committed") return { ok: false, text: "The cell is not on the chain yet." };
  const cell = decodeCell(ccc.bytesFrom(found.transaction.outputs_data[day.index]!));
  const record: DayRecord = { host: published.host, day: published.day, rows: published.rows };
  return matches(record, cell)
    ? { ok: true, text: `Matches the chain: ${published.rows.length} rows hash to the root in the cell.` }
    : { ok: false, text: "Does NOT match the chain: the rows shown here do not hash to the root in the cell." };
}

export async function recordPage(host: string): Promise<void> {
  try {
    const [rec, pub] = await Promise.all([api<{ days: Day[] }>(`/api/hosts/${encodeURIComponent(host)}/record`), api<Record<string, any>>(`/api/hosts/${encodeURIComponent(host)}/public`)]);
    const splits = pub.splits as { events: number; promised: number; paid: number; percent: number | null };
    show(`${header()}<h1>${esc(pub.name)}: public record</h1>
      <p class="soft">Each finished day is hashed into a cell on the CKB test network. "Verify" hashes the rows again in this browser and checks them against the cell.</p>
      <div class="card"><p>${esc(pub.sentence)}</p>
        <p>${pub.takenAfterRelease > 0 ? `<span class="err">${pub.takenAfterRelease} deposit(s) taken after release</span>` : "No deposit taken after release."}</p>
        <p>${splits.percent === null ? "No shares of no-show money promised yet." : `Paid ${splits.percent}% of promised shares across ${splits.events} event(s).`}</p></div>
      ${rec.days.length === 0 ? '<p class="soft">No day has been written yet. A day is written after it ends.</p>' : ""}
      ${rec.days
        .map(
          (d, i) => `<div class="card"><p class="big">${esc(d.day)}</p>
            <p>Released ${d.counts.released}, claimed ${d.counts.claimed}, waived ${d.counts.waived}</p>
            <p class="soft"><a href="${esc(d.explorer)}">The cell on the chain</a> · <a href="/h/${encodeURIComponent(host)}/record/${esc(d.day)}.json">The rows</a></p>
            <button id="v${i}">Verify</button><p id="r${i}" class="soft"></p></div>`,
        )
        .join("")}`);
    rec.days.forEach((d, i) => {
      (document.getElementById(`v${i}`) as HTMLButtonElement).onclick = async (e) => {
        const b = e.currentTarget as HTMLButtonElement;
        b.disabled = true;
        const out = document.getElementById(`r${i}`)!;
        out.textContent = "Checking…";
        try {
          const r = await verifyDay(host, d);
          out.textContent = r.text;
          out.className = r.ok ? "" : "err";
        } catch (error) {
          out.textContent = failure(error);
        }
        b.disabled = false;
      };
    });
  } catch (error) {
    show(`${header()}<h1>Public record</h1><div class="card"><p class="err">${esc(failure(error))}</p></div>`);
  }
}
