// Lightning test lane: a guest who has only a Lightning wallet locks a SHOWUP deposit through Fiber's cross-chain hub (CCH).
// Bitcoin side: a private regtest network (guest LND "bob", hub LND "ingrid"). CKB side: a local CKB network, where the hub node
// pays the host's Fiber hold invoice in wrapped BTC (1 unit = 1 sat). Fiber's hub pairs a CKB devnet invoice only with a regtest
// Lightning invoice and a CKB testnet invoice only with a Bitcoin testnet one, so a regtest lane runs on the local CKB network.
// Deposit 1: the guest comes; the host releases it at the door (cancel), and the Lightning payment must fail back to the guest.
// Deposit 2: the guest does not come; it is claimed (settle with the secret), and the Lightning payment completes.
//   node lightning-lane.mjs > evidence/lightning-lane.json
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const run = promisify(execFile);

const HOST = process.env.HOST_RPC ?? "http://127.0.0.1:21768";
const CCH = process.env.CCH_RPC ?? "http://127.0.0.1:21758";
const LANE = process.env.LANE ?? "/opt/showup/ln-lane";
const AMOUNT = BigInt(process.env.AMOUNT ?? 10000);
const WRAPPED = { code_hash: "0x6283a479a3cf5d4276cd93594de9f1827ab9b55c7b05b3d28e4c2e0a696cfefd", hash_type: "type", args: "0x4472b33b4e1845ebe82f2ce5f511bbe012f144c5f3d7b539909adffc83ccda61" };

let id = 0;
async function rpc(url, method, params = {}) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params: [params] }) });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${JSON.stringify(body.error)}`);
  return body.result;
}
const hex = (n) => "0x" + BigInt(n).toString(16);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => "0x" + createHash("sha256").update(Buffer.from(s.slice(2), "hex")).digest("hex");
const ln = (who, port, ...a) => run(`${LANE}/bin/lncli`, ["-n", "regtest", `--lnddir=${LANE}/lnd-init/lnd-${who}`, "--no-macaroons", `--rpcserver=localhost:${port}`, ...a], { maxBuffer: 1 << 24 }).then((r) => r.stdout);
const bob = (...a) => ln("bob", 11009, ...a);
const ingrid = (...a) => ln("ingrid", 10009, ...a);
const bobBalance = async () => BigInt(JSON.parse(await bob("channelbalance")).local_balance.sat);
const bobPayment = async (h) => (JSON.parse(await bob("listpayments", "--include_incomplete", "--max_payments=1000")).payments.find((x) => "0x" + x.payment_hash === h) || {}).status || "none";
const hostInvoice = async (h) => (await rpc(HOST, "get_invoice", { payment_hash: h })).status;
async function waitFor(fn, wanted, ms) {
  const t = Date.now();
  for (;;) {
    const v = await fn().catch(() => "error");
    if (wanted.includes(v)) return { value: v, ms: Date.now() - t };
    if (Date.now() - t > ms) return { value: v, ms: Date.now() - t, timedOut: true };
    await sleep(200);
  }
}

const report = { lane: "Lightning test lane", bitcoin: "private regtest network", ckb: "local CKB network (devnet)", asset: "wrapped BTC as a simple UDT on the local network (1 unit = 1 sat)", amountSats: Number(AMOUNT), startedAt: new Date().toISOString() };

// The guest's Lightning wallet gets test sats from the hub, as any Lightning user would hold sats.
if ((await bobBalance()) < AMOUNT * 4n) {
  const inv = JSON.parse(await bob("addinvoice", "--amt=200000"));
  await ingrid("payinvoice", "--force", "--json", inv.payment_request);
}
const before = await bobBalance();
report.guestLightningSatsBefore = Number(before);

async function lock(label) {
  const secret = "0x" + randomBytes(32).toString("hex"); // held by the SHOWUP engine, never by the host
  const hash = sha(secret);
  const { invoice_address } = await rpc(HOST, "new_invoice", { amount: hex(AMOUNT), currency: "Fibd", description: `SHOWUP deposit: ${label}`, payment_hash: hash, hash_algorithm: "sha256", udt_type_script: WRAPPED, expiry: hex(86400) });
  const order = await rpc(CCH, "receive_btc", { fiber_pay_req: invoice_address });
  const lnInvoice = order.incoming_invoice?.Lightning;
  const t = Date.now();
  const pay = bob("payinvoice", "--force", "--timeout=3600s", "--json", lnInvoice).then((o) => ({ ok: true }), (e) => ({ ok: false, out: String(e.stderr || e.message).slice(-160) }));
  const locked = await waitFor(() => hostInvoice(hash), ["Received", "Paid", "Cancelled"], 120_000);
  return { label, secret, hash, pay, lockMs: Date.now() - t, hostInvoice: locked.value, order: { amountSats: Number(order.amount_sats), feeSats: Number(order.fee_sats), expirySeconds: Number(order.expiry_delta_seconds) } };
}

const came = await lock("guest came");
const noShow = await lock("guest did not come");
report.locks = [came, noShow].map((d) => ({ label: d.label, hostInvoice: d.hostInvoice, lockMs: d.lockMs, cchOrder: d.order }));
report.guestLightningWhileLocked = { came: await bobPayment(came.hash), noShow: await bobPayment(noShow.hash), satsDelta: Number((await bobBalance()) - before) };

// Door: the guest came, so the deposit is released (the hold invoice is cancelled).
let t = Date.now();
await rpc(HOST, "cancel_invoice", { payment_hash: came.hash }).catch((e) => (report.cancelError = e.message));
let back = await waitFor(() => bobPayment(came.hash), ["FAILED", "SUCCEEDED"], 20_000);
report.releaseNeededHubCancel = back.timedOut === true;
if (back.timedOut) {
  // Fiber issue #931: the hub marks its order failed but leaves its Lightning hold invoice accepted until it expires.
  // The hub operator cancels it, which returns the guest's sats at once.
  await ingrid("cancelinvoice", came.hash.slice(2)).catch((e) => (report.hubCancelError = String(e.stderr || e.message).slice(0, 160)));
  back = await waitFor(() => bobPayment(came.hash), ["FAILED", "SUCCEEDED"], 120_000);
}
report.release = { guestLightningPayment: back.value, msFromDoorToSatsBack: Date.now() - t, payResult: await came.pay };

// After the grace time: the guest did not come, so the deposit is claimed with the secret.
t = Date.now();
await rpc(HOST, "settle_invoice", { payment_hash: noShow.hash, payment_preimage: noShow.secret }).catch((e) => (report.settleError = e.message));
const claimed = await waitFor(() => bobPayment(noShow.hash), ["SUCCEEDED", "FAILED"], 120_000);
report.claim = { guestLightningPayment: claimed.value, ms: Date.now() - t, payResult: await noShow.pay, hostInvoice: await hostInvoice(noShow.hash) };

await sleep(2000);
const after = await bobBalance();
report.guestLightningSatsAfter = Number(after);
report.guestPaidOnlyTheNoShow = Number(before - after);
report.cchOrders = {
  came: (await rpc(CCH, "get_cch_order", { payment_hash: came.hash }).catch((e) => ({ status: e.message }))).status,
  noShow: (await rpc(CCH, "get_cch_order", { payment_hash: noShow.hash }).catch((e) => ({ status: e.message }))).status,
};
report.passed = came.hostInvoice === "Received" && noShow.hostInvoice === "Received" && back.value === "FAILED" && claimed.value === "SUCCEEDED";
report.finishedAt = new Date().toISOString();
console.log(JSON.stringify(report, null, 2));
process.exit(report.passed ? 0 : 1);
