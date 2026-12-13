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
