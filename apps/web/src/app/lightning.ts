// The Lightning test lane: a guest who holds only a Lightning wallet locks a deposit through Fiber's cross-chain hub.
// Every number on this page comes from the recorded runs in evidence/lightning-lane.json.
import { api } from "./api.js";
import { esc, failure, show } from "./shell.js";

interface LaneRun {
  amountSats: number;
  locks: { label: string; hostInvoice: string; lockMs: number; cchOrder: { amountSats: number; feeSats: number } }[];
  release: { guestLightningPayment: string; msFromDoorToSatsBack: number };
  claim: { guestLightningPayment: string; ms: number };
  guestPaidOnlyTheNoShow: number;
  releaseNeededHubCancel: boolean;
  passed: boolean;
  finishedAt: string;
}

const s = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
// This page is about local test networks, so it carries their name instead of the site's "CKB testnet" tag.
const top = `<p><span class="badge net">Local test networks</span></p>`;
const cell = "padding:.35rem .5rem .35rem 0;text-align:left;vertical-align:top";

export async function lightningPage(): Promise<void> {
  try {
    const lane = await api<{ fiber: string; lnd: string; bitcoind: string; runs: LaneRun[]; passed: number }>("/api/lightning-lane");
    const rows = lane.runs
      .map(
        (r, i) => `<tr><td style="${cell}">${i + 1}</td><td style="${cell}">${s(Math.max(...r.locks.map((l) => l.lockMs)))}</td><td style="${cell}">${s(r.release.msFromDoorToSatsBack)}</td><td style="${cell}">${s(r.claim.ms)}</td><td style="${cell}">${r.guestPaidOnlyTheNoShow.toLocaleString("en")} sats</td></tr>`,
      )
      .join("");
    const first = lane.runs[0];
    show(`${top}<h1>Lightning test lane</h1>
      <div class="card"><p><span class="badge">TEST LANE</span> A guest who holds only a Lightning wallet locks a SHOWUP deposit. Fiber's cross-chain hub turns the Lightning payment into a held Fiber payment to the host, under the same rule as every other deposit: released at the door, claimed after the grace time.</p>
      <p>It runs end to end on our box: a private Bitcoin regtest network with two LND nodes on one side, a local CKB network with two Fiber nodes on the other. Fiber's hub pairs each CKB network with its own Bitcoin network (the CKB test network with Bitcoin testnet, a local CKB network with regtest), so both sides here are local.</p></div>
      <h2>What happens</h2>
      <ol style="padding-left:1.2rem;line-height:1.5"><li>The host's Fiber wallet makes a held invoice from the deposit's hash. SHOWUP keeps the secret.</li><li>The hub turns it into a Lightning invoice with the same hash, and the guest pays it from their Lightning wallet.</li><li>The hub pays the host's invoice on Fiber. The deposit is locked, and the guest's sats are held in flight, not spent.</li><li>At the door the host's invoice is cancelled. The hub fails the Lightning payment and the sats go back to the guest.</li><li>A no-show is settled with the secret, and the same secret completes the Lightning payment.</li></ol>
      <h2>Recorded runs (${lane.passed} of ${lane.runs.length} passed)</h2>
      <p class="soft">Each run locks two deposits: the guest comes to one and misses the other.</p>
      <div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:.9rem"><tr><th style="${cell}">Run</th><th style="${cell}">Locked</th><th style="${cell}">Sats back at the door</th><th style="${cell}">No-show claimed</th><th style="${cell}">Guest paid</th></tr>${rows}</table></div>
      ${first ? `<p class="soft">Deposit ${first.amountSats.toLocaleString("en")} sats, and the hub's fee ${first.locks[0]!.cchOrder.feeSats} sats. The guest paid only for the deposit they did not come to.${first.releaseNeededHubCancel ? "" : " At the door the hub failed the Lightning payment by itself, with no manual step."}</p>` : ""}
      <p class="soft">Fiber ${esc(lane.fiber)}, LND ${esc(lane.lnd)}, Bitcoin Core ${esc(lane.bitcoind)}. To run it yourself: ops/lightning-lane/setup.sh.</p>
      <p><a href="/real" data-go>What is real here</a> · <a href="/try" data-go>Try it yourself</a></p>`);
  } catch (error) {
    show(`${top}<h1>Lightning test lane</h1><div class="card"><p class="err">${esc(failure(error))}</p></div>`);
  }
}
