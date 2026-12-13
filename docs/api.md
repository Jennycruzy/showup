# API

Base address: `https://showup.38-49-216-59.sslip.io`. Every answer is JSON. A refused call answers with `{ "error": CODE, "message": one plain sentence }`. Every money screen names the network: "CKB testnet".

These calls need no sign-in:

```
curl -s https://showup.38-49-216-59.sslip.io/api/health
curl -s https://showup.38-49-216-59.sslip.io/api/network
curl -s https://showup.38-49-216-59.sslip.io/.well-known/showup-engine.json
```

`/api/health` says whether the network service and the keeper are up (`keeper` is `ok`, `starting` or `stalled`). `/.well-known/showup-engine.json` holds the key that signs every release notice; a wallet checks each notice against it.

## Events and RSVPs (guests)

| Call | What it does |
|---|---|
| `GET /api/events/{event}` | The event, the rule in plain words, spots left, and the host's page of refunds waiting |
| `POST /api/events/{event}/rsvp` `{guestRef, label}` | Holds a spot. `label` is `OURS`, `JUDGE` or `PUBLIC` |
| `POST /api/rsvps/{rsvp}/prepare` | The numbers a wallet needs to lock: the hash, how long to hold, how much. Also the invoice, once the host's wallet has made it |
| `POST /api/rsvps/{rsvp}/paid` | Tells the engine the guest paid; answers with the deposit's state |
| `GET /api/rsvps/{rsvp}` | The deposit's state, the decision, the signed notices, the time a waiting refund comes back by on its own |
| `GET /api/rsvps/{rsvp}/watch?known={digest}` | Answers the moment something changes, or after about 25 seconds |
| `POST /api/rsvps/{rsvp}/checkin` `{pass}` | Check in with the door code on the host's screen |
| `POST /api/rsvps/{rsvp}/cancel` | Cancel. `cancelWould` on the deposit says beforehand what cancelling does |

States: `booked`, `waiting_lock`, `locked`, `released_checkin`, `released_cancel`, `released_shop`, `claimed_noshow`, `claimed_late_cancel`, `expired_unlocked`, `timed_out`. A deposit that is `locked` with a `decision` is decided but not yet settled: the engine has recorded it and signed the notice, and the money moves when the host's wallet signs.

## Hosts

A host signs each call with the door key made in the host's browser. The header is `x-host-auth: {milliseconds}.{signature}`; a signature is good for one minute.

| Call | What it does |
|---|---|
| `POST /api/hosts` `{name, doorPub}` | Makes a host |
| `POST /api/hosts/{host}/events` | Makes an event |
| `POST /api/hosts/{host}/wallet` `{token}` | Gives the engine the wallet's access token, kept sealed, so it can read the host's invoices |
| `GET /api/hosts/{host}/tasks` | What the host's wallet has to do: make an invoice, settle a deposit, cancel one |
| `POST /api/hosts/{host}/tasks/done` | Marks a task done |
| `POST /api/rsvps/{rsvp}/arrived` `{mark}` | Marks a guest arrived |
| `POST /api/rsvps/{rsvp}/waive` | Waives a deposit |
| `POST /api/events/{event}/cancel` | Cancels the event: every deposit is released |
| `GET /api/events/{event}/guests` | The guest list: who holds a spot, who is locked, released or paid |
| `GET /api/hosts/{host}/public` | The public page: refunds waiting on this host, deposits taken after release, and the share of no-show money paid |

A host's wallet runs its tasks when it opens and every 15 seconds while it stays open. Order matters: it settles or cancels a deposit only after it has taken the guest's transfer.

## No-show money

The event setting `noShowTo` is `half` (default: half to the guests who came, half to the host), `came` or `me`. It is set when the event is made.

| Call | What it does |
|---|---|
| `POST /api/rsvps/{rsvp}/payout-invoices` `{invoices:[{amount,invoice,hash}]}` | A guest who came hands over ready-made small invoices (sizes 1, 5, 25, 125 CKB, up to four of each), so the share can be paid even while the phone is off |
| `GET /api/events/{event}/payouts` | How the money is shared: pool, people who came, each share, owed, sent and paid |
| `GET /api/hosts/{host}/tasks` | Also lists `payouts`: the small payments this host's wallet still has to send |
| `POST /api/hosts/{host}/payouts/done` `{id}` | The host's wallet says it sent one |

The host's wallet checks that an invoice asks for exactly the amount owed before it pays it.

## Release receipts and the cheat check

Every release (check-in, Arrived, Waive, cancel, event cancelled) is signed by the engine; the signed notice is in `GET /api/rsvps/{rsvp}` under `notices`. The guest's wallet checks the signature against `/.well-known/showup-engine.json` and keeps the receipt for 30 days. If a released deposit is ever settled anyway, the wallet shows "This deposit was taken after it was released" and one button publishes the proof.

| Call | What it does |
|---|---|
| `POST /api/public/proofs` `{receipt, preimage}` | Publishes a receipt with the secret. Refused unless the receipt carries our signature, the secret hashes to the deposit's payment hash, and the deposit is ours |
| `GET /api/hosts/{host}/proofs` | Every published proof for a host, with the secret, so anyone can check them |

## Test wallets for judges

| Call | What it does |
|---|---|
| `GET /api/judge/status` | How many ready test wallets there are |
| `POST /api/judge/take` | Hands one test wallet to the caller's browser, once; our server removes it in the same request. At most ten a hour per connection |

## Booking from another system

A host can make a key (`POST /api/hosts/{host}/api-key`, signed like the other host calls). It is shown once; making a new one replaces it.

```
curl -s -X POST https://showup.38-49-216-59.sslip.io/api/v1/bookings \
  -H "authorization: Bearer sk_…" -H "content-type: application/json" \
  -d '{"event":"EVENT_ID","guestRef":"your-own-reference"}'
```

The answer holds `rsvp` and `lockUrl`: send the guest to that link and they lock the deposit there. `GET /api/v1/bookings/{rsvp}` with the same key gives the booking's state. A key only works for its own host's events.

## Webhooks

`POST /api/hosts/{host}/webhook` with `{"url":"https://…"}` (or `null` to stop). The address must be https and public. After every change of a deposit's state we send:

```
{"type":"rsvp.state","rsvp":"…","event":"…","host":"…","label":"PUBLIC","from":"locked","state":"released_checkin","decision":null,"at":1797000000000,"network":"CKB testnet"}
```

with the headers `x-showup-timestamp` and `x-showup-signature`. The signature is ed25519 over `showup-webhook-1.{timestamp}.{body}` and is made with the key at `/.well-known/showup-engine.json`, the one that signs release receipts. We try up to three times, one and five seconds apart, and keep a short log of what each address answered.

## Embed

```
<script src="https://showup.38-49-216-59.sslip.io/embed.js" data-event="EVENT_ID" async></script>
```

puts a "Hold my spot with SHOWUP" button right after the tag. It opens the event page. `data-label` changes the words.

## Public record

`GET /api/hosts/{host}/record` lists the days that were written to the chain, each with its counts and a link to its cell. `GET /h/{host}/record/{day}.json` gives that day's rows exactly as they were hashed: `[booking hash, outcome, time]`. The page `/h/{host}/record` hashes them again in the browser and compares the result with the cell.

## The stress proof

`POST /api/proof/run` with `{"n": 20}` (1 to 50) starts a run that locks that many deposits at once, releases half at the door and lets half be no-shows. `GET /api/proof/runs/{id}` gives the table with every time; `GET /api/proof/runs` is the history. The page `/proof` shows the same.
