# What we found building on the Fiber wallet library

We built on `fiber-lsp-sdk` 0.1.1 and the node release 0.11.0-rc2. The library is young and does most of what it
promises. These are the places where it stopped us, why, and what we changed. Line numbers are in the published
package (`dist/client.js`) and in the node source at the release tag. Every change is a separate commit in
`packages/wallet/vendor`, so each one can be sent upstream on its own.

## 1. A host cannot hold a deposit it does not know the secret for

**What happens.** The host's wallet asks its signer to approve an invoice. The signer insists on seeing the secret
that belongs to the invoice's hash. A host that only knows the hash (our server keeps the secret until the rule says
to release it) cannot make the invoice.

**Where.** `crates/fiber-lsp-sdk/src/signer.rs:725-740` (`authorize_invoice`, "proof of possession"), called from
the wasm adapter at `wasm/src/lib.rs:387-390`. The adapter reports `invalid type: null, expected a string`.

**What we changed.** One new function, `authorize_hold_invoice`, that accepts an inbound authorization without the
secret. The secret is still required to release the payment (`authorize_preimage_release`). The stock check is
unchanged for normal invoices. Patch: `packages/wallet/vendor/signer/signer.patch` and `adapter.patch`, build script
and checksums next to them. Tests: three Rust tests in the same patch.

## 2. One open payment per wallet

**What happens.** The client refuses to start any operation while another payment or invoice is unfinished, and it
also needs the channel to have no transfers in flight. A host could hold one deposit at a time.

**Where.** `dist/client.js:1161-1170` (`paymentContext`) and `dist/verification.js:33-44` (`settled`).

**What we changed.** Invoices made from a hash run in a "hold mode": many can be open at once, and each one is
finished by looking at its own transfer, not at the whole channel. Payments a wallet sends are unchanged.

## 3. A refund that never arrives

**What happens.** After the host cancels, the guest's money stays locked, whether the guest's wallet is open or not.
The node waits for the guest to sign the removal, and the client approves a cancellation only after the node says
the payment failed.

**Where.** `dist/client.js:759-768` (approves only on `Failed`); the signer refuses a removal with no approval
(`crates/fiber-lsp-sdk/src/commitment.rs:500-504`). The signer already has `authorize_cancellation()`
(`signer.rs:755`); nothing calls it early.

**What we changed.** `approveRefund(paymentHash)` calls it as soon as the wallet knows the deposit was released.
Money is visible again 1.1 s later on the local network and 3.8 s later on the test network.

## 4. A cancel that arrives before its approval stops the wallet

**What happens.** A host whose wallet is open when its invoice is cancelled gets the signing request first and the
cancel second. The signer says `TLC removed without a locally authorized resolution` and the client stops.

**Where.** `dist/client.js:585` (`processChannelSignature`).

**What we changed.** That one error leaves the request waiting; the payment check that follows approves the
cancel and the request is picked up again.

## 5. A cancelled payment never counts as finished

**What happens.** The channel keeps listing a removed transfer until the next round of signing, so the record
never turns complete, and the wallet then refuses every new operation.

**Where.** `dist/client.js:820-825`.

**What we changed.** A cancelled payment or invoice is finished when the balances are back exactly where they
started, or, for a held invoice, when its own transfer is gone.

## 6. A wallet slows down as its history grows

**What we saw.** One guest and host pair doing release cycles one after another on the local network: a lock took
about 3 s the first time, 9 s the sixth, 13 s the tenth and 29 s the twenty-first. The saved wallet state grew about
110 KB per deposit (310 KB after one, 2.5 MB after twenty-one). On the test network the same pattern gave 7 s, 25 s
and 48 s.

**Cause (profiled).** Every call to the signer hands it the whole saved state, and the signer decodes all of it each
time. Decoding a stored public key means decompressing a curve point, so the cost grows with the number of stored
commitments. The profile of a ten deposit run: about 40% of all time inside the signer's curve arithmetic
(`__multi3`, `fe_sqrt`, point additions), 6% in `canonical` (`dist/utils.js:30`) and 3% in `bytesToHex`
(`dist/utils.js:10`). One lock and one release together make about 52 signer calls (14 signing rounds and 10 record
reads per step, counted in `devkit/src/calls.ts`).

**What we changed, in order of effect.**

1. The signer now keeps the decoded state in memory between calls. It is remembered for the exact stored bytes it
   came from and forgotten when the wallet locks or closes, so a call decodes only what changed. This removed the
   curve arithmetic that was 40% of all time. The change is `packages/wallet/vendor/signer/signer.patch`; all 85
   of the signer's own tests still pass with it. The signer's replay history (retired transfers and payments, about
   13 KB per deposit) is kept on purpose, because it is what stops an old transfer being replayed.
2. Saving a wallet's record compared the whole old record with the whole new one. The record has a counter that goes up
   on every save, and saves happen one at a time, so the counters are compared instead (`dist/storage.js`).
3. The list of records is asked for once per signer state, a step that only reads the signer no longer saves the wallet,
   and finished signing requests older than the last 50 are dropped (about 22 KB per deposit).

**Result (local network, one wallet pair, no saving by the test itself).** Lock time at deposit 1: 0.63 s. At deposit 20:
0.98 s. At deposit 50: 2.0 s. Before the changes: 3.1 s at deposit 1 and 29 s at deposit 21. What is left grows with the
wallet's own saved state (3.7 MB at deposit 50), so one wallet is still not flat.

**What we do about the rest.** A host's deposits go to a small set of receiving wallets, a new one every 8 deposits
(`packages/wallet/src/spread.ts`, a setting). They are one host to everyone else, and the no-show split is paid from all of them.
We measured lock times on the test network at 1, 5, 8, 10, 15, 20 and 25 deposits (`evidence/wallet-growth.json`): 2.9 s at the 8th, 4.2 s at the 10th, about 6 s from the 20th. Eight keeps a lock at or under 4 s, and no channel comes near its 125-lock limit.
Guests lock once or twice, so they never notice. The cause and the numbers go into the upstream report.

## 7. A busy node rejects a good token

**What happens.** The node checks every access token within a fixed 10 milliseconds. When the machine is busy, the check runs out of time and the node answers "rejected" to a token that is fine. The wallet library takes that as a bad credential and stops the wallet ("Refresh the tenant credential") until someone refreshes it. We saw it twice in a row on a loaded two-core machine, during the fifty-deposits check.

**Where.** `crates/fiber-lsp-sdk` calls the node's RPC; the limit is `DEFAULT_BISCUIT_AUTH_MAX_TIME` in `crates/fiber-lib/src/rpc/biscuit.rs:20`, and the node's log says `Biscuit authorization failed ... run_limit: Timeout` (`rpc/middleware.rs:306`). `dist/rpc.js:35-40` turns the answer into an `AUTH` error.

**What we changed.** A rejected call was not carried out, so the library now asks again, a little later each time, up to six times in about six seconds, before it calls the credential bad. The limit itself is the node's; it should be a setting.

## 8. The cross-chain hub pairs each CKB network with one Bitcoin network

**What happens.** We first ran the Lightning lane with the hub's Fiber node on the CKB test network and LND on a private
regtest network. Every order was refused: "encoded currency is Regtest, expected BitcoinTestnet".

**Where.** `crates/fiber-lib/src/cch/actor.rs:962`, `expected_ln_currency`: a `Fibt` invoice (CKB test network) pairs only
with Bitcoin testnet, `Fibd` (a local CKB network) only with regtest, `Fibb` with Bitcoin. The pairing is fixed in code and
is not in the hub's setup notes.

**What we did.** The lane runs a local CKB network against regtest (`ops/lightning-lane/setup.sh`). One line in the hub's
docs would have saved the first attempt; a setting would let a CKB test network hub work with a regtest Lightning side.

## 9. The hub stops the node when the wrapped BTC token is not set in full

**What happens.** On a local CKB network the node with the hub turned on panicked at its first order:
`Contract SimpleUDT should exist`.

**Where.** `crates/fiber-lib/src/cch/actor.rs:1216`, `resolve_wrapped_btc_type_script`: without the full
`wrapped_btc_type_script` setting it builds the script from `wrapped_btc_type_script_args` and the node's list of contracts.
A local network's list has no SimpleUDT entry, and `crates/fiber-lib/src/ckb/contracts.rs:367` panics instead of
returning an error. The comment above the function says this path is safe outside standalone mode; on a local network
it is not.

**What we did.** We set `wrapped_btc_type_script` in full (code hash, hash type and args of the token). A config error at
start, or a returned error, would say what is missing without stopping the node.

## 10. A wallet brought back from an older copy can never sign again

**What happens.** After a server restart some wallets we run answered every payment with "invalid signing content:
commitment validation: V2 nonce was not published by this signer", and could not close their channel either. The test CKB
in those channels stays there.

**Why.** Each signature uses a one-time number (a nonce) that the network service remembers. The library keeps its state in
memory (`MemoryStorage`) and leaves writing it to disk to the app. We wrote a copy after channel and payment events, which
missed some changes, and the `tsx` command that started our server could end within a second of the stop signal, before the
server had written its wallets.

**What we changed.** Every change the library makes to its state (`storage.commit`) now writes a copy
(`Person.saveOnEveryChange` in `packages/wallet/src/person.ts`), and the server runs under node directly with a minute to
stop (`ops/server/showup-server.service`). A wallet that finds itself behind could ask the node for fresh nonces; today it
cannot, and the library could say so in its docs next to `MemoryStorage`.

## 11. Smaller things

- Channel contracts on the test network come as type ids in the node's config file; the library wants the live cell.
  We resolve them from the chain when the server starts.
- Unquoted `0x` values in the node's YAML turn into numbers in most YAML libraries and lose their leading zeros.
  Our install script edits the file as text.
- Hold invoices are held at 125 per channel, so a host's wallet opens a second channel at 100.
