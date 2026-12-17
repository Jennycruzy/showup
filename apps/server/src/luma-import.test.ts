import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { lumaUrl, parseLumaPage, registerLumaImport } from "./luma-import.js";

const page = (event: unknown) =>
  `<html><head><title>x</title></head><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { initialData: { data: { event } } } } })}</script></body></html>`;

const EVENT = { name: "  Builders   Night ", start_at: "2027-01-03T11:00:00.000Z", end_at: "2027-01-03T13:00:00.000Z", geo_address_info: { address: "Donadea Forest Park" } };

describe("import from a Luma page", () => {
  it("takes only public Luma event links, and always asks luma.com", () => {
    expect(lumaUrl("https://lu.ma/s438znhw")?.toString()).toBe("https://luma.com/s438znhw");
    expect(lumaUrl("luma.com/s438znhw/")?.toString()).toBe("https://luma.com/s438znhw");
    for (const bad of ["http://lu.ma/abc123", "https://evil.com/abc123", "https://lu.ma.evil.com/abc", "https://lu.ma:8443/abc123", "https://user@lu.ma/abc123", "https://lu.ma/", "https://lu.ma/a/b", "https://169.254.169.254/latest", "not a link"]) {
      expect(lumaUrl(bad), bad).toBeNull();
    }
  });

  it("reads the title, start, end and place from the page's own data", () => {
    expect(parseLumaPage(page(EVENT), "https://luma.com/s438znhw")).toEqual({
      title: "Builders Night",
      start: Date.parse("2027-01-03T11:00:00.000Z"),
      end: Date.parse("2027-01-03T13:00:00.000Z"),
      place: "Donadea Forest Park",
      source: "https://luma.com/s438znhw",
    });
    expect(parseLumaPage(page({ ...EVENT, geo_address_info: { city_state: "Dublin, Ireland" } }), "s")?.place).toBe("Dublin, Ireland");
  });

  it("says it could not read a page without an event", () => {
    expect(parseLumaPage("<html>nothing</html>", "s")).toBeNull();
    expect(parseLumaPage(page({ name: "No date" }), "s")).toBeNull();
    expect(parseLumaPage(page({ ...EVENT, start_at: "soon" }), "s")).toBeNull();
    expect(parseLumaPage(`<script id="__NEXT_DATA__">{broken</script>`, "s")).toBeNull();
  });

  it("answers the form, refuses other sites before fetching, and limits how often", async () => {
    const asked: string[] = [];
    const app = Fastify();
    registerLumaImport(app, { perHour: 2, fetchPage: async (u) => (asked.push(u.toString()), u.pathname === "/gone" ? Promise.reject(new Error("404")) : page(EVENT)) });
    const post = (url: string) => app.inject({ method: "POST", url: "/api/import/luma", payload: { url } });
    expect((await post("https://evil.com/x123")).statusCode).toBe(400);
    expect(asked).toEqual([]);
    const ok = await post("https://lu.ma/s438znhw");
    expect(ok.statusCode).toBe(200);
    expect(ok.json().title).toBe("Builders Night");
    const gone = await post("https://lu.ma/gone");
    expect(gone.statusCode).toBe(422);
    expect(gone.json().message).toMatch(/Couldn't read this page/);
    expect((await post("https://lu.ma/third1")).statusCode).toBe(429);
  });
});
