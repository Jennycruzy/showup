// Reads real public Luma event pages through the same code the server uses, and writes what it found to evidence/.
//   pnpm tsx scripts/luma-check.ts <slug> [<slug> ...]
import { writeFileSync } from "node:fs";
import { fetchLumaPage, lumaUrl, parseLumaPage } from "../apps/server/src/luma-import.js";

const rows = [];
for (const slug of process.argv.slice(2)) {
  const url = lumaUrl(`https://lu.ma/${slug}`)!;
  const t0 = Date.now();
  try {
    const ev = parseLumaPage(await fetchLumaPage(url), url.toString());
    rows.push({ url: url.toString(), read: !!ev, title: !!ev?.title, start: !!ev?.start, place: !!ev?.place, ms: Date.now() - t0 });
  } catch (e) {
    rows.push({ url: url.toString(), read: false, error: String(e).slice(0, 80), ms: Date.now() - t0 });
  }
}
const out = { at: new Date().toISOString(), pages: rows.length, read: rows.filter((r) => r.read).length, withPlace: rows.filter((r) => "place" in r && r.place).length, rows };
writeFileSync("evidence/luma-import.json", `${JSON.stringify(out, null, 2)}\n`);
console.log(`${out.read} of ${out.pages} pages read, ${out.withPlace} with a place`);
