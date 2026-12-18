# Going to market

SHOWUP is for one person: the host of a free or cheap event who loses seats, food and venue money to people who RSVP and do not come. The plan follows where such hosts already ask for a deposit, and where a guest can get a Fiber wallet with no effort.

## 1. CKB community events first

Nervos meetups, CKBoost campaigns and hackathon kick-offs are small, free, and run by people who already hold CKB. A host makes the event, shares the link, and each guest gets a Fiber wallet in the browser when they hold their spot. The deposit is test money today and CKB on mainnet later. Every check-in is a guest's first Fiber payment coming back to them in seconds, which is a better first experience of Fiber than a faucet.

## 2. Organisers who already stake

ETHGlobal and Devfolio ask hackers to stake to confirm attendance, and return the stake weeks after the event ([sources](market.md)). SHOWUP offers them the same promise without holding anyone's money: the deposit stays in the guest's own wallet, locked until the door, and comes back the moment they scan. We approach these organisers with the measured times in the [README](../README.md#measured), not with a pitch deck.

## 3. Stay where the host already is

A host keeps their event page where it is. They can paste a Luma link to fill in the event ([importer](../apps/server/src/luma-import.ts)), put the booking button on their own page ([embed](../apps/web/public/embed.js)), and get every change of a deposit by webhook ([API](api.md)). Nobody has to move their guest list to try SHOWUP on one event.

## 4. A second market with the same engine

Anything booked and missed works the same way: a haircut, a class, a table, a clinic slot. The engine does not know what an event is; it knows a time, a deposit and a door. These hosts come after the event hosts, once the first ones have used it.

## 5. How it pays for itself

1% of no-show deposits that are paid to the host. When everyone comes, SHOWUP costs nothing: the host never pays for guests who showed up, and guests never pay anything.

## 6. Mainnet

SHOWUP runs on the CKB test network with Fiber's Hosted LSP. It moves to mainnet when Hosted LSP ships in a Fiber release, and offers a stable-value deposit when a stable token is allowed on our node. Until then, every number on the site comes from the test network and says so.
