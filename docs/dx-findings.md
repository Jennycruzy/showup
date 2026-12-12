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

**What we saw.** One guest and host pair doing release cycles one after another: a lock took 6.9 s the first time,
about 25 s the eleventh time and 48 s the thirteenth. The process grew to 265 MB. Every step hands the signer its
whole saved state, and that state grows with every commitment.

**What we do about it.** Guests lock once or twice, so they never notice. A host's channel is replaced before it
carries 100 deposits (the same limit we already keep for capacity).

## 7. Smaller things

- Channel contracts on the test network come as type ids in the node's config file; the library wants the live cell.
  We resolve them from the chain when the server starts.
- Unquoted `0x` values in the node's YAML turn into numbers in most YAML libraries and lose their leading zeros.
  Our install script edits the file as text.
- Hold invoices are held at 125 per channel, so a host's wallet opens a second channel at 100.
