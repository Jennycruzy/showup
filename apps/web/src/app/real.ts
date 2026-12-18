// What is real, what is test money, what is ours, and what you have to trust. The numbers come from our own database.
import { api } from "./api.js";
import { esc, failure, header, show } from "./shell.js";

interface Counts {
  total: number;
  locked: number;
  released: number;
  claimed: number;
}

export async function realPage(): Promise<void> {
  try {
    const facts = await api<{ bookings: Record<string, Counts>; proofsPublished: number; recordDaysOnChain: number; hosts: number; established?: { events: number; guests: number; days: number; hosts: number } }>("/api/real");
    const est = facts.established;
    const row = (label: string, words: string) => {
      const c = facts.bookings[label];
      return `<tr><td><span class="badge">${esc(label)}</span></td><td>${esc(words)}</td><td>${c ? `${c.total} bookings: ${c.released} released, ${c.claimed} paid to the host, ${c.locked} locked now${c.total - c.released - c.claimed - c.locked > 0 ? `, ${c.total - c.released - c.claimed - c.locked} closed without a lock` : ""}` : "none yet"}</td></tr>`;
    };
    show(`${header()}<h1>What is real here</h1>
      <div class="card"><p>Every deposit on this site is a real payment on the CKB test network, sent over Fiber. The coins are test coins and have no value. Nothing here is a pretend payment.</p></div>
      <h2>Who made each booking</h2>
      <div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:.9rem">${row("OURS", "Made by us, with wallets we run, to measure the product.")}${row("JUDGE", "Made by a judge on the judge path or the proof page, with a test wallet we handed over.")}${row("PUBLIC", "Made by anyone else, with a wallet made in their own browser.")}</table></div>
      <h2>What we run</h2>
      <p>One network node (the Hosted LSP) that every deposit goes through, and one server that holds each deposit's secret and applies the published rule. Wallets that you make in your browser are yours: we never see their keys. The only wallets our server makes for someone else are the judge test wallets, which it hands to the judge's browser once and removes.</p>
      <h2>What you have to trust</h2>
      <p><strong>Our server follows the published rule. If it ever breaks it, your phone holds the proof and anyone can check it.</strong></p>
      <p>Our server holds the secret that pays a no-show deposit to the host, and gives it out only by the published rule. It could break that rule: a bug, a break-in, or someone running it working with a host. If that ever happens, your phone holds a signed release receipt and the proof that the deposit was taken anyway, and one tap puts both on the host's public record for anyone to check. ${facts.proofsPublished === 0 ? "None has been published here." : `So far ${facts.proofsPublished === 1 ? "one has" : `${facts.proofsPublished} have`} been published here, from our own test of this check: a host of ours took a released deposit on purpose (labelled OURS).`}</p>
      <h2>What is written on the chain</h2>
      <p>Each finished day of a host is hashed into a cell on the CKB test network: ${facts.recordDaysOnChain} days are there so far, for ${facts.hosts} hosts. Open a host's record to re-check any day in your browser.</p>
      ${est ? `<h2>The show-up record here</h2>
      <p>A stamp counts only from an established host: at least ${est.events} past events, each with at least ${est.guests} locked guests, spread over at least ${est.days} day${est.days === 1 ? "" : "s"}. A guest needs stamps from ${est.hosts} such hosts other than the one they book with.${est.days < 7 ? ` On this test network the spread is ${est.days} day${est.days === 1 ? "" : "s"} instead of the 7 we would use with real money, because the site is only days old.` : ""}</p>` : ""}
      <h2>A limit</h2>
      <p>One node keeps at most 320 wallets awake, and a guest with an open deposit stays awake until the lock ends. So one node carries about 300 guests with open locks at the same time.</p>
      <p><a href="/proof" data-go>Run the stress proof</a> · <a href="/try" data-go>Try it yourself</a></p>`);
  } catch (error) {
    show(`${header()}<h1>What is real here</h1><div class="card"><p class="err">${esc(failure(error))}</p></div>`);
  }
}
