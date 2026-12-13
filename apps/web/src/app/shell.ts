// What every screen shares: the page, plain text helpers, the wallet's PIN screen, and moving between screens.
import { ApiError } from "./api.js";
import { BrowserWallet, WrongPin, hasWallet, type Role } from "./wallet.js";

export const root = document.getElementById("root")!;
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
export const failure = (error: unknown) => (error instanceof ApiError || error instanceof Error ? error.message : "Something went wrong. Nothing was charged.");

/** Asks for the PIN (new wallet: choose one) and returns the open wallet. */
export function needWallet(title: string, role: Role = "guest"): Promise<BrowserWallet> {
  const open = wallets[role];
  if (open) return Promise.resolve(open);
  const mine = generation;
  const fresh = !hasWallet(role);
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
        const w = fresh ? await BrowserWallet.create(input.value, role) : await BrowserWallet.unlock(input.value, role);
        wallets[role] = w;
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

export const header = (label?: string) => `<p>${NET}${label ? `<span class="badge">${esc(label)}</span>` : ""}</p>`;

