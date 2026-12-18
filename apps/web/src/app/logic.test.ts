import { describe, expect, it } from "vitest";
import { ckb, doorLink, openKey, paymentLine, parseRoute, passFromText, refundReminder, sealKey, stateWords } from "./logic.js";

const pass = { event: "ev-1", t: 1_800_000_000_000, sig: "ab".repeat(64) };

describe("addresses", () => {
  it("are read into pages", () => {
    expect(parseRoute("/e/ev-1")).toEqual({ page: "event", event: "ev-1" });
    expect(parseRoute("/app/lock/abc")).toEqual({ page: "lock", rsvp: "abc" });
    expect(parseRoute("/app/here/ev-1?p=xyz")).toEqual({ page: "here", event: "ev-1" });
    expect(parseRoute("/app/host/ev-1/door")).toEqual({ page: "door", event: "ev-1" });
    expect(parseRoute("/h/host-1/record")).toEqual({ page: "record", host: "host-1" });
    expect(parseRoute("/real")).toEqual({ page: "real" });
    expect(parseRoute("/lightning")).toEqual({ page: "lightning" });
    expect(parseRoute("/proof")).toEqual({ page: "proof" });
    expect(parseRoute("/app/wallet")).toEqual({ page: "wallet" });
    expect(parseRoute("/try")).toEqual({ page: "try" });
    expect(parseRoute("/app/try")).toEqual({ page: "try" });
    expect(parseRoute("/app/host/new")).toEqual({ page: "hostnew" });
    expect(parseRoute("/app/host/ev-1")).toEqual({ page: "hostevent", event: "ev-1" });
    expect(parseRoute("/app/rsvp/r1")).toEqual({ page: "rsvp", rsvp: "r1" });
    expect(parseRoute("/")).toEqual({ page: "home" });
    expect(parseRoute("/app/unknown")).toEqual({ page: "home" });
  });
});

describe("door links", () => {
  it("carry the pass and read back the same", () => {
    const link = doorLink("https://site.test", pass);
    expect(link.startsWith("https://site.test/app/here/ev-1?p=")).toBe(true);
    expect(passFromText(link)).toEqual(pass);
    expect(passFromText(link.split("?p=")[1]!)).toEqual(pass);
  });
  it("read a bare p= value the way the app passes it on", () => {
    const link = doorLink("https://site.test", pass);
    expect(passFromText(`p=${link.split("?p=")[1]}`)).toEqual(pass);
  });
  it("refuse anything that is not a pass", () => {
    expect(passFromText("hello")).toBeNull();
    expect(passFromText("https://site.test/app/here/x?p=!!!")).toBeNull();
    expect(passFromText(doorLink("https://s", { ...pass, sig: "short" }))).toBeNull();
  });
});

describe("money and states", () => {
  it("shows whole CKB", () => expect(ckb(1234.4)).toBe("1,234 CKB"));
  it("says released only when it is", () => {
    expect(stateWords("locked", "released_checkin", true).title).toBe("Release decided");
    expect(stateWords("locked", null, false).title).toBe("Locked, not spent");
    expect(stateWords("released_checkin", null, false).title).toBe("Released");
    expect(stateWords("claimed_noshow", null, false).title).toBe("Paid to the host");
    expect(stateWords("weird", null, false).title).toBe("Checking…");
  });
});

describe("the wallet key in the browser", () => {
  const salt = "00112233445566778899aabbccddeeff";
  it("opens with the PIN it was sealed with", async () => {
    const sealed = await sealKey("0x" + "11".repeat(32), "123456", salt);
    expect(sealed).not.toContain("1111");
    expect(await openKey(sealed, "123456", salt)).toBe("0x" + "11".repeat(32));
  });
  it("stays shut for another PIN", async () => {
    const sealed = await sealKey("0x" + "22".repeat(32), "123456", salt);
    expect(await openKey(sealed, "654321", salt)).toBeNull();
    expect(await openKey("garbage", "123456", salt)).toBeNull();
  });
});

describe("the refund reminder", () => {
  const ics = refundReminder({ title: "Tunde's Meetup, Lagos", graceEnd: Date.UTC(2026, 11, 13, 20, 0, 0), link: "https://site.test/app/lock/r1", uid: "r1" });
  it("is a calendar entry 15 minutes after the grace time ends, with the link", () => {
    expect(ics).toContain("DTSTART:20261213T201500Z");
    expect(ics).toContain("URL:https://site.test/app/lock/r1");
    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });
  it("escapes the title so the entry stays valid", () => {
    expect(ics).toContain("SUMMARY:Finish your refund: Tunde's Meetup\\, Lagos");
  });
});

describe("a payment on the wallet page", () => {
  it("says a released deposit was not spent, and what an open invoice is for", () => {
    expect(paymentLine("outgoing", "Failed", "10 CKB")).toBe("10 CKB not spent: back in your wallet");
    expect(paymentLine("outgoing", "Success", "10 CKB")).toBe("Paid 10 CKB");
    expect(paymentLine("incoming", "Open", "5 CKB")).toMatch(/^Ready to receive 5 CKB/);
    expect(paymentLine("incoming", "Success", "5 CKB")).toBe("Received 5 CKB");
  });
});

