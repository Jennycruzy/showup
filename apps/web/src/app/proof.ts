// The stress proof page: lock up to 50 deposits at once on the test network, release half at the door and let half be no-shows,
// with every step timed in a table that fills in as it happens.
import { api } from "./api.js";
import { esc, failure, header, show, sleep, currentGeneration } from "./shell.js";

interface Row {
  n: number;
  plan: "come" | "no-show";
  lockMs: number | null;
  state: string;
  decideMs: number | null;
  moneyBackMs: number | null;
}
interface Run {
  id: string;
  n: number;
  stage: string;
  startedAt: number;
  finishedAt: number | null;
  rows: Row[];
  allLockedMs: number | null;
  message?: string;
  summary: { lockedCount: number; lockMedianMs: number | null; lockSlowestMs: number | null; releasedCount: number; claimedCount: number; moneyBackMedianMs: number | null };
}

const secs = (ms: number | null) => (ms === null ? "…" : `${(ms / 1000).toFixed(1)} s`);
const words = (state: string) => (state.startsWith("released") ? "Released" : state.startsWith("claimed") ? "Paid to the host" : state === "locked" ? "Locked" : state === "booked" ? "Waiting" : state);

function table(run: Run): string {
  const s = run.summary;
  return `<div class="card"><p class="big">${esc(run.stage === "done" ? "Done" : run.stage === "failed" ? "Stopped" : run.stage)}</p>
    <p>${run.n} deposits. ${s.lockedCount} locked${run.allLockedMs !== null ? `, the last one ${secs(run.allLockedMs)} after the first payment` : ""}.
    ${s.lockMedianMs !== null ? `Lock time: middle ${secs(s.lockMedianMs)}, slowest ${secs(s.lockSlowestMs)}.` : ""}
    ${s.releasedCount} released at the door${s.moneyBackMedianMs !== null ? ` (money back in the wallet ${secs(s.moneyBackMedianMs)} after the check-in)` : ""}, ${s.claimedCount} paid to the host after the grace time.</p>
    ${run.message ? `<p class="err">${esc(run.message)}</p>` : ""}</div>
    <div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:.9rem">
      <tr style="text-align:left"><th>#</th><th>Does</th><th>Locked after</th><th>Now</th><th>Decided</th><th>Back</th></tr>
      ${run.rows.map((r) => `<tr><td>${r.n}</td><td>${r.plan === "come" ? "Comes" : "No-show"}</td><td>${secs(r.lockMs)}</td><td>${esc(words(r.state))}</td><td>${r.plan === "come" || r.decideMs !== null ? secs(r.decideMs) : ""}</td><td>${r.plan === "come" ? secs(r.moneyBackMs) : ""}</td></tr>`).join("")}
    </table></div>`;
}

export async function proofPage(): Promise<void> {
  const mine = currentGeneration();
  let watching: string | null = new URLSearchParams(location.search).get("run");
  const draw = async () => {
    const [status, history] = await Promise.all([api<{ ready: number; wanted: number; busy: boolean; max: number }>("/api/proof/status"), api<{ runs: { id: string; n: number; stage: string; startedAt: number; summary: Run["summary"] }[] }>("/api/proof/runs")]);
    show(`${header("JUDGE")}<h1>Lock up to ${status.max} deposits at once</h1>
      <p class="soft">This runs on the CKB test network with test money. Half of the deposits come to the door and are released; half do not, and are paid to the host after the grace time. Every time is measured, nothing is made up.</p>
      <div class="card">${status.ready < status.wanted ? `<p class="soft">Our test wallets are being made: ${status.ready} of ${status.wanted} ready. A run needs them all.</p>` : ""}
        <label>How many deposits<input id="n" type="number" min="1" max="${status.max}" value="20"></label>
        <button class="primary" id="run" ${status.busy || status.ready === 0 ? "disabled" : ""}>${status.busy ? "A run is going" : "Run it"}</button><p class="err" id="err"></p></div>
      <div id="live"></div>
      <h2>Earlier runs</h2>${history.runs.length === 0 ? '<p class="soft">None yet.</p>' : history.runs.map((r) => `<p><a data-go href="/proof?run=${esc(r.id)}">${new Date(r.startedAt).toLocaleString()}: ${r.n} deposits, ${esc(r.stage)}, ${r.summary.lockedCount} locked</a></p>`).join("")}`);
    (document.getElementById("run") as HTMLButtonElement).onclick = async (e) => {
      const b = e.currentTarget as HTMLButtonElement;
      b.disabled = true;
      try {
        const r = await api<{ id: string }>("/api/proof/run", { n: Number((document.getElementById("n") as HTMLInputElement).value) });
        watching = r.id;
        history_.replaceState({}, "", `/proof?run=${r.id}`);
      } catch (error) {
        document.getElementById("err")!.textContent = failure(error);
        b.disabled = false;
      }
    };
  };
  const history_ = history;
  await draw();
  let lastStage = "";
  while (mine === currentGeneration()) {
    if (watching) {
      try {
        const run = await api<Run>(`/api/proof/runs/${watching}`);
        const live = document.getElementById("live");
        if (live) live.innerHTML = table(run);
        if ((run.stage === "done" || run.stage === "failed") && lastStage !== run.stage) {
          lastStage = run.stage;
          if (mine === currentGeneration()) await draw();
          const again = document.getElementById("live");
          if (again) again.innerHTML = table(run);
        }
        if (run.stage === "done" || run.stage === "failed") await sleep(4000);
      } catch {
        /* the next round asks again */
      }
    }
    await sleep(1500);
  }
}
