// The guest's wallet page: what it holds, what is locked, what it has paid and taken, and a way to close it.
import { api } from "./api.js";
import { ckb, clock, paymentLine, stateWords } from "./logic.js";
import { currentGeneration, esc, failure, header, needWallet, show, store } from "./shell.js";
import { myStamps, recordSummary } from "./showrecord.js";

export async function walletPage(): Promise<void> {
  const mine = currentGeneration();
  const w = await needWallet("Your wallet");
  if (mine !== currentGeneration()) return;
  show(`${header()}<h1>Your wallet</h1><div class="card"><p>Opening your wallet…</p></div>`);
  try {
    await w.ready(() => undefined);
    const [onChain, inChannel, history] = await Promise.all([w.balanceCkb(), w.channelBalanceCkb(), w.history()]);
    const spots = await Promise.all(
      Object.entries(store.rsvps()).map(async ([event, rsvp]) => {
        const [ev, view] = await Promise.all([api(`/api/events/${encodeURIComponent(event)}`), api(`/api/rsvps/${rsvp}`)]);
        return { event, rsvp, ev, view };
      }),
    );
    const locked = spots.filter((s) => s.view.state === "locked").reduce((sum, s) => sum + s.ev.deposit, 0);
    show(`${header()}<h1>Your wallet</h1>
      <div class="card"><p class="big">${inChannel === null ? "…" : ckb(inChannel)}</p><p class="soft">In your wallet's channel, ready to lock. Test coins. ${locked > 0 ? `${ckb(locked)} of it is locked in deposits right now.` : ""}</p>
        <p class="soft">On the chain, outside the channel: ${ckb(onChain)}.</p></div>
      <h2>Your spots</h2>${spots.length === 0 ? '<p class="soft">None on this phone.</p>' : spots.map((s) => `<div class="card"><p><strong>${esc(s.ev.title)}</strong><br><span class="soft">${esc(clock(s.ev.start))} · ${ckb(s.ev.deposit)}</span></p><p>${esc(stateWords(s.view.state, s.view.decision, s.view.refundWaiting).title)} <a data-go href="/app/lock/${esc(s.rsvp)}">Open</a></p></div>`).join("")}
      <h2>Your show-up record</h2>${(() => {
        const rec = recordSummary();
        return rec.came === 0
          ? '<p class="soft">No stamps yet. Each check-in at a SHOWUP event gives this phone a signed "came" stamp.</p>'
          : `<div class="card"><p class="big">Came ${rec.came} time${rec.came === 1 ? "" : "s"}</p><p class="soft">At ${rec.hosts} host${rec.hosts === 1 ? "" : "s"}. Kept only on this phone. A host sees these counts only when you RSVP and choose to show them, never which events.</p>
            <p class="soft">${myStamps().map((s) => esc(new Date(s.came * 1000).toISOString().slice(0, 10))).join(" · ")}</p></div>`;
      })()}
      <h2>Payments</h2>${history.length === 0 ? '<p class="soft">None yet.</p>' : (() => {
        const waiting = history.filter((h) => h.direction === "incoming" && h.status === "Open");
        const rest = history.filter((h) => !(h.direction === "incoming" && h.status === "Open"));
        return (waiting.length ? `<p class="soft">Ready to receive a share of no-show money at ${waiting.length} event${waiting.length === 1 ? "" : "s"}, if any comes.</p>` : "") + rest.slice(0, 20).map((h) => `<p class="soft">${esc(paymentLine(h.direction, h.status, ckb(h.ckb)))}</p>`).join("");
      })()}
      <h2>Close this wallet</h2><p class="soft">This closes the wallet's channel and puts what is in it back on the chain. Do it only when you have no deposit locked.</p>
      <button id="close">Close my wallet</button><p class="err" id="err"></p>`);
    (document.getElementById("close") as HTMLButtonElement).onclick = async (e) => {
      const b = e.currentTarget as HTMLButtonElement;
      if (locked > 0 && !confirm("You have a deposit locked. Closing now can leave it unresolved. Close anyway?")) return;
      b.disabled = true;
      try {
        await w.closeChannel();
        document.getElementById("err")!.textContent = "Closing. It finishes on the chain in a few minutes.";
      } catch (error) {
        document.getElementById("err")!.textContent = failure(error);
        b.disabled = false;
      }
    };
  } catch (error) {
    show(`${header()}<h1>Your wallet</h1><div class="card"><p class="err">${esc(failure(error))}</p></div>`);
  }
}
