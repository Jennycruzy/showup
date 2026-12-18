// The hosted app: the guest's spot and deposit (J3), the door check-in and money back (J5), and the host's screens.
import { api } from "./api.js";
import { addStamps, keepStamp, myStamps, recordSummary, tagFor } from "./showrecord.js";
import { renderHost } from "./host.js";
import { proofPage } from "./proof.js";
import { realPage } from "./real.js";
import { lightningPage } from "./lightning.js";
import { walletPage } from "./walletpage.js";
import { recordPage } from "./record.js";
import { currentGeneration, esc, lap, failure, go, header, needWallet, nextGeneration, root, setRenderer, show, sleep, store, wallets } from "./shell.js";
import type { BrowserWallet } from "./wallet.js";
import { keepReceipts, publishProof } from "./receipts.js";
import { ckb, clock, doorLink, parseRoute, passFromText, refundReminder, stateWords, type DoorPass, type Route } from "./logic.js";

// ---- /e/{event}: hold a spot ----------------------------------------------------------------------------------

/** At an event with "Trusted guests" on: what a good record does, and the one switch to show it. */
function trustedBlock(ev: Record<string, any>): string {
  const rec = recordSummary();
  const half = Math.max(1, Math.ceil(ev.deposit / 2));
  return `<div class="card"><p><strong>Trusted guests</strong>: a good show-up record halves your deposit to ${ckb(half)}. You still lock a real deposit.</p>
    ${rec.came > 0 ? `<label class="check"><input type="checkbox" id="showrec" checked> Show my record (came ${rec.came} time${rec.came === 1 ? "" : "s"}, at ${rec.hosts} host${rec.hosts === 1 ? "" : "s"}). The host sees counts only.</label>` : '<p class="soft">No show-up record on this phone yet. You get a stamp each time you check in at a SHOWUP event.</p>'}</div>`;
}

async function eventPage(event: string) {
  let ev: any;
  try {
    ev = await api(`/api/events/${encodeURIComponent(event)}`);
  } catch {
    show(`${header()}<h1>We can't find this event</h1>
      <div class="card"><p>The link may be cut short or mistyped. Ask your host to send it again.</p>
      <a class="button" href="/try">Try SHOWUP with a test event</a></div>`);
    return;
  }
  const mine = store.rsvps()[event];
  show(`${header(ev.label)}<h1>${esc(ev.title)}</h1>
    <p class="soft">${esc(clock(ev.start))}${ev.place ? ` · ${esc(ev.place)}` : ""}<br>Hosted by ${esc(ev.host.name)} · ${ev.bookingOpen === false ? "booking closed" : `${ev.spotsLeft} of ${ev.spots} spots left`}</p>
    <div class="card"><p class="big">${ckb(ev.deposit)}</p><p class="soft">Deposit, locked in your wallet and not spent. This is test money.</p>
      <ul class="rule">${(ev.rule as string[]).map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
      <p class="soft">Grace time after the start: ${ev.graceMin} min. ${ev.freeCancelH > 0 ? `Free cancel until ${ev.freeCancelH} h before.` : "Free cancel until the start."}</p></div>
    ${ev.trusted === "half" && !mine ? trustedBlock(ev) : ""}
    <p class="soft">${esc(ev.host.refundsWaiting.count > 0 ? `Refunds waiting on this host: ${ev.host.refundsWaiting.count} (oldest ${ev.host.refundsWaiting.oldestHours} h)` : "Refunds waiting on this host: 0")}</p>
    ${!mine && ev.bookingOpen === false ? `<div class="card"><p><strong>Booking has closed.</strong> Deposits had to be locked before the start, so no new spots can be held.</p></div>` : `<button class="primary" id="hold">${mine ? "Continue with my spot" : "Hold my spot"}</button><p class="err" id="err"></p>`}`);
  if (!document.getElementById("hold")) return;
  (document.getElementById("hold") as HTMLButtonElement).onclick = async (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    b.disabled = true;
    try {
      if (mine) return go(`/app/lock/${mine}`);
      const r = await api(`/api/events/${encodeURIComponent(event)}/rsvp`, { guestRef: `web-${crypto.randomUUID()}`, label: ev.label === "JUDGE" ? "JUDGE" : "PUBLIC", tag: tagFor(event) });
      store.remember(event, r.id);
      const showRecord = (document.getElementById("showrec") as HTMLInputElement | null)?.checked && myStamps().length > 0;
      if (ev.trusted === "half" && showRecord) {
        const res = await api(`/api/rsvps/${r.id}/record`, { stamps: myStamps() });
        show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card ${res.ok ? "state-released" : ""}"><p class="big">${res.ok ? `Your deposit: ${ckb(res.amount)}` : `Your deposit: ${ckb(res.amount)}`}</p>
          <p>${res.ok ? `Your record passed: you came ${res.came} time${res.came === 1 ? "" : "s"} at ${res.hosts} other hosts. The host sees only these counts, never which events.` : `Your record did not pass yet: it needs stamps from ${res.need} other established hosts, and ${res.hosts} counted. You lock the full deposit.`}</p></div>
          <button class="primary" id="next">Continue</button>`);
        (document.getElementById("next") as HTMLButtonElement).onclick = () => go(`/app/lock/${r.id}`);
        return;
      }
      go(`/app/lock/${r.id}`);
    } catch (error) {
      document.getElementById("err")!.textContent = failure(error);
      b.disabled = false;
    }
  };
}

/** Looks for a released deposit that was taken anyway; if there is one, says so in red with one button. */
async function cheatCheck(w: BrowserWallet, attempts = 8): Promise<boolean> {
  let taken: Awaited<ReturnType<BrowserWallet["checkTaken"]>> = [];
  // The secret can take a few seconds to reach the wallet after the payment settles.
  for (let i = 0; i < attempts && taken.length === 0; i++) {
    try {
      taken = await w.checkTaken();
    } catch {
      /* try again */
    }
    if (taken.length === 0 && i < attempts - 1) await sleep(2000);
  }
  if (taken.length === 0) return false;
  root.insertAdjacentHTML("afterbegin", `<div class="card" style="border-color:var(--bad)"><p class="big err">This deposit was taken after it was released</p>
    <p>Your wallet kept the release receipt we signed. Publish it with the secret and anyone can check it.</p><button class="primary" id="proof">Publish the proof</button><p id="proof-note" class="soft"></p></div>`);
  (document.getElementById("proof") as HTMLButtonElement).onclick = async (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    b.disabled = true;
    try {
      for (const t of taken) await publishProof(t);
      document.getElementById("proof-note")!.textContent = "Published. The host's public page now shows it.";
    } catch (error) {
      document.getElementById("proof-note")!.textContent = failure(error);
      b.disabled = false;
    }
  };
  return true;
}

/**
 * After a guest came and the deposit is back: hands the engine ready-made small invoices (once per spot) and then watches for the
 * guest's share of the no-show money, taking each payment as it arrives.
 */
async function shareWatch(w: BrowserWallet, rsvpId: string, ev: Record<string, any>, mine: number): Promise<void> {
  const flag = `showup-payout-posted-${rsvpId}`;
  try {
    if (!localStorage.getItem(flag)) {
      const invoices = await w.makePayoutInvoices();
      await api(`/api/rsvps/${rsvpId}/payout-invoices`, { invoices });
      localStorage.setItem(flag, "1");
    }
  } catch {
    return; // the share is an extra: a failure here never takes away the released deposit
  }
  const card = document.createElement("div");
  card.className = "card state-paid";
  card.innerHTML = `<p class="soft" id="share">Your share of the no-show money arrives when the grace time ends.</p>`;
  root.append(card);
  while (mine === currentGeneration()) {
    try {
      await w.settlePayouts();
      const v = await api(`/api/rsvps/${rsvpId}`);
      const p = v.payout as { amount: number; owed: number; sent: number; paid: number };
      const note = document.getElementById("share");
      if (!note) return;
      if (p.amount > 0 && p.owed === 0) {
        note.innerHTML = `<span class="big">You came. +${ckb(p.sent + p.paid)}</span><br>That is your share of the no-shows' deposits.`;
        return;
      }
      const expected = v.payoutExpected as { amount: number } | null;
      if (p.amount === 0 && expected) note.textContent = `Your share of the no-show money: about ${ckb(expected.amount)}. It is paid when the host's wallet opens.`;
      else if (p.amount > 0) note.textContent = `Your share of the no-show money: ${ckb(p.amount)}. ${ckb(p.sent + p.paid)} has been sent so far; the rest is owed by the host.`;
      else if (Date.now() > ev.start + ev.graceMin * 60_000 + 20 * 60_000) {
        note.textContent = "No share this time.";
        return;
      }
    } catch {
      /* the next round tries again */
    }
    await sleep(3000);
  }
}

// ---- /app/lock/{rsvp}: wallet, deposit, locked ----------------------------------------------------------------

async function lockPage(rsvpId: string) {
  const mine = currentGeneration();
  let r = await api(`/api/rsvps/${rsvpId}`);
  const ev = await api(`/api/events/${encodeURIComponent(r.event)}`);
  const amount: number = r.amount ?? ev.deposit;
  store.remember(r.event, rsvpId);
  const lockedScreen = (view: Record<string, any>, walletClosed = false) => {
    const words = stateWords(view.state, view.decision, view.refundWaiting);
    // A release is final on the host's side first; the money is back once the guest's own wallet takes it.
    const w = walletClosed && view.state.startsWith("released") ? { title: "Released", body: "If your wallet was open when it was released, the money is already back. If not, open your wallet and it comes back in a few seconds." } : words;
    const stateClass = view.state.startsWith("released") ? "released" : view.state.startsWith("claimed") ? "paid" : "locked";
    show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card state-${stateClass}"><p class="big">${esc(w.title)}</p><p>${esc(w.body)}</p>
      <p class="soft">${ckb(amount)} · ${esc(clock(ev.start))}</p></div>
      ${view.state === "locked" && !view.decision ? `<a class="button primary" data-go href="/app/here/${encodeURIComponent(r.event)}">I'm at the door</a>
      ${view.refundBy ? `<p class="soft">If nobody decides, it is due back by ${esc(clock(view.refundBy))}. Open your wallet around then so it can take the money back.</p>` : ""}
      <button id="cal">Add a refund reminder to my calendar</button>` : ""}
      <p class="soft"><a data-go href="/app/wallet">Your wallet</a></p>`);
    document.getElementById("cal")?.addEventListener("click", () => {
      const file = refundReminder({ title: ev.title, graceEnd: view.graceEnd, link: `${location.origin}/app/lock/${rsvpId}`, uid: rsvpId });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([file], { type: "text/calendar" }));
      a.download = "showup-refund.ics";
      a.click();
    });
  };
  const finish = (view: Record<string, any>, seconds?: string) =>
    show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card state-released"><p class="big">Released. ${ckb(amount)} is back</p>
      <p>It is in your wallet again.${seconds ? ` From the release to the money back: ${seconds} s.` : ""}</p></div>
      <p><a class="button" data-go href="/app/wallet">Your wallet</a>${ev.label === "JUDGE" ? ` <a class="button" data-go href="/try">Back to the steps</a>` : ""}</p>`);
  /** With the wallet open, a release (the door, the host's Arrived tap, a cancelled event) is taken back at once and by itself. */
  const watch = async (w: BrowserWallet) => {
    void w.ready(() => undefined).then(() => cheatCheck(w)).catch(() => undefined);
    let known: string | undefined;
    let shown = "";
    let firstLook = true;
    while (mine === currentGeneration()) {
      let v: Record<string, any>;
      try {
        v = await api(`/api/rsvps/${rsvpId}/watch${known ? `?known=${known}` : ""}`);
      } catch {
        await sleep(2000);
        continue;
      }
      known = v.digest;
      const sawItBegin = !firstLook;
      firstLook = false;
      if (v.decision?.startsWith("released") || v.state.startsWith("released")) {
        const t0 = Date.now();
        lockedScreen({ ...v, state: "locked", decision: v.decision ?? "released" });
        const slow = setTimeout(() => {
          const card = document.querySelector(".card");
          if (card && mine === currentGeneration()) card.insertAdjacentHTML("beforeend", `<p class="soft">Still taking it back: the network is slow right now. Your money was never spent. Keep this page open, or come back later and open your wallet.</p>`);
        }, 15_000);
        try {
          // The receipt is checked and kept before the money is taken back.
          await keepReceipts(v.notices ?? []);
          await w.ready(() => undefined);
          if (await cheatCheck(w, 1)) return;
          await w.takeBack(v.hash);
          clearTimeout(slow);
        } catch (error) {
          clearTimeout(slow);
          show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p class="err">${esc(failure(error))}</p></div>`);
          await cheatCheck(w);
          return;
        }
        finish(v, sawItBegin ? ((Date.now() - t0) / 1000).toFixed(1) : undefined);
        await keepStamp(rsvpId, r.event);
        if (v.state === "released_checkin" || v.decision === "released_checkin" || v.state === "released_shop" || v.decision === "released_shop") await shareWatch(w, rsvpId, ev, mine);
        return;
      }
      // A no-show is final only once the host's wallet has taken it: until then keep watching, so the page moves on by itself.
      if (v.state.startsWith("claimed") || v.state === "expired_unlocked") return lockedScreen(v);
      if (shown !== v.digest) lockedScreen(v);
      shown = v.digest;
    }
  };
  if (r.state !== "booked" && r.state !== "waiting_lock") {
    const open = wallets.guest;
    if (open) {
      lockedScreen(r);
      return void watch(open);
    }
    // The wallet is closed: opening it takes a released deposit back, or watches a locked one.
    let opened = false;
    const closedScreen = (view: Record<string, any>) => {
      lockedScreen(view, true);
      if (view.state.startsWith("claimed") || view.state === "expired_unlocked") return;
      root.insertAdjacentHTML("beforeend", `<button class="primary" id="open">Open my wallet</button>`);
      (document.getElementById("open") as HTMLButtonElement).onclick = async () => {
        opened = true;
        const w = await needWallet(ev.title);
        if (mine === currentGeneration()) await watch(w);
      };
    };
    closedScreen(r);
    let last = `${r.state}|${r.decision ?? ""}`;
    while (mine === currentGeneration() && !opened && !r.state.startsWith("claimed") && r.state !== "expired_unlocked") {
      await sleep(5000);
      if (opened || mine !== currentGeneration()) return;
      try {
        r = await api(`/api/rsvps/${rsvpId}`);
      } catch {
        continue;
      }
      const now = `${r.state}|${r.decision ?? ""}`;
      if (now !== last) closedScreen(r);
      last = now;
    }
    return;
  }

  const w = await needWallet(ev.title);
  if (mine !== currentGeneration()) return;
  const say = (text: string, error = false) => show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p class="${error ? "err" : ""}">${esc(text)}</p>${error ? '<button class="primary" id="retry">Try again</button>' : ""}</div>`);
  try {
    if (!w.cameWithChannel && (await w.balanceCkb()) < 220) {
      say("Getting test coins (TEST money, no value)");
      await w.getTestCoins(say);
    }
    await w.ready((t) => mine === currentGeneration() && say(t));
    lap("lock: wallet ready");
    say("Asking the host for the deposit");
    let prep = await api(`/api/rsvps/${rsvpId}/prepare`, {});
    const askedAt = Date.now();
    for (let i = 0; i < 40 && !prep.invoice; i++) {
      const secs = Math.round((Date.now() - askedAt) / 1000);
      const base = prep.hostMakesInvoice ? "Waiting for the host's wallet to open" : "Getting the deposit ready";
      say(`${base} (${secs} s)${secs >= 30 ? ". This is taking longer than usual. Nothing has left your wallet." : ""}`);
      await sleep(3000);
      prep = await api(`/api/rsvps/${rsvpId}/prepare`, {});
    }
    if (!prep.invoice) throw new Error("The host's side is not ready yet. Your spot is kept and nothing has left your wallet. Try again in a few minutes.");
    lap("lock: deposit prepared");
    say(`Locking ${ckb(amount)}`);
    await w.lock(prep.invoice);
    lap("lock: paid");
    for (let i = 0; i < 80; i++) {
      r = await api(`/api/rsvps/${rsvpId}/paid`, {});
      if (r.state === "locked") break;
      await sleep(1000);
    }
    lap("lock: locked");
    if (r.state !== "locked") throw new Error("The deposit has not shown up on the host's side yet. Nothing more is taken. Try again in a minute.");
    lockedScreen(r);
    await watch(w);
  } catch (error) {
    say(failure(error), true);
    const retry = document.getElementById("retry");
    if (retry) retry.onclick = () => void lockPage(rsvpId);
  }
}

// ---- /app/here/{event}: the door --------------------------------------------------------------------------------

async function herePage(event: string) {
  const mine = currentGeneration();
  const rsvpId = store.rsvps()[event];
  const ev = await api(`/api/events/${encodeURIComponent(event)}`);
  if (!rsvpId) {
    show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p>There is no spot for this event on this phone.</p></div><a class="button primary" data-go href="/e/${encodeURIComponent(event)}">See the event</a>`);
    return;
  }
  let view = await api(`/api/rsvps/${rsvpId}`);
  if (view.state !== "locked") {
    const w = stateWords(view.state, view.decision, view.refundWaiting);
    show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p class="big">${esc(w.title)}</p><p>${esc(w.body)}</p></div>`);
    return;
  }
  const w = await needWallet("Check in");
  if (mine !== currentGeneration()) return;
  const progress = (text: string) => mine === currentGeneration() && show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p>${esc(text)}</p></div>`);
  lap("door: wallet unlocked");
  progress("Opening your wallet…");
  try {
    await w.ready(progress);
    lap("door: wallet open");
  } catch (error) {
    progress(failure(error));
    return;
  }

  const checkIn = async (pass: DoorPass) => {
    const t0 = Date.now();
    show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p class="big">Checking in…</p></div>`);
    lap("door: check-in sent");
    view = await api(`/api/rsvps/${rsvpId}/checkin`, { pass });
    lap("door: check-in answered");
    const decided = stateWords(view.state, view.decision, view.refundWaiting);
    show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card state-released"><p class="big">${esc(decided.title)}</p><p>Taking your ${ckb(view.amount ?? ev.deposit)} back into your wallet…</p></div>`);
    await keepReceipts(view.notices ?? []);
    try {
      if (await cheatCheck(w, 1)) return;
      await w.takeBack(view.hash);
    } catch (error) {
      show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p class="err">${esc(failure(error))}</p></div>`);
      await cheatCheck(w);
      return;
    }
    lap("door: money back");
    const seconds = ((Date.now() - t0) / 1000).toFixed(1);
    for (let i = 0; i < 20 && !view.state.startsWith("released"); i++) {
      await sleep(500);
      view = await api(`/api/rsvps/${rsvpId}`);
    }
    await keepStamp(rsvpId, event);
    const rec = recordSummary();
    show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card state-released"><p class="big">Released. ${ckb(view.amount ?? ev.deposit)} is back</p>
      <p>It is in your wallet again. From the scan to the money back: ${seconds} s.</p>
      <p class="soft">Your show-up record on this phone: came ${rec.came} time${rec.came === 1 ? "" : "s"}, at ${rec.hosts} host${rec.hosts === 1 ? "" : "s"}.</p></div>
      <p><a class="button" data-go href="/app/wallet">Your wallet</a>${ev.label === "JUDGE" ? ` <a class="button" data-go href="/try">Back to the steps</a>` : ""}</p>`);
    await shareWatch(w, rsvpId, ev, mine);
  };

  const ask = (note = "") => {
    show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p>Scan the code on the host's screen with your camera, or paste it here.</p>${note ? `<p class="err">${esc(note)}</p>` : ""}
      <input id="code" placeholder="Paste the door link" aria-label="Door code"><button class="primary" id="go">Check in</button>
      ${"BarcodeDetector" in window ? '<button id="scan">Scan with this camera</button>' : ""}<video id="cam" hidden playsinline muted></video></div>`);
    const attempt = async (text: string) => {
      const pass = passFromText(text);
      if (!pass) return ask("That is not a door code.");
      try {
        await checkIn(pass);
      } catch (error) {
        ask(failure(error));
      }
    };
    (document.getElementById("go") as HTMLButtonElement).onclick = () => void attempt((document.getElementById("code") as HTMLInputElement).value);
    const scan = document.getElementById("scan");
    if (scan)
      scan.onclick = async () => {
        const video = document.getElementById("cam") as HTMLVideoElement;
        const detector = new (window as unknown as { BarcodeDetector: new (o: object) => { detect(v: HTMLVideoElement): Promise<{ rawValue: string }[]> } }).BarcodeDetector({ formats: ["qr_code"] });
        video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        video.hidden = false;
        await video.play();
        for (let i = 0; i < 400; i++) {
          const found = (await detector.detect(video).catch(() => []))[0];
          if (found && passFromText(found.rawValue)) {
            (video.srcObject as MediaStream).getTracks().forEach((t) => t.stop());
            return void attempt(found.rawValue);
          }
          await sleep(250);
        }
      };
  };

  const fromLink = new URLSearchParams(location.search).get("p");
  const pass = fromLink ? passFromText(`p=${fromLink}`) : null;
  if (pass) {
    history.replaceState({}, "", location.pathname);
    try {
      await checkIn(pass);
    } catch (error) {
      ask(failure(error));
    }
  } else ask();
}

// ---- /try: the judge path --------------------------------------------------------------------------------------

async function tryPage() {
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem("showup-try") ?? "null") as { id: string; start: number } | null;
    } catch {
      return null;
    }
  })();
  const show_ = (ev: { id: string; start: number } | null) =>
    show(`${header("JUDGE")}<h1>Try SHOWUP in five minutes</h1>
      <p class="soft">Everything here runs on the CKB test network with test money. Nothing is mocked: every deposit is a real held payment. The one shortcut is the ready test wallet, made by our server.</p>
      <div class="card"><p class="big">1. Make a test event</p><p>It starts in 12 minutes, at a host we run. It is yours alone.</p>
        <button class="primary" id="make">${ev ? "Make another test event" : "Make my test event"}</button><p class="err" id="err"></p></div>
      ${ev ? `<div class="card"><p class="big">2. Hold a spot</p><p>Choose "Use a ready test wallet" and pick any six-digit PIN for it. It locks a 10 CKB deposit, usually in about ten seconds.</p>
        <a class="button primary" data-go href="/e/${encodeURIComponent(ev.id)}">Hold my spot</a></div>
        <div class="card"><p class="big">3. Show the door code</p><p>Open this on a second screen and scan it with your phone's camera. On one computer, press "Check in from this computer" on the door screen.</p>
        <a class="button" data-go href="/app/host/${encodeURIComponent(ev.id)}/door">Door screen</a></div>
        <div class="card"><p class="big">4. Check in</p><p>Your deposit is released the moment you scan, and back in your wallet in a few seconds.</p>
        <a class="button" data-go href="/app/here/${encodeURIComponent(ev.id)}">Check in</a></div>` : ""}
      <p class="soft">The event starts ${ev ? esc(clock(ev.start)) : "12 minutes after you make it"}. If you do not check in, the deposit goes to the host and half of it is shared with the guests who came.</p>
      <div class="card"><p class="big">5. Your show-up record</p><p>Each check-in leaves a signed "came" stamp on your phone. Hosts can halve the deposit for guests with stamps from two other established hosts. Your phone holds <span id="stampcount">${recordSummary().came}</span> stamp${recordSummary().came === 1 ? "" : "s"} now.</p>
        <p class="soft">To see a record pass without weeks of events, add stamps from check-ins of our own test guests at our own past events (labelled OURS). Then make a trusted-guests event and hold a spot.</p>
        <button id="stamps">Add our test guests' stamps (OURS)</button> <button id="trusted">Make a trusted-guests event</button><p class="soft" id="recsay"></p></div>`);
  const wireRecord = () => {
    const recSay = (t: string) => (document.getElementById("recsay")!.textContent = t);
    (document.getElementById("stamps") as HTMLButtonElement).onclick = async () => {
      try {
        const got = await api<{ stamps: any[]; need: number }>("/api/judge/stamps");
        addStamps(got.stamps);
        const count = document.getElementById("stampcount");
        if (count) count.textContent = String(recordSummary().came);
        recSay(got.stamps.length ? `Added ${got.stamps.length} stamp${got.stamps.length === 1 ? "" : "s"} from ${new Set(got.stamps.map((s) => s.host)).size} of our hosts. Your phone holds ${recordSummary().came} now.` : "No established host of ours has a stamp to show yet.");
      } catch (error) {
        recSay(failure(error));
      }
    };
    (document.getElementById("trusted") as HTMLButtonElement).onclick = async () => {
      try {
        const ev = await api<{ id: string }>("/api/judge/event", { trusted: true });
        go(`/e/${encodeURIComponent(ev.id)}`);
      } catch (error) {
        recSay(failure(error));
      }
    };
  };
  show_(saved);
  wireRecord();
  (document.getElementById("make") as HTMLButtonElement).onclick = async (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    b.disabled = true;
    try {
      const ev = await api<{ id: string; start: number }>("/api/judge/event", {});
      try {
        localStorage.setItem("showup-try", JSON.stringify(ev));
      } catch {
        /* the page still works */
      }
      show_(ev);
      wireRecord();
    } catch (error) {
      document.getElementById("err")!.textContent = failure(error);
      b.disabled = false;
    }
  };
}

// ---- /app/rsvp/{id} ----------------------------------------------------------------------------------------------

async function rsvpPage(id: string) {
  const r = await api(`/api/rsvps/${id}`);
  go(`/app/lock/${id}?from=${r.state}`);
}

async function render() {
  nextGeneration();
  const route: Route = parseRoute(location.pathname);
  try {
    if (route.page === "event") await eventPage(route.event);
    else if (route.page === "lock") await lockPage(route.rsvp);
    else if (route.page === "here") await herePage(route.event);
    else if (route.page === "door" || route.page === "hostnew" || route.page === "hostevent") await renderHost(route);
    else if (route.page === "rsvp") await rsvpPage(route.rsvp);
    else if (route.page === "try") await tryPage();
    else if (route.page === "record") await recordPage(route.host);
    else if (route.page === "proof") await proofPage();
    else if (route.page === "real") await realPage();
    else if (route.page === "lightning") await lightningPage();
    else if (route.page === "wallet") await walletPage();
    else show(`${header()}<h1>SHOWUP</h1><p>RSVP deposits on Fiber. Open an event link to hold a spot.</p>`);
  } catch (error) {
    show(`${header()}<h1>SHOWUP</h1><div class="card"><p class="err">${esc(failure(error))}</p></div>`);
  }
}

setRenderer(render);
void render();
