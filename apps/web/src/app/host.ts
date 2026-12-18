// The host's screens: make an event, show the door code, watch the guest list. The host's wallet stays open on these pages,
// because it has to take each deposit and sign every release.
import qrcode from "qrcode-generator";
import { processHostTasks, type HostTask, type PayoutTask } from "@showup/wallet";
import { api, ApiError } from "./api.js";
import { clock, doorLink, stateWords, type DoorPass, type Route } from "./logic.js";
import { formProblem } from "./form.js";
import { currentGeneration, esc, failure, go, header, needWallet, show, sleep } from "./shell.js";
import type { BrowserWallet } from "./wallet.js";

const HOST_ID = "showup-host-id";
const EVENTS = "showup-host-events";
const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* the host can still work; the page will ask again next time */
  }
};
const hostId = () => read(HOST_ID);
const myEvents = (): string[] => {
  try {
    return JSON.parse(read(EVENTS) ?? "[]") as string[];
  } catch {
    return [];
  }
};

/** The host's wallet, with test coins and its channel, and the host made known to the engine. Returns the host id. */
async function readyHost(w: BrowserWallet, say: (t: string) => void, name?: string): Promise<string> {
  let pendingToken: string | undefined;
  let id = hostId();
  const sendToken = async (token: string) => {
    if (id) await api(`/api/hosts/${id}/wallet`, { token }, w.hostAuth(id)).catch(() => undefined);
    else pendingToken = token;
  };
  w.onToken = (t) => void sendToken(t);
  if (!w.cameWithChannel && (await w.balanceCkb()) < 220) {
    say("Getting test coins (TEST money, no value)");
    await w.getTestCoins(say);
  }
  await w.ready(say);
  if (!id) {
    const doorPub = (await import("@showup/engine/src/browser.js")).publicKeyOf(w.doorSecret!);
    id = (await api<{ id: string }>("/api/hosts", { name: name ?? "A host", doorPub })).id;
    write(HOST_ID, id);
    if (pendingToken) await sendToken(pendingToken);
  }
  return id;
}

/** The host's wallet round: while a host page is open, the wallet makes invoices and signs releases and payouts. */
function startRound(w: BrowserWallet, id: string, mine: number, status: (text: string) => void): void {
  const api_ = {
    tasks: async () => ((await api<{ tasks: HostTask[] }>(`/api/hosts/${id}/tasks`, undefined, w.hostAuth(id))).tasks ?? []) as HostTask[],
    done: async (rsvp: string, kind: HostTask["kind"], invoice?: string) => void (await api(`/api/hosts/${id}/tasks/done`, { rsvp, kind, invoice }, w.hostAuth(id))),
    payouts: async () => ((await api<{ payouts: PayoutTask[] }>(`/api/hosts/${id}/tasks`, undefined, w.hostAuth(id))).payouts ?? []) as PayoutTask[],
    payoutDone: async (payoutId: number) => void (await api(`/api/hosts/${id}/payouts/done`, { id: payoutId }, w.hostAuth(id))),
  };
  void (async () => {
    while (mine === currentGeneration()) {
      try {
        const r = await processHostTasks(api_, w.asHostWallet());
        const waiting = r.waiting.length;
        status(`Your wallet is open${waiting ? `. ${waiting} waiting for a deposit to arrive` : ""}.`);
      } catch (error) {
        status(`Your wallet is open, but the last check failed: ${failure(error)}`);
      }
      await sleep(2000);
    }
  })();
}

export async function renderHost(route: Route): Promise<void> {
  if (route.page === "hostnew") return hostNew();
  if (route.page === "hostevent") return guestList(route.event);
  if (route.page === "door") return doorPage(route.event);
}

// ---- /app/host/new ----------------------------------------------------------------------------------------------

const localTime = (ms: number) => {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
};

async function hostNew() {
  const mine = currentGeneration();
  const w = await needWallet("Host an event", "host", `<div class="card"><p><strong>What you get as a host</strong></p><ul><li>Guests lock a deposit when they RSVP. It stays in their own wallet, so free events stop losing seats to people who never come.</li><li>A door code that changes every 30 seconds checks them in, and their money is back in seconds.</li><li>No-show deposits come to your wallet after the grace time; by default half of each is shared with the guests who came.</li><li>Already on Luma? Paste the link and the event fills itself in.</li></ul><p class="soft">Your host wallet lives in this browser, opened by a PIN you choose. Test network, test coins.</p></div>`);
  if (mine !== currentGeneration()) return;
  show(`${header()}<h1>New event</h1>
    <div class="card"><label>Already on Luma? Paste the event link<input id="luma" inputmode="url" placeholder="https://luma.com/abc123"></label>
    <button id="import">Fill from Luma</button><p class="soft" id="lumasay"></p></div>
    <div class="card"><label>Your name or group<input id="name" value="" placeholder="Tunde's Builders Meetup"></label>
    <label>Event title<input id="title" placeholder="Monthly meetup"></label>
    <label>Place<input id="place" placeholder="Lagos"></label>
    <label>Starts<input id="start" type="datetime-local" value="${localTime(Date.now() + 3 * 3600_000)}"></label>
    <label>Spots<input id="spots" type="number" min="1" value="20"></label>
    <label>Deposit (CKB, test money)<input id="deposit" type="number" min="1" value="10"></label>
    <label>Grace time after the start (minutes)<input id="grace" type="number" min="0" value="30"></label>
    <label>Free cancel until (hours before the start)<input id="free" type="number" min="0" value="1"></label>
    <label>No-show deposits go to<select id="noshow"><option value="half" selected>Half to the guests who came, half to me</option><option value="came">The guests who came</option><option value="me">Me</option></select></label>
    <label class="check"><input type="checkbox" id="trusted"> Trusted guests: halve the deposit for guests with a good show-up record (stamps from 2 other established hosts)</label>
    <label>Lock closes (minutes before the start)<input id="lockclose" type="number" min="1" max="240" value="15"></label>
    <label>Door opens (minutes before the start)<input id="dooropen" type="number" min="0" max="180" value="180"></label>
    <button class="primary" id="make">Make the event</button><p class="err" id="err"></p><p class="soft" id="say"></p></div>`);
  const val = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
  const put = (id: string, v: string) => ((document.getElementById(id) as HTMLInputElement).value = v);
  (document.getElementById("import") as HTMLButtonElement).onclick = async (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    const say = (t: string) => (document.getElementById("lumasay")!.textContent = t);
    b.disabled = true;
    say("Reading the page");
    try {
      const ev = await api<{ title: string; start: number; place: string }>("/api/import/luma", { url: val("luma") });
      put("title", ev.title);
      if (ev.place) put("place", ev.place);
      put("start", localTime(ev.start));
      say("Filled in the title, start and place. Check them, then set the deposit.");
    } catch (error) {
      say(failure(error));
    }
    b.disabled = false;
  };
  (document.getElementById("make") as HTMLButtonElement).onclick = async (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    const problem = formProblem(val);
    document.getElementById("err")!.textContent = problem ?? "";
    if (problem) return;
    b.disabled = true;
    const say = (t: string) => (document.getElementById("say")!.textContent = t);
    try {
      const id = await readyHost(w, say, val("name") || "A host");
      say("Making the event");
      const ev = await api<{ id: string }>(`/api/hosts/${id}/events`, { title: val("title"), place: val("place"), start: new Date(val("start")).getTime(), spots: Number(val("spots")), deposit: Number(val("deposit")), graceMin: Number(val("grace")), freeCancelH: Number(val("free")), noShowTo: (document.getElementById("noshow") as HTMLSelectElement).value, lockCloseMin: Number(val("lockclose")), doorOpenMin: Number(val("dooropen")), trusted: (document.getElementById("trusted") as HTMLInputElement).checked ? "half" : "off" }, w.hostAuth(id));
      write(EVENTS, JSON.stringify([...new Set([...myEvents(), ev.id])]));
      go(`/app/host/${ev.id}`);
    } catch (error) {
      document.getElementById("err")!.textContent = failure(error);
      b.disabled = false;
    }
  };
}

// ---- /app/host/{event}: the guest list ------------------------------------------------------------------------

interface Guest {
  id: string;
  label: string;
  state: string;
  decision: string | null;
  refundWaiting: boolean;
}

async function guestList(event: string) {
  const mine = currentGeneration();
  const ev = await api(`/api/events/${encodeURIComponent(event)}`);
  const hostInfo = await api<{ ours: boolean }>(`/api/hosts/${encodeURIComponent(ev.host.id)}/public`).catch(() => ({ ours: false }));
  if (hostInfo.ours) return oursGuestList(event, ev, mine);
  const w = await needWallet(ev.title, "host");
  if (mine !== currentGeneration()) return;
  show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p>Opening your wallet…</p></div>`);
  let id: string;
  try {
    id = await readyHost(w, (t) => mine === currentGeneration() && show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p>${esc(t)}</p></div>`));
  } catch (error) {
    show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p class="err">${esc(failure(error))}</p></div>`);
    return;
  }
  if (id !== ev.host.id) {
    show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p class="err">This event belongs to another host.</p></div>`);
    return;
  }
  const origin = location.origin;
  show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><p class="soft">${esc(clock(ev.start))}${ev.place ? ` · ${esc(ev.place)}` : ""}</p>
    <div class="card"><p class="soft" id="round">Your wallet is opening…</p>
      <a class="button primary" data-go href="/app/host/${encodeURIComponent(event)}/door">Show the door code</a>
      <p class="soft">Guests RSVP at <a href="${origin}/e/${encodeURIComponent(event)}">${esc(origin)}/e/${esc(event)}</a></p></div>
    <h2>No-show money</h2><div id="split" class="card soft">Shared once every deposit is decided.</div>
    <h2>Guests</h2><div id="list" class="soft">Nobody yet.</div>`);
  startRound(w, id, mine, (t) => {
    const el = document.getElementById("round");
    if (el) el.textContent = t;
  });
  while (mine === currentGeneration()) {
    try {
      const { guests } = await api<{ guests: Guest[] }>(`/api/events/${encodeURIComponent(event)}/guests`, undefined, w.hostAuth(id));
      const sum = await api<Record<string, any>>(`/api/events/${encodeURIComponent(event)}/payouts`);
      const splitEl = document.getElementById("split");
      const exp = sum.expected as { pool: number; attendees: number; each: number } | null;
      if (splitEl && !sum.planned && exp) splitEl.innerHTML = `${exp.attendees} came; ${exp.pool} CKB from no-shows once your wallet has settled them, ${exp.each} CKB each.<br>Owed to guests: ${exp.each * exp.attendees} CKB · Paid: 0`;
      if (splitEl && sum.planned) splitEl.innerHTML = `${sum.attendees} came; ${sum.pool} CKB from no-shows, ${sum.each} CKB each.<br>Owed to guests: ${sum.owed} CKB · Sent: ${sum.sent} CKB · Paid: ${sum.paid} CKB`;
      const el = document.getElementById("list");
      if (!el) return;
      el.innerHTML = guests.length === 0 ? "Nobody yet." : guests.map((g, i) => row(g, i)).join("");
      guests.forEach((g, i) => {
        document.getElementById(`arrived-${i}`)?.addEventListener("click", () => void act(w, id, event, g, "arrived"));
        document.getElementById(`waive-${i}`)?.addEventListener("click", () => void act(w, id, event, g, "waive"));
      });
    } catch (error) {
      const el = document.getElementById("list");
      if (el) el.textContent = failure(error);
    }
    await sleep(2500);
  }
}

/** The host's side of an event we run (a judge's test event): our server holds this host's wallet, so no wallet is asked for. */
async function oursGuestList(event: string, ev: Record<string, any>, mine: number) {
  show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><p class="soft">${esc(clock(ev.start))}${ev.place ? ` · ${esc(ev.place)}` : ""}</p>
    <div class="card"><p class="soft">This is the host's side. We run this host for judges: our server holds its wallet, so you need no wallet here. "Arrived" releases a guest's deposit as a host's own tap would.</p>
      <a class="button primary" data-go href="/app/host/${encodeURIComponent(event)}/door">Show the door code</a></div>
    <h2>No-show money</h2><div id="split" class="card soft">Shared once every deposit is decided.</div>
    <h2>Guests</h2><div id="list" class="soft">Nobody yet.</div>`);
  while (mine === currentGeneration()) {
    try {
      const { guests } = await api<{ guests: Guest[] }>(`/api/ours/events/${encodeURIComponent(event)}/guests`);
      const sum = await api<Record<string, any>>(`/api/events/${encodeURIComponent(event)}/payouts`);
      const splitEl = document.getElementById("split");
      if (splitEl && sum.planned) splitEl.innerHTML = `${sum.attendees} came; ${sum.pool} CKB from no-shows, ${sum.each} CKB each.<br>Owed to guests: ${sum.owed} CKB · Sent: ${sum.sent} CKB · Paid: ${sum.paid} CKB`;
      const el = document.getElementById("list");
      if (!el) return;
      el.innerHTML = guests.length === 0 ? "Nobody yet." : guests.map((g, i) => row(g, i, false)).join("");
      guests.forEach((g, i) =>
        document.getElementById(`arrived-${i}`)?.addEventListener("click", async (e) => {
          (e.currentTarget as HTMLButtonElement).disabled = true;
          await api(`/api/ours/rsvps/${encodeURIComponent(g.id)}/arrived`, {}).catch((error) => alert(failure(error)));
        }),
      );
    } catch (error) {
      const el = document.getElementById("list");
      if (el) el.textContent = failure(error);
    }
    await sleep(2500);
  }
}

const row = (g: Guest, i: number, canWaive = true) => {
  const words = stateWords(g.state, g.decision, g.refundWaiting);
  const open = g.state === "locked" && !g.decision;
  return `<div class="card"><p><strong>Guest ${i + 1}</strong> <span class="badge">${esc(g.label)}</span> · ${esc(words.title)}</p>
    ${open ? `<button class="primary" id="arrived-${i}">Arrived</button>${canWaive ? `<button id="waive-${i}">Waive the deposit</button>` : ""}` : ""}</div>`;
};

async function act(w: BrowserWallet, id: string, event: string, g: Guest, what: "arrived" | "waive") {
  try {
    if (what === "arrived") await api(`/api/rsvps/${g.id}/arrived`, { mark: w.arrivedMark(event, g.id) }, w.hostAuth(id));
    else await api(`/api/rsvps/${g.id}/waive`, {}, w.hostAuth(id));
  } catch (error) {
    alert(failure(error));
  }
}

// ---- /app/host/{event}/door: the code on the host's screen ----------------------------------------------------------

async function doorPage(event: string) {
  const mine = currentGeneration();
  const ev = await api(`/api/events/${encodeURIComponent(event)}`);
  const hostInfo = await api<{ ours: boolean }>(`/api/hosts/${encodeURIComponent(ev.host.id)}/public`);
  let signer: ((now: number) => Promise<DoorPass>) | undefined;
  let roundStatus: (t: string) => void = () => undefined;
  if (hostInfo.ours) {
    // A host we run: the server holds its door key and the wallet.
    signer = async () => api<DoorPass>(`/api/ours/events/${encodeURIComponent(event)}/door`);
  } else {
    const w = await needWallet(ev.title, "host");
    if (mine !== currentGeneration()) return;
    show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p>Opening your wallet…</p></div>`);
    let id: string;
    try {
      id = await readyHost(w, () => undefined);
    } catch (error) {
      show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p class="err">${esc(failure(error))}</p></div>`);
      return;
    }
    if (id !== ev.host.id) {
      show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><div class="card"><p class="err">This event belongs to another host.</p></div>`);
      return;
    }
    signer = async () => w.doorPass(event);
    roundStatus = (t) => {
      const el = document.getElementById("round");
      if (el) el.textContent = t;
    };
    show("");
    startRound(w, id, mine, (t) => roundStatus(t));
  }
  show(`${header(ev.label)}<h1>${esc(ev.title)}</h1><p class="soft">Guests scan this with their phone camera. The code changes every 30 seconds.</p>
    <div class="card qr" id="qr"></div><div class="bar"><div id="left" style="width:100%"></div></div><p class="soft" id="note"></p><p class="soft" id="round"></p>
    <p><button id="copylink">Copy door link</button> <a class="button" id="herelink" target="_blank" rel="opener" href="#">Check in from this computer</a></p>
    <a class="button" data-go href="/app/host/${encodeURIComponent(event)}">Guest list</a>`);
  document.getElementById("copylink")?.addEventListener("click", async (e) => {
    const link = document.getElementById("qr")?.dataset.link;
    if (!link) return;
    await navigator.clipboard.writeText(link).catch(() => undefined);
    (e.currentTarget as HTMLButtonElement).textContent = "Copied. It works for 30 seconds";
  });
  let pass: DoorPass | undefined;
  while (mine === currentGeneration()) {
    if (!pass || Date.now() - pass.t > 28_000) {
      try {
        pass = await signer!(Date.now());
        const qr = qrcode(0, "M");
        const link = doorLink(location.origin, pass);
        qr.addData(link);
        qr.make();
        const el = document.getElementById("qr");
        if (el) {
          el.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
          el.dataset.link = link;
          const here = document.getElementById("herelink") as HTMLAnchorElement | null;
          if (here) here.href = link;
        }
        document.getElementById("note")!.textContent = "";
      } catch (error) {
        const el = document.getElementById("note");
        if (el) el.textContent = failure(error);
      }
    }
    const left = document.getElementById("left") as HTMLElement | null;
    if (left && pass) left.style.width = `${Math.max(0, 100 - ((Date.now() - pass.t) / 30_000) * 100)}%`;
    await sleep(500);
  }
}

export { ApiError };
