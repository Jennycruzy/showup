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
| `GET /api/hosts/{host}/public` | The public page: refunds waiting on this host and for how long |

A host's wallet runs its tasks when it opens and every 15 seconds while it stays open. Order matters: it settles or cancels a deposit only after it has taken the guest's transfer.
