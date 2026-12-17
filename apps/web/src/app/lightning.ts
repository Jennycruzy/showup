// The Lightning test lane: a guest who holds only a Lightning wallet locks a deposit through Fiber's cross-chain hub.
// Every number on this page comes from the recorded runs in evidence/lightning-lane.json.
import { api } from "./api.js";
import { esc, failure, header, show } from "./shell.js";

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

export async function lightningPage(): Promise<void> {
  try {
    const lane = await api<{ fiber: string; lnd: string; bitcoind: string; runs: LaneRun[]; passed: number }>("/api/lightning-lane");
    const rows = lane.runs
      .map(
        (r, i) => `<tr><td>${i + 1}</td><td>${r.locks.map((l) => s(l.lockMs)).join(", ")}</td><td>${s(r.release.msFromDoorToSatsBack)}, ${esc(r.release.guestLightningPayment === "FAILED" ? "payment returned" : r.release.guestLightningPayment)}</td><td>${s(r.claim.ms)}</td><td>${r.guestPaidOnlyTheNoShow} sats</td><td>${r.passed ? "passed" : "failed"}</td></tr>`,
      )
      .join("");
    const first = lane.runs[0];
    show(`${header()}<h1>Lightning test lane</h1>
      <div class="card"><p><span class="badge">TEST LANE</span> A guest who holds only a Lightning wallet locks a SHOWUP deposit. Fiber's cross-chain hub turns the Lightning payment into a held Fiber payment to the host, under the same rule as every other deposit: released at the door, claimed after the grace time.</p>
      <p>This lane runs on our box, not on the public test networks: the Bitcoin side is a private regtest network and the CKB side is a local CKB network. Fiber's hub pairs a CKB test network invoice only with a Bitcoin testnet Lightning invoice, so a lane on the CKB test network needs Bitcoin testnet Lightning liquidity, which we do not hold.</p></div>
      <h2>What happens</h2>
      <p>1. The host's Fiber wallet makes a held invoice from the deposit's hash; SHOWUP keeps the secret. 2. The hub turns it into a Lightning invoice with the same hash, and the guest pays it from their Lightning wallet. 3. The hub pays the host's invoice on Fiber: the deposit is locked, and the guest's sats are held in flight, not spent. 4. At the door the host's invoice is cancelled: the hub fails the Lightning payment and the sats go back. A no-show is settled with the secret: the same secret completes the Lightning payment.</p>
      <h2>Recorded runs (${lane.passed} of ${lane.runs.length} passed)</h2>
      <div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:.9rem"><tr><th>Run</th><th>Two locks</th><th>Released at the door, sats back</th><th>No-show claimed</th><th>Guest paid</th><th></th></tr>${rows}</table></div>
      ${first ? `<p class="soft">Deposit ${first.amountSats} sats; the hub's fee ${first.locks[0]!.cchOrder.feeSats} sats per deposit. The guest paid only for the deposit they did not come to. The release needed no manual step at the hub: ${first.releaseNeededHubCancel ? "it did" : "the hub failed the Lightning payment by itself"}.</p>` : ""}
      <p class="soft">Fiber ${esc(lane.fiber)}, LND ${esc(lane.lnd)}, Bitcoin Core ${esc(lane.bitcoind)}. To run it yourself: ops/lightning-lane/setup.sh.</p>
      <p><a href="/real" data-go>What is real here</a> · <a href="/try" data-go>Try it yourself</a></p>`);
  } catch (error) {
    show(`${header()}<h1>Lightning test lane</h1><div class="card"><p class="err">${esc(failure(error))}</p></div>`);
  }
}
