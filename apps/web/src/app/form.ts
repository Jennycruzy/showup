/** What is wrong with the new-event form, in one sentence, or null when it can be sent. */
export function formProblem(val: (id: string) => string, now = Date.now()): string | null {
  if (!val("name").trim()) return "Add your name or your group's name.";
  if (!val("title").trim()) return "Add the event title.";
  if (!val("place").trim()) return "Add the place.";
  const start = new Date(val("start")).getTime();
  if (!Number.isFinite(start)) return "Choose when the event starts.";
  if (!(Number(val("spots")) >= 1)) return "An event needs at least one spot.";
  if (!(Number(val("deposit")) >= 1)) return "The deposit is at least 1 CKB.";
  const closes = start - Number(val("lockclose")) * 60_000;
  if (closes < now + 5 * 60_000) return "Booking would close before guests can book. Start the event later, or close the lock nearer the start.";
  return null;
}
