# Security: who can do what, and what we checked

## Who holds what

| Thing | Held by | Can do |
|---|---|---|
| Guest wallet keys | The guest's browser | Lock a deposit, approve a refund |
| Host wallet keys | The host's browser (hosts we run: our server) | Receive deposits, settle one when given its secret |
| The secret behind one deposit | Our server, sealed in the database, one per RSVP | Handed to the host's wallet only by the published rule |
| The deposit's hash | Public | The host's invoice is made for it |
| Our LSP node | Us | Routes the payment; never has the secret |
| The host's door key | The host's browser (hosts we run: our server) | Signs the door code and "Arrived" marks |

Our server follows the published rule. If it ever breaks it, your phone holds the proof and anyone can check it.

Our server holds the secret that pays a no-show deposit to the host, and gives it out only by the published rule. Our server could break that rule: a bug, a break-in, or someone running it working with a host. If that ever happens, your phone holds a signed release receipt and the proof that the deposit was taken anyway, and one tap puts both on the host's public record for anyone to check. Your phone also keeps the door pass the host's own device signed when you checked in, so a check-in our server ignored is provable too. If our server disappears, a lock nobody resolves times out and goes back to your wallet, which took up to about 13 days in our test-network measurements, as long as your wallet is opened before the network node's safety deadline for that lock. See "After a forced close" below.

## After a forced close

If a lock is still open close to the network node's safety deadline and the guest's wallet has not been opened to sign, the node closes the guest's channel by force to protect the money. The money then sits on the chain in the closing transaction's output. To move it into the guest's address, the node asks the guest's wallet to sign one more step (a watchtower request). The wallet library we use (fiber-lsp-sdk 0.1.1) does not answer that request yet, so after a forced close the money stays in that output; we have not seen it reach the guest's address.

What we measured: one guest wallet kept closed for 3.5 days on the test network. The node closed its channel by force at 2026-12-16 03:14 UTC. The output's one-epoch delay passed about four hours later. The node asked the wallet to sign ten times, got no answer, and backed off. The money was still in the output on the chain.

How we keep this rare: a lock lasts 24 hours by default, the engine resolves every lock at the door or when the grace time after the start ends, long before the deadline, and the keeper warns 12 hours before any deadline. The guest's page asks the guest to open the wallet before the time it shows.

## The one rule about cancelling

The engine never cancels a deposit at the LSP while the host's wallet has not yet taken the guest's transfer. A host's wallet refuses a transfer for an invoice that was already cancelled and stops with an error. So the host's wallet takes the transfer first and cancels after it. Tests: `apps/server/src/engine/engine.test.ts` ("the host's wallet is closed").

A guest's refund therefore waits for the host's wallet to open when the host's wallet is closed. The guest's page says so, and shows the time by which the refund is due back. A wallet that is opened before the network node's safety deadline takes the money back when it is opened. If it stays closed past that deadline, see "After a forced close" above. The host's public page shows how many refunds wait on that host and for how long.

## Threats and answers

| Threat | Answer | Where it is tested |
|---|---|---|
| A host tries to collect after a check-in | The host never has the secret; the engine hands it over only for a deposit the rule decided to pay | `engine.test.ts`: "gives out the secret only for a deposit the rule has decided to pay" |
| A guest forwards an old door code | Codes older than 60 seconds are refused | `packages/engine/src/door.test.ts` |
| A guest uses a door code from another event or host | The signature is checked against the host's door key and the event | `door.test.ts` |
| A forged "released" notice | Notices are signed by the engine key; a forged one would only ever return money to the guest | `packages/engine/src/notices.test.ts` |
| The engine is broken into, or works with a host | It could hand out a secret after a release. The guest's phone holds the signed receipt and the proof, and one tap puts both on the host's public record | the cheat check, `packages/devkit/src/cheat.ts` |
| A host skips payouts | Owed and paid amounts are public | later gate |
| A guest key in a public row | Public rows carry no guest key | `evidence.test.ts` |
| A deadline is missed | The keeper releases past the hard deadline, never pays late, and alerts twelve hours before | `deadlines.test.ts`, `engine.test.ts` |
| The server restarts at a bad moment | Every decision is written before it is carried out, and the keeper carries out every recorded decision on start | `engine.test.ts`: "resolves a deposit that was decided before a crash" |
| Secrets in the database | Sealed with AES-256-GCM; each is bound to its payment hash | `packages/engine/src/secrets.test.ts` |
| Someone calls the host's routes | Hosts sign each call with their door key; a signature is good for one minute | `door.test.ts`, `engine-routes.test.ts` |
| Too many requests | Per-address limits on registration, the chain door and test coins | `app.test.ts` |
| Raw chain node access | The chain door only forwards a short list of read and send calls | `app.test.ts` |
