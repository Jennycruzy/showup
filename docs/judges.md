# Try SHOWUP in five minutes

Everything runs on the CKB test network with test coins. Nothing here is a pretend payment.

1. Open **/try** and press "Make my test event". It starts in 12 minutes at a host we run, and it is yours alone.
2. Press "Hold my spot", then "Use a ready test wallet". The deposit (10 CKB, test coins) is locked in about ten seconds. You can also make your own wallet in the browser instead; that takes about two to three minutes the first time.
3. Open the **door screen** on a second screen or a computer. Its code changes every 30 seconds. Scan it with your phone camera, or paste the link on the "Check in" page.
4. Your deposit is released the moment you scan, and is back in your wallet a few seconds later. The page shows the time it took.
5. If you do not check in, the deposit goes to the host when the grace time ends, and half of it is shared with the guests who came.

## Prove it

- **/proof** locks up to 50 deposits at once, releases half at the door and lets half be no-shows, with every step timed.
- **/h/{host}/record** shows the days a host has written to the chain. "Verify" hashes the rows again in your browser and checks them against the cell.
- **/real** says what is real, what we run, and what you have to trust.
- `pnpm install && pnpm test && pnpm verify` re-checks the evidence in this repository, the numbers in the README, and the record cell on the chain.
