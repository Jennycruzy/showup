// After a deploy: asks the hosted site the questions a visitor's browser would, and says plainly what is wrong.
//   node scripts/smoke-live.mjs [https://site]      (default: the hosted test site)
// Exit code 0 only when every check passed.
import { pathToFileURL } from "node:url";

export const DEFAULT_SITE = "https://showup.38-49-216-59.sslip.io";

/** The checks, as data: where to ask and what a good answer looks like. */
export const CHECKS = [
  { name: "the front page opens", path: "/", ok: (r) => r.status === 200 && /text\/html/.test(r.type) },
  { name: "the app opens, with or without the closing slash", path: "/app", ok: (r) => r.status === 200 && /text\/html/.test(r.type) },
  { name: "the judge page opens", path: "/try", ok: (r) => r.status === 200 && /text\/html/.test(r.type) },
  { name: "the proof page opens", path: "/proof", ok: (r) => r.status === 200 && /text\/html/.test(r.type) },
  { name: "the server is up and the keeper is running", path: "/api/health", ok: (r) => r.status === 200 && r.json?.ok === true && r.json?.keeper === "ok" },
  { name: "the network is named on the money screens", path: "/api/network", ok: (r) => r.status === 200 && r.json?.label === "CKB testnet" },
  { name: "the key that signs release notices is published", path: "/.well-known/showup-engine.json", ok: (r) => r.status === 200 && typeof r.json?.publicKey === "string" && r.json.publicKey.length >= 32 },
  { name: "an unknown event is refused with a plain sentence", path: "/api/events/does-not-exist", ok: (r) => r.status >= 400 && r.status < 500 && typeof r.json?.message === "string" },
  { name: "the wallet's node answers over the same address", path: "/lsp/rpc", method: "POST", body: { jsonrpc: "2.0", id: 1, method: "lsp_get_status", params: [] }, ok: (r) => r.status > 0 && r.status < 500 },
];

export async function runCheck(site, check, fetcher = fetch) {
  const started = Date.now();
  try {
    const res = await fetcher(site + check.path, {
      method: check.method ?? "GET",
      redirect: "follow",
      headers: check.body ? { "content-type": "application/json" } : {},
      body: check.body ? JSON.stringify(check.body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const type = res.headers.get("content-type") ?? "";
    const json = /json/.test(type) ? await res.json().catch(() => undefined) : undefined;
    const ok = Boolean(check.ok({ status: res.status, type, json }));
    return { name: check.name, ok, ms: Date.now() - started, detail: ok ? "" : `answered ${res.status}` };
  } catch (error) {
    return { name: check.name, ok: false, ms: Date.now() - started, detail: `no answer: ${error?.message ?? error}` };
  }
}

export async function smoke(site, fetcher = fetch) {
  const rows = [];
  for (const check of CHECKS) rows.push(await runCheck(site, check, fetcher));
  return rows;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const site = (process.argv[2] ?? DEFAULT_SITE).replace(/\/$/, "");
  const rows = await smoke(site);
  for (const r of rows) console.log(`${r.ok ? "PASS" : "FAIL"}: ${r.name} (${r.ms} ms)${r.detail ? ` - ${r.detail}` : ""}`);
  const failed = rows.filter((r) => !r.ok).length;
  console.log(failed === 0 ? `All ${rows.length} checks passed on ${site}` : `${failed} of ${rows.length} checks failed on ${site}`);
  process.exit(failed === 0 ? 0 : 1);
}
