// What every screen shares: the page, plain text helpers, the wallet's PIN screen, and moving between screens.
import { api, ApiError } from "./api.js";
import { BrowserWallet, WrongPin, hasWallet, type Role } from "./wallet.js";

export const root = document.getElementById("root")!;
/** A time mark in the browser's console, for measuring a flow from outside. */
export const lap = (what: string) => console.info(`[timing] ${what} ${Math.round(performance.now())}`);
export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const NET = `<span class="badge net">CKB testnet</span>`;

export const wallets: Partial<Record<Role, BrowserWallet>> = {};
let generation = 0;
export const currentGeneration = () => generation;
export const nextGeneration = () => ++generation;

export const store = {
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

let renderer: () => Promise<void> = async () => undefined;
export const setRenderer = (fn: () => Promise<void>) => (renderer = fn);
export function go(path: string) {
  history.pushState({}, "", path);
  void renderer();
}
document.addEventListener("click", (e) => {
  const a = (e.target as HTMLElement).closest("a[data-go]") as HTMLAnchorElement | null;
  if (a) {
    e.preventDefault();
    go(a.getAttribute("href")!);
  }
});
window.addEventListener("popstate", () => void renderer());

export const show = (html: string) => (root.innerHTML = html);
export const failure = (error: unknown) => {
  if (error instanceof ApiError || error instanceof Error) return error.message;
  // Something that is not an Error (a library can throw plain objects): its own words if it has any, and a note in the console.
  console.error("[error]", error);
  const words = (error as { message?: unknown } | null)?.message;
  return typeof words === "string" && words ? words : "Something went wrong. Nothing was charged.";
};

// An open wallet stays open for 30 minutes in this browser tab (and a tab it opens), so a reload does not ask again.
const OPEN_FOR_MS = 30 * 60 * 1000;
const keepOpen = (role: Role, pin: string) => {
  try {
    sessionStorage.setItem(`showup-open-${role}`, JSON.stringify({ pin, until: Date.now() + OPEN_FOR_MS }));
  } catch {
    /* the PIN is simply asked again */
  }
};
async function reopen(role: Role): Promise<BrowserWallet | undefined> {
  try {
    const kept = JSON.parse(sessionStorage.getItem(`showup-open-${role}`) ?? "null") as { pin: string; until: number } | null;
    if (!kept || kept.until < Date.now() || !hasWallet(role)) return undefined;
    const w = await BrowserWallet.unlock(kept.pin, role);
    keepOpen(role, kept.pin);
    return w;
  } catch {
    sessionStorage.removeItem(`showup-open-${role}`);
    return undefined;
  }
}

/** Asks for the PIN (new wallet: choose one) and returns the open wallet. */
export async function needWallet(title: string, role: Role = "guest", intro = ""): Promise<BrowserWallet> {
  const open = wallets[role];
  if (open) return open;
  const kept = await reopen(role);
  if (kept) {
    wallets[role] = kept;
    return kept;
  }
  const mine = generation;
  const fresh = !hasWallet(role);
  return new Promise((resolve) => {
    show(`<h1>${esc(title)}</h1>${intro}
      <div class="card"><p>${fresh ? "Choose a six-digit PIN. It opens your wallet on this phone. We never see it." : "Enter your six-digit PIN."}</p>
      <input class="pin" id="pin" inputmode="numeric" autocomplete="off" maxlength="6" placeholder="••••••" aria-label="PIN">
      <button class="primary" id="ok">${fresh ? "Make my wallet" : "Open my wallet"}</button>
      ${fresh && role === "guest" ? `<button id="judge" hidden>Use a ready test wallet</button><p class="soft" id="judge-note" hidden>Judge test wallets are made by our server and handed to your browser. Your own wallet is always made in your browser.</p>` : ""}
      <p class="err" id="err"></p></div>`);
    const input = document.getElementById("pin") as HTMLInputElement;
    const button = document.getElementById("ok") as HTMLButtonElement;
    const err = document.getElementById("err")!;
    const submit = async () => {
      button.disabled = true;
      err.textContent = "";
      try {
        const w = fresh ? await BrowserWallet.create(input.value, role) : await BrowserWallet.unlock(input.value, role);
        wallets[role] = w;
        keepOpen(role, input.value);
        if (mine === generation) resolve(w);
      } catch (error) {
        err.textContent = error instanceof WrongPin ? error.message : failure(error);
        button.disabled = false;
      }
    };
    button.onclick = () => void submit();
    const judge = document.getElementById("judge") as HTMLButtonElement | null;
    if (judge) {
      void api<{ ready: number }>("/api/judge/status").then((st) => {
        if (st.ready > 0) {
          judge.hidden = false;
          document.getElementById("judge-note")!.hidden = false;
        }
      }).catch(() => undefined);
      judge.onclick = async () => {
        judge.disabled = true;
        button.disabled = true;
        err.textContent = "";
        try {
          lap("judge: asking for a wallet");
          const bundle = await api<{ key: string; tenantId: string; channelId: string; backup: string; password: string }>("/api/judge/take", {});
          lap("judge: wallet received");
          const w = await BrowserWallet.fromHandover(bundle, input.value);
          lap("judge: wallet imported");
          wallets[role] = w;
          keepOpen(role, input.value);
          if (mine === generation) resolve(w);
        } catch (error) {
          err.textContent = failure(error);
          judge.disabled = false;
          button.disabled = false;
        }
      };
    }
    input.onkeydown = (e) => {
      if (e.key === "Enter") void submit();
    };
    input.focus();
  });
}

export const header = (label?: string) => `<p>${NET}${label ? `<span class="badge">${esc(label)}</span>` : ""}</p>`;

