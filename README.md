SHOWUP: RSVP deposits that are locked, not spent. Show up and your deposit is released the moment you scan, back in your wallet in about 3 seconds. Don't, and it is shared between the host and the people who came, even while your phone is off.

[Live site](https://showup.38-49-216-59.sslip.io) · [Wallet check](https://showup.38-49-216-59.sslip.io/probe/) · [What we found in the wallet library](docs/dx-findings.md)

Testnet build on Fiber's Hosted LSP. The money is test coins on the CKB test network.

## Who holds what

| Thing | Held by | Can do |
|---|---|---|
| Guest wallet keys | The guest's browser | Lock a deposit, approve a refund |
| Host wallet keys | The host's browser | Receive deposits, settle one when given its secret |
| The secret behind one deposit | Our server, one per RSVP | Handed to the host's wallet only by the published rule |
| The deposit's hash | Public | The host's invoice is made for it |
| Our LSP node | Us | Routes the payment; never has the secret |

Our server follows the published rule. If it ever breaks it, your phone holds the proof and anyone can check it.

Our server holds the secret that pays a no-show deposit to the host, and gives it out only by the published rule. Our server could break that rule: a bug, a break-in, or someone running it working with a host. If that ever happens, your phone holds a signed release receipt and the proof that the deposit was taken anyway, and one tap puts both on the host's public record for anyone to check. Your phone also keeps the door pass the host's own device signed when you checked in, so a check-in our server ignored is provable too. If our server disappears, a lock nobody resolves goes back to your wallet when it times out, which took up to about 13 days in our test-network measurements.

## No-show money goes to the people who came

The host picks where the money from no-shows goes: to the guests who came, to the host, or half each (the default). When the grace time ends, the no-shows' deposits are paid to the host's wallet and the host's wallet pays each person who came their share as small payments. A guest whose phone is off gets the share when they open the app. The host's page shows what is owed, sent and paid, and the public page shows how much of the promised shares were paid. The measured times are in the section below.

## If a released deposit is taken anyway

Every release is signed by our server. The guest's wallet checks the signature and keeps the receipt for 30 days. If a released deposit is ever paid out anyway, the wallet says "This deposit was taken after it was released" and one button publishes the receipt and the secret, so anyone can check both. We tested this on the test network with a switch that exists only on our test server and is off.

## Test wallets for judges

The server keeps ten ready test wallets. A judge can take one: it is made on our server, handed to the judge's browser once, and removed from our server in the same request. Your own wallet is always made in your browser.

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

No-show money at an event with 10 guests on the test network (6 came, 4 did not, 2 of those who came had closed their phones): the 4 deposits of 10 CKB went to the host, 18 CKB was shared, 3 CKB each, as 18 small payments of 1 CKB. All payments were sent 124.6 s after the grace time ended; guests with open phones saw their share 140.7 s after it ended; guests with closed phones took theirs 184.7 s after opening the app again.

The run above was slowed by our own keeper, which looked at every old payment on every pass. After that was fixed, a smaller event (5 guests, 3 came, 1 with a closed phone): all 9 payments were sent 40.1 s after the grace time ended, open phones saw their share 45.6 s after it ended, and the closed phone took its share 79.1 s after the app was opened again.

A host who has closed the app when the grace time ends (3 guests, 2 came, 1 did not): the guests were told "Your share of the no-show money: about 2 CKB. It is paid when the host's wallet opens." Once the host opened the app again, all payments were sent 31.2 s later and both guests saw their share 50.1 s after the host opened it.

The stress proof on the test network, 50 deposits locked at once from 5 guest wallets into the host's wallets (eight deposits each): all 50 were locked, the last 102.7 s after the first payment (middle 87.5 s). 25 checked in at the same moment: each was released 43.5 s (middle) to 43.9 s (slowest) after its check-in, and the guests' wallets had all 25 deposits back 10.4 s after the last release. 25 did not come and were paid to the host 36.4 s (middle) to 47.1 s (slowest) after the grace time ended.

A judge takes one of the ready test wallets in a phone-sized browser: 5.7 s from the tap to "Locked, not spent". Then 5.7 s from entering the PIN on the door link to the money back.

A released deposit that was settled anyway (switch on the test server only): the guest's wallet said so 3.8 s after it was opened, the proof was published, and the host's page counted it (0 before, 1 after).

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

A lock that nobody resolves does not come back sooner than about 2 days after it was made, because each network hop adds its own safety margin. Three deposits on the test network, asked to last 160, 300 and 480 minutes:

| Asked to last | Locked | Guest's side ends | Time after the lock | Back with the guest |
|---|---|---|---|---|
| 160 min | 2026-12-12 16:38 UTC | 2026-12-16 05:58 UTC | 85.3 h | not yet |
| 300 min | 2026-12-12 16:42 UTC | 2026-12-24 04:22 UTC | 275.7 h | not yet |
| 480 min | 2026-12-12 16:42 UTC | 2026-12-14 23:22 UTC | 54.7 h | not yet |
<!-- measured:end -->

## When a refund waits

A host's wallet signs every deposit that goes into it and every one that comes back out. At the door the host's own device is open, so a check-in gives the money back at once. If a guest cancels early, or the host cancels the event, while the host's wallet is closed, the refund is paid back when that wallet next opens, or on its own by the time shown on the guest's page, whichever comes first. The host's public page shows how many refunds wait on that host and for how long. Details are in [docs/security.md](docs/security.md).

## What we found building it

The Fiber wallet library stopped us in several places: a host could not hold a deposit it did not know the secret for, a wallet could have only one payment open, and a released deposit never came back. Each is explained with its cause and our fix in [docs/dx-findings.md](docs/dx-findings.md).

## Run the tests

```
pnpm install
pnpm test
```
