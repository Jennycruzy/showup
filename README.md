# SHOWUP

RSVP deposits that are locked, not spent. Show up and your deposit is released the moment you scan, back in your wallet in seconds (1.7 s in the middle of 22 check-ins with the wallet open, about 10 s when the browser opens the wallet first, on the test network). Don't, and it is shared between the host and the people who came, even while your phone is off.

[Live site](https://useshowup.space) · [Demo video (1:47)](https://youtu.be/yK11Haouwts) · [Try it in five minutes](https://useshowup.space/try) · [What we found in the wallet library](docs/dx-findings.md)

Testnet build on Fiber's Hosted LSP. The money is test coins on the CKB test network. Nothing here is a pretend payment: [what is real](https://useshowup.space/real).

## Judges: start here

| Path | Time | You need |
|---|---|---|
| [Demo video](https://youtu.be/yK11Haouwts) | 2 minutes | Nothing. One guest from booking to money back, with each Fiber step labelled |
| [/try](https://useshowup.space/try) | 5 minutes | Nothing. A ready test wallet is handed to your browser |
| [/proof](https://useshowup.space/proof) | 5 minutes | Nothing. Locks up to 50 deposits at once and times each step |
| [/real](https://useshowup.space/real) | 1 minute | Nothing. What is real, what we run, what you must trust |
| [/lightning](https://useshowup.space/lightning) | 1 minute | Nothing. Three recorded runs of a guest who holds only a Lightning wallet locking a deposit |
| [A host's record](https://useshowup.space/h/ours-pay10/record) | 1 minute | Nothing. "Verify" re-hashes a day in your browser and checks the cell on the chain |
| `pnpm install && pnpm test && pnpm verify` | 3 minutes | Node 22 and pnpm. Checks the evidence, the numbers below and the record cell |

More in [docs/judges.md](docs/judges.md) and [docs/api.md](docs/api.md).

![The SHOWUP front page: a ticket stamped locked, then checked in](docs/images/landing.png)

![A judge test event on the live site: the deposit locked, then back in the wallet 9.8 s after the scan](docs/images/locked-and-back.png)

## Why it only works on Fiber

A deposit has to be held without being spent, released the moment a person scans, and still reach a guest whose phone is off. Each part below is a Fiber or CKB feature we use, and where:

| What we need | What gives it | Where |
|---|---|---|
| The money is locked until a rule decides, and stays in the guest's own wallet | A held payment: the host's invoice is made for a hash, and the secret is handed over only when the rule says so | [engine ports](apps/server/src/engine/lsp-ports.ts), [wallet session](packages/wallet/src/session.ts) |
| Wallets that run in a browser and sleep | The Hosted LSP: one node runs every wallet's channel, and a wallet signs from its own browser | [LSP install](ops/lsp), [vendored wallet library](packages/wallet/vendor/fiber-lsp-sdk) |
| Many deposits at once from one wallet | Concurrent held payments in one channel | [wallet session](packages/wallet/src/session.ts), [fifty-at-once check](packages/devkit/src/fifty.ts) |
| A release that gives the money back in seconds | The host's wallet cancels, the guest's wallet approves the removal | [host tasks](packages/wallet/src/hosttasks.ts), [refund](packages/wallet/src/session.ts) |
| A share of no-show money for guests whose phones are off | Payments to ready-made invoices that the node holds until the wallet wakes | [payouts](apps/server/src/engine/payouts.ts), [ready invoices](apps/web/src/app/wallet.ts) |
| Proof that a released deposit was taken | The secret reaches the guest's wallet when the payment is settled; the wallet reads it | [cheat check](apps/web/src/app/receipts.ts), [chain read](packages/wallet/src/chainsecret.ts) |
| A record a host cannot change afterwards | A data cell on CKB holding the hash of each day | [cell writer](packages/record/src/cell.ts), [daily record](apps/server/src/record.ts) |

## How it works

```
 guest's browser                our server                    network node (Hosted LSP)        host's wallet
 ---------------                ----------                    -------------------------        -------------
 1 asks for a spot ----------->  keeps one secret per spot
 2 locks the deposit  ------------------------------------>   holds the payment  ---------->  takes it (not settled)
 3 scans the door code ------->  checks the host's signature
                                 signs a release receipt
                                 tells the node to cancel -->  frees the guest's money <----   signs the removal
 4 approves the refund  <-----------------------------------   money is back in the wallet
 no scan before the grace time ends:
                                 hands the secret to the host's wallet  -------------------->  settles: deposit is the host's
                                 and shares half with the people who came, as small payments
```

The life of one booking: you take a spot, your wallet locks the deposit, the host sees "locked", you scan at the door and your deposit is released, or you do not and the deposit is paid to the host by the published rule. Every release has a receipt signed by our server, and every finished day of a host is hashed into a cell on the chain.

## Who holds what

| Thing | Held by | Can do |
|---|---|---|
| Guest wallet keys | The guest's browser | Lock a deposit, approve a refund |
| Host wallet keys | The host's browser | Receive deposits, settle one when given its secret |
| The secret behind one deposit | Our server, one per RSVP | Handed to the host's wallet only by the published rule |
| The deposit's hash | Public | The host's invoice is made for it |
| Our LSP node | Us | Routes the payment; never has the secret |

Our server holds the secret that pays a no-show deposit to the host, and gives it out only by the published rule. Our server could break that rule: a bug, a break-in, or someone running it working with a host. If that ever happens, your phone holds a signed release receipt and the proof that the deposit was taken anyway, and one tap puts both on the host's public record for anyone to check. Your phone also keeps the door pass the host's own device signed when you checked in, so a check-in our server ignored is provable too. If our server disappears, a lock nobody resolves times out and goes back to your wallet, which took up to about 13 days in our test-network measurements, as long as your wallet is opened before the network node's safety deadline for that lock (see [docs/security.md](docs/security.md), "After a forced close").

## No-show money goes to the people who came

The host picks where the money from no-shows goes: to the guests who came, to the host, or half each (the default). When the grace time ends, the no-shows' deposits are paid to the host's wallet and the host's wallet pays each person who came their share as small payments. A guest whose phone is off gets the share when they open the app. The host's page shows what is owed, sent and paid, and the public page shows how much of the promised shares were paid. The measured times are in the section below.

## If a released deposit is taken anyway

Every release is signed by our server. The guest's wallet checks the signature and keeps the receipt for 30 days. If a released deposit is ever paid out anyway, the wallet says "This deposit was taken after it was released" and one button publishes the receipt and the secret, so anyone can check both. We tested this on the test network with a switch that exists only on our test server and is off.

## Test wallets for judges

The server keeps ten ready test wallets. A judge can take one: it is made on our server, handed to the judge's browser once, and removed from our server in the same request. Your own wallet is always made in your browser.

## A show-up record that lowers your deposit

Each check-in gives the guest a stamp signed by our server: which host, when, and a tag only the guest can link to the booking. A host can turn on "Trusted guests": a guest who shows stamps from two established hosts (three past events with at least five locked deposits each, over a spread of days) locks half the deposit. Stamps from the event's own host and stamps with any field changed are refused, and only counts come back to the host, never which events. We checked it on the live test network with stamps from our own test guests at two hosts: two hosts halved a 10 CKB deposit to 5, one host alone did not, an own-host stamp and a changed stamp were refused, and none of the 239 keys of the wallets we run appears in a stamp, a record or the evidence ([check](packages/devkit/src/stampcheck.ts), [evidence](evidence/record-stamps-testnet.json)).

## Guests who only hold Lightning

A guest with a Lightning wallet and no CKB can lock a deposit too. Fiber's cross-chain hub turns their Lightning payment into a held Fiber payment to the host, with the same hash, so the same secret decides both: cancelled at the door, the Lightning payment fails and the sats go back; settled for a no-show, the same secret completes it. We ran it end to end on local networks (Bitcoin regtest with LND, and a local CKB network), three runs out of three: the numbers are under Measured, the runs at [/lightning](https://useshowup.space/lightning), and the setup in [ops/lightning-lane](ops/lightning-lane/setup.sh).

## Bring your event from Luma

A host who already lists the event on Luma pastes its link, and the new event's title, start time and place are filled in from the public page ([importer](apps/server/src/luma-import.ts)). It read 12 of 12 real event pages in our check ([evidence](evidence/luma-import.json)).

## Who it is for, and how it reaches them

The host of a free or cheap event who loses seats and food to people who RSVP and do not come: free events lose more of their RSVPs, and web3 organisers already ask for stakes they return weeks later ([the problem, with sources](docs/market.md)). SHOWUP starts with CKB community events, where every check-in is a guest's first Fiber payment coming back, then organisers who already stake, and stays on the host's own page through the Luma import, the embed and webhooks ([going to market](docs/go-to-market.md)).

## A limit we found

One node keeps at most 320 wallets awake at once, and a guest with an open deposit stays awake until the lock ends. So one node carries about 300 guests with open locks at the same time.

## Measured

<!-- measured:start -->
Measured on the CKB test network, 22 check-ins one after another, host wallet and guest wallets open:

| Step | Middle value |
|---|---|
| The check-in is answered with the decision and a signed notice | 0.2 s (fastest 0.0 s, slowest 2.1 s) |
| The deposit shows "Released" | 1.3 s (fastest 0.1 s, slowest 16.3 s) |
| The money is back in the guest's wallet | 1.7 s (fastest 0.2 s, slowest 17.0 s) |

In a phone-sized browser (390 px) on the hosted app (one run): 116.9 s from choosing a PIN to "Locked, not spent", including test coins and setting up the wallet; 8.8 s from entering the PIN on the door link to the money back, including opening the wallet again.

In a desktop-sized browser (1280 px) on the hosted app (one run): 101.5 s from choosing a PIN to "Locked, not spent", including test coins and setting up the wallet; 12.7 s from entering the PIN on the door link to the money back, including opening the wallet again.

No-show money at an event with 10 guests on the test network (6 came, 4 did not, 2 of those who came had closed their phones): the 4 deposits of 10 CKB went to the host, 18 CKB was shared, 3 CKB each, as 18 small payments of 1 CKB. All payments were sent 95.6 s after the grace time ended; guests with open phones saw their share 107.0 s after it ended; guests with closed phones took theirs 128.1 s after opening the app again.

The run above was slowed by our own keeper, which looked at every old payment on every pass. After that was fixed, a smaller event (5 guests, 3 came, 1 with a closed phone): all 9 payments were sent 40.1 s after the grace time ended, open phones saw their share 45.6 s after it ended, and the closed phone took its share 79.1 s after the app was opened again.

A host who has closed the app when the grace time ends (3 guests, 2 came, 1 did not): the guests were told "Your share of the no-show money: about 2 CKB. It is paid when the host's wallet opens." Once the host opened the app again, all payments were sent 31.2 s later and both guests saw their share 50.1 s after the host opened it.

The stress proof on the test network, 50 deposits locked at once from 5 guest wallets into the host's wallets (eight deposits each): all 50 were locked, the last 102.7 s after the first payment (middle 87.5 s). 25 checked in at the same moment: each was released 43.5 s (middle) to 43.9 s (slowest) after its check-in, and the guests' wallets had all 25 deposits back 10.4 s after the last release. 25 did not come and were paid to the host 36.4 s (middle) to 47.1 s (slowest) after the grace time ended.

The same run again on fresh wallets (6 guest wallets, 7 host wallets), after much more traffic on the same server: all 50 were locked, the last 165.5 s after the first payment (middle 145.4 s). 25 checked in at the same moment: each was released 76.4 s (middle) to 84.6 s (slowest) after its check-in, and the guests' wallets had all 25 deposits back 185.9 s after the last release. 25 did not come and were paid to the host 61.3 s (middle) to 80.4 s (slowest) after the grace time ended.

A judge takes one of the ready test wallets in a phone-sized browser: 5.7 s from the tap to "Locked, not spent". Then 5.7 s from entering the PIN on the door link to the money back.

A released deposit that was settled anyway (switch on the test server only): the guest's wallet said so 3.8 s after it was opened, the proof was published, and the host's page counted it (0 before, 1 after).

The same check on a local network, with our own server process started against it and a phone-sized browser as the guest: the wallet said so 0.8 s after it was opened, the proof was published, and the host's page counted it (0 before, 1 after).

A lock on the test network, one guest wallet and a host wallet, by how many deposits the host wallet has already held:

| Deposit number | Lock time |
|---|---|
| 1 | 2.9 s |
| 5 | 3.5 s |
| 8 | 2.9 s |
| 10 | 4.2 s |
| 15 | 4.6 s |
| 20 | 6.5 s |
| 25 | 6.3 s |

On a local test network set to 320 resident wallets: 110 wallets made in 10 waves of 11, each locking and releasing a deposit. All 110 stayed awake at once, and the Fiber node used at most 168 MB of memory (97 MB with the first 11).


Lightning test lane (private regtest Bitcoin network and a local CKB network; Fiber's cross-chain hub in between), 3 runs, 3 passed: a guest with only a Lightning wallet locked each 10000-sat deposit in 0.4 s (middle of 6). Released at the door, the Lightning payment failed back to the guest 0.3 s after the cancel, with no manual step at the hub. A no-show was claimed in 0.3 s. Each time the guest paid only the no-show: 10130 sats, of which 130 sats was the hub's fee.

One event with 100 bookings on the test network, all 100 deposits paid at the same moment from 11 guest wallets of ours: 95 were locked, the middle one 236.5 s and the last 275.2 s after the payments went out. The 5 deposits that did not lock all went to one host receiving wallet, which stopped signing during the run (the network service reported a commitment nonce it had not published). The run was stopped before check-in, so no release or claim times are recorded for it.

Filling a new event from a public Luma page: 12 of 12 real event pages read (title, start and place), 12 with a place.

If nobody resolves a lock at all (SHOWUP's engine switched off on purpose), the network's own time limits protect the guest. The earliest a lock can end is about 2 days after it was made, because each network hop adds its own safety margin. Three deposits on the test network, asked to last 160, 300 and 480 minutes:

| Asked to last | Locked | Guest's side ends | Time after the lock |
|---|---|---|---|
| 160 min | 2026-12-12 16:38 UTC | 2026-12-16 05:58 UTC | 85.3 h |
| 300 min | 2026-12-12 16:42 UTC | 2026-12-24 04:22 UTC | 275.7 h |
| 480 min | 2026-12-12 16:42 UTC | 2026-12-14 23:22 UTC | 54.7 h |

When the guest's wallet next opened, 82.5 hours after the first lock, the node closed the guest's channel on the chain at once: the closing transaction was confirmed a minute later. From then on the channel's money is held on the chain by the channel's own lock, not by SHOWUP or the network service.
<!-- measured:end -->

## When a refund waits

A host's wallet signs every deposit that goes into it and every one that comes back out. At the door the host's own device is open, so a check-in gives the money back at once. If a guest cancels early, or the host cancels the event, while the host's wallet is closed, the refund is paid back when that wallet next opens, or on its own by the time shown on the guest's page, whichever comes first. The host's public page shows how many refunds wait on that host and for how long. Details are in [docs/security.md](docs/security.md).

## What we found building it

The Fiber wallet library stopped us in several places: a host could not hold a deposit it did not know the secret for, a wallet could have only one payment open, and a released deposit never came back. Each is explained with its cause and our fix in [docs/dx-findings.md](docs/dx-findings.md).

## What was built during the hackathon

All of SHOWUP was written during the hackathon: the first commit is from 12 December 2026. That covers the engine and keeper, the server, the web app and wallet pages, the door code, the no-show payouts, the show-up record and its CKB cell, the Luma import, the Lightning test lane and every test and evidence script in `apps/` and `packages/`.

Taken from others, unchanged unless said: the Fiber node (`fnn`) that we run as our Hosted LSP, Fiber's TypeScript wallet library ([vendored](packages/wallet/vendor/fiber-lsp-sdk), MIT) and its signer. We changed the library and the signer where they stopped us or were slow; each change is in [docs/dx-findings.md](docs/dx-findings.md) with its cause.

## Run the tests

```
pnpm install
pnpm test
```

## License

MIT. See [LICENSE](LICENSE).
