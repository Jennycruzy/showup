// The guest's show-up record, kept only on this phone: a salt per event (it hides which event a stamp is for) and the
// signed "came" stamps. The stamps are shown to a host only when the guest RSVPs and says so; the host sees counts only.
import { api } from "./api.js";
import { eventTag, newSalt, type ShownStamp, type Stamp } from "@showup/engine/src/browser.js";

const SALTS = "showup-salts";
const STAMPS = "showup-stamps";

function read<T>(key: string, empty: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T) ?? empty;
  } catch {
    return empty;
  }
}
function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* the page still works; the record just is not kept */
  }
}

/** The hidden tag for this event, made from a salt that never leaves this phone unless the guest shows their record. */
export function tagFor(event: string): string {
  const salts = read<Record<string, string>>(SALTS, {});
  if (!salts[event]) {
    salts[event] = newSalt();
    write(SALTS, salts);
  }
  return eventTag(event, salts[event]!);
}

export function myStamps(): ShownStamp[] {
  return read<ShownStamp[]>(STAMPS, []);
}

/** Counts for the guest's own eyes: stamps and different hosts. */
export function recordSummary(): { came: number; hosts: number } {
  const stamps = myStamps();
  return { came: stamps.length, hosts: new Set(stamps.map((s) => s.host)).size };
}

/** After a check-in, asks for the signed stamp and keeps it. Quietly does nothing for a spot that was not a check-in. */
export async function keepStamp(rsvpId: string, event: string): Promise<void> {
  const salt = read<Record<string, string>>(SALTS, {})[event];
  if (!salt) return;
  const tag = eventTag(event, salt);
  if (myStamps().some((s) => s.tag === tag)) return;
  try {
    const { stamp } = await api<{ stamp: Stamp | null }>(`/api/rsvps/${rsvpId}/stamp`);
    if (stamp && stamp.tag === tag) write(STAMPS, [...myStamps(), { ...stamp, event, salt }]);
  } catch {
    /* asked again the next time this spot is opened */
  }
}

/** Puts stamps the guest was given (our test guests' stamps on the judge page) into this phone's record. */
export function addStamps(stamps: ShownStamp[]): void {
  const have = new Set(myStamps().map((s) => s.tag));
  write(STAMPS, [...myStamps(), ...stamps.filter((s) => !have.has(s.tag))]);
}
