// The hosted app: the guest's spot and deposit (J3), the door check-in and money back (J5), and the host's door screen.
import qrcode from "qrcode-generator";
import { api, ApiError } from "./api.js";
import { ckb, clock, doorLink, parseRoute, passFromText, stateWords, type DoorPass, type Route } from "./logic.js";
import { GuestWallet, WrongPin, hasWallet } from "./wallet.js";

const root = document.getElementById("root")!;
const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const NET = `<span class="badge net">CKB testnet</span>`;

let wallet: GuestWallet | undefined;
let generation = 0;

const store = {
  rsvps(): Record<string, string> {
    try {
      return JSON.parse(localStorage.getItem("showup-rsvps") ?? "{}") as Record<string, string>;
    } catch {
      return {};
    }
  },
  remember(event: string, rsvp: string) {
    try {
      localStorage.setItem("showup-rsvps", JSON.stringify({ ...this.rsvps(), [event]: rsvp }));
    } catch {
      /* the page still works; it just will not remember the spot */
    }
  },
};

function go(path: string) {
  history.pushState({}, "", path);
  void render();
}
document.addEventListener("click", (e) => {
  const a = (e.target as HTMLElement).closest("a[data-go]") as HTMLAnchorElement | null;
  if (a) {
    e.preventDefault();
    go(a.getAttribute("href")!);
  }
});
window.addEventListener("popstate", () => void render());

const show = (html: string) => (root.innerHTML = html);
const failure = (error: unknown) => (error instanceof ApiError || error instanceof Error ? error.message : "Something went wrong. Nothing was charged.");

/** Asks for the PIN (new wallet: choose one) and returns the open wallet. */
function needWallet(title: string): Promise<GuestWallet> {
  if (wallet) return Promise.resolve(wallet);
  const mine = generation;
  const fresh = !hasWallet();
  return new Promise((resolve) => {
    show(`<h1>${esc(title)}</h1>
      <div class="card"><p>${fresh ? "Choose a six-digit PIN. It opens your wallet on this phone. We never see it." : "Enter your six-digit PIN."}</p>
      <input class="pin" id="pin" inputmode="numeric" autocomplete="off" maxlength="6" placeholder="••••••" aria-label="PIN">
      <button class="primary" id="ok">${fresh ? "Make my wallet" : "Open my wallet"}</button><p class="err" id="err"></p></div>`);
    const input = document.getElementById("pin") as HTMLInputElement;
    const button = document.getElementById("ok") as HTMLButtonElement;
    const err = document.getElementById("err")!;
    const submit = async () => {
      button.disabled = true;
      err.textContent = "";
      try {
        const w = fresh ? await GuestWallet.create(input.value) : await GuestWallet.unlock(input.value);
        wallet = w;
        if (mine === generation) resolve(w);
      } catch (error) {
        err.textContent = error instanceof WrongPin ? error.message : failure(error);
        button.disabled = false;
      }
    };
    button.onclick = () => void submit();
    input.onkeydown = (e) => e.key === "Enter" && void submit();
    input.focus();
  });
}

const header = (label?: string) => `<p>${NET}${label ? `<span class="badge">${esc(label)}</span>` : ""}</p>`;

// ---- /e/{event}: hold a spot ----------------------------------------------------------------------------------

async function eventPage(event: string) {
  const ev = await api(`/api/events/${encodeURIComponent(event)}`);
  const mine = store.rsvps()[event];
  show(`${header(ev.label)}<h1>${esc(ev.title)}</h1>
    <p class="soft">${esc(clock(ev.start))}${ev.place ? ` · ${esc(ev.place)}` : ""}<br>Hosted by ${esc(ev.host.name)} · ${ev.spotsLeft} of ${ev.spots} spots left</p>
    <div class="card"><p class="big">${ckb(ev.deposit)}</p><p class="soft">Deposit, locked in your wallet and not spent. This is test money.</p>
      <ul class="rule">${(ev.rule as string[]).map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
      <p class="soft">Grace time after the start: ${ev.graceMin} min. Free cancel until ${ev.freeCancelH} h before.</p></div>
    <p class="soft">${esc(ev.host.refundsWaiting.count > 0 ? `Refunds waiting on this host: ${ev.host.refundsWaiting.count} (oldest ${ev.host.refundsWaiting.oldestHours} h)` : "Refunds waiting on this host: 0")}</p>
    <button class="primary" id="hold">${mine ? "Continue with my spot" : "Hold my spot"}</button><p class="err" id="err"></p>`);
  (document.getElementById("hold") as HTMLButtonElement).onclick = async (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    b.disabled = true;
    try {
      if (mine) return go(`/app/lock/${mine}`);
      const r = await api(`/api/events/${encodeURIComponent(event)}/rsvp`, { guestRef: `web-${crypto.randomUUID()}`, label: ev.label === "JUDGE" ? "JUDGE" : "PUBLIC" });
      store.remember(event, r.id);
      go(`/app/lock/${r.id}`);
    } catch (error) {
      document.getElementById("err")!.textContent = failure(error);
      b.disabled = false;
    }
  };
}

// ---- /app/lock/{rsvp}: wallet, deposit, locked ----------------------------------------------------------------

async function lockPage(rsvpId: string) {
  const mine = generation;
  let r = await api(`/api/rsvps/${rsvpId}`);
  const ev = await api(`/api/events/${encodeURIComponent(r.event)}`);
  store.remember(r.event, rsvpId);
  const lockedScreen = (view: Record<string, any>) => {
    const w = stateWords(view.state, view.decision, view.refundWaiting);
    const stateClass = view.state.startsWith("released") ? "released" : view.state.startsWith("claimed") ? "paid" : "locked";
    show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card state-${stateClass}"><p class="big">${esc(w.title)}</p><p>${esc(w.body)}</p>
      <p class="soft">${ckb(ev.deposit)} · ${esc(clock(ev.start))}</p></div>
      ${view.state === "locked" && !view.decision ? `<a class="button primary" data-go href="/app/here/${encodeURIComponent(r.event)}">I'm at the door</a>
      ${view.refundBy ? `<p class="soft">If nobody decides, it comes back on its own by ${esc(clock(view.refundBy))}.</p>` : ""}` : ""}`);
  };
  if (r.state !== "booked" && r.state !== "waiting_lock") return lockedScreen(r);

  const w = await needWallet(ev.title);
  if (mine !== generation) return;
  const say = (text: string, error = false) => show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p class="${error ? "err" : ""}">${esc(text)}</p>${error ? '<button class="primary" id="retry">Try again</button>' : ""}</div>`);
  try {
    if ((await w.balanceCkb()) < 220) {
      say("Getting test coins (TEST money, no value)");
      await w.getTestCoins();
    }
    await w.ready((t) => mine === generation && say(t));
    say("Asking the host for the deposit");
    let prep = await api(`/api/rsvps/${rsvpId}/prepare`, {});
    for (let i = 0; i < 100 && !prep.invoice; i++) {
      say(prep.hostMakesInvoice ? "Waiting for the host's wallet to open" : "Getting the deposit ready");
      await sleep(3000);
      prep = await api(`/api/rsvps/${rsvpId}/prepare`, {});
    }
    if (!prep.invoice) throw new Error("The host's wallet has not opened yet. Your spot is kept. Try again later.");
    say(`Locking ${ckb(ev.deposit)}`);
    await w.lock(prep.invoice);
    for (let i = 0; i < 80; i++) {
      r = await api(`/api/rsvps/${rsvpId}/paid`, {});
      if (r.state === "locked") break;
      await sleep(1000);
    }
    if (r.state !== "locked") throw new Error("The deposit has not shown up on the host's side yet. Nothing more is taken. Try again in a minute.");
    lockedScreen(r);
  } catch (error) {
    say(failure(error), true);
    const retry = document.getElementById("retry");
    if (retry) retry.onclick = () => void lockPage(rsvpId);
  }
}

// ---- /app/here/{event}: the door --------------------------------------------------------------------------------

async function herePage(event: string) {
  const mine = generation;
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
  if (mine !== generation) return;
  const progress = (text: string) => mine === generation && show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p>${esc(text)}</p></div>`);
  progress("Opening your wallet…");
  try {
    await w.ready(progress);
  } catch (error) {
    progress(failure(error));
    return;
  }

  const checkIn = async (pass: DoorPass) => {
    const t0 = Date.now();
    show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p class="big">Checking in…</p></div>`);
    view = await api(`/api/rsvps/${rsvpId}/checkin`, { pass });
    const decided = stateWords(view.state, view.decision, view.refundWaiting);
    show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card state-released"><p class="big">${esc(decided.title)}</p><p>Taking your ${ckb(ev.deposit)} back into your wallet…</p></div>`);
    await w.takeBack(view.hash);
    const seconds = ((Date.now() - t0) / 1000).toFixed(1);
    for (let i = 0; i < 20 && !view.state.startsWith("released"); i++) {
      await sleep(500);
      view = await api(`/api/rsvps/${rsvpId}`);
    }
    show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card state-released"><p class="big">Released. ${ckb(ev.deposit)} is back</p>
      <p>It is in your wallet again. From the scan to the money back: ${seconds} s.</p></div>`);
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

// ---- /app/host/{event}/door: the code on the host's screen -------------------------------------------------------

async function doorPage(event: string) {
  const mine = generation;
  const ev = await api(`/api/events/${encodeURIComponent(event)}`);
  show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><p class="soft">Guests scan this with their phone camera. The code changes every 30 seconds.</p>
    <div class="card qr" id="qr"></div><div class="bar"><div id="left" style="width:100%"></div></div><p class="soft" id="note"></p>`);
  let pass: DoorPass | undefined;
  while (mine === generation) {
    const now = Date.now();
    if (!pass || now - pass.t > 28_000) {
      try {
        pass = await api<DoorPass>(`/api/ours/events/${encodeURIComponent(event)}/door`);
        const qr = qrcode(0, "M");
        qr.addData(doorLink(location.origin, pass));
        qr.make();
        document.getElementById("qr")!.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
        document.getElementById("note")!.textContent = "";
      } catch (error) {
        document.getElementById("note")!.textContent = failure(error);
      }
    }
    if (pass) (document.getElementById("left") as HTMLElement).style.width = `${Math.max(0, 100 - ((Date.now() - pass.t) / 30_000) * 100)}%`;
    await sleep(500);
  }
}

// ---- /app/rsvp/{id} ----------------------------------------------------------------------------------------------

async function rsvpPage(id: string) {
  const r = await api(`/api/rsvps/${id}`);
  go(`/app/lock/${id}?from=${r.state}`);
}

async function render() {
  generation++;
  const route: Route = parseRoute(location.pathname);
  try {
    if (route.page === "event") await eventPage(route.event);
    else if (route.page === "lock") await lockPage(route.rsvp);
    else if (route.page === "here") await herePage(route.event);
    else if (route.page === "door") await doorPage(route.event);
    else if (route.page === "rsvp") await rsvpPage(route.rsvp);
    else show(`${header()}<h1>SHOWUP</h1><p>RSVP deposits on Fiber. Open an event link to hold a spot.</p>`);
  } catch (error) {
    show(`${header()}<h1>SHOWUP</h1><div class="card"><p class="err">${esc(failure(error))}</p></div>`);
  }
}

void render();
