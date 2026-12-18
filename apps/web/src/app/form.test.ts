import { describe, expect, it } from "vitest";
import { formProblem } from "./form.js";

const NOW = Date.parse("2026-12-18T09:00:00Z");
const form = (over: Record<string, string> = {}) => (id: string) =>
  ({ name: "Ada", title: "Games night", place: "Lagos", start: "2026-12-18T12:00:00Z", spots: "20", deposit: "10", lockclose: "15", ...over })[id] ?? "";

describe("the new-event form", () => {
  it("accepts its own defaults: a start in 3 hours and a lock that closes 15 minutes before", () => {
    expect(formProblem(form(), NOW)).toBeNull();
  });
  it("refuses an event whose booking would already be closed", () => {
    expect(formProblem(form({ lockclose: "240" }), NOW)).toMatch(/Booking would close/);
  });
  it("refuses empty fields before anything starts", () => {
    expect(formProblem(form({ name: " " }), NOW)).toMatch(/name/);
    expect(formProblem(form({ title: "" }), NOW)).toMatch(/title/);
    expect(formProblem(form({ place: "" }), NOW)).toMatch(/place/);
    expect(formProblem(form({ spots: "0" }), NOW)).toMatch(/spot/);
  });
});
