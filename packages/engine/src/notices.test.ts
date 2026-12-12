import { describe, expect, it } from "vitest";
import { newSigningKey, noticeText, publicKeyOf, signNotice, verifyNotice, type NoticeBody } from "./notices.js";

const body: NoticeBody = { rsvp: "r1", hash: `0x${"ab".repeat(32)}`, kind: "released", outcome: "released_checkin", at: 1_790_000_000_000 };

describe("signed notices", () => {
  const { secretKey, publicKey } = newSigningKey();

  it("derives the public key from the secret key", () => {
    expect(publicKeyOf(secretKey)).toBe(publicKey);
  });

  it("verifies a notice signed by the engine key", () => {
    expect(verifyNotice(signNotice(body, secretKey), publicKey)).toBe(true);
  });

  it("refuses a notice signed by another key", () => {
    const other = newSigningKey();
    expect(verifyNotice(signNotice(body, other.secretKey), publicKey)).toBe(false);
  });

  it("refuses any changed field", () => {
    const notice = signNotice(body, secretKey);
    for (const change of [{ rsvp: "r2" }, { hash: `0x${"cd".repeat(32)}` }, { kind: "checked_in" as const }, { outcome: "released_cancel" }, { at: body.at + 1 }]) {
      expect(verifyNotice({ ...notice, ...change }, publicKey)).toBe(false);
    }
  });

  it("refuses garbage instead of throwing", () => {
    expect(verifyNotice({ ...body, sig: "zz" }, publicKey)).toBe(false);
    expect(verifyNotice({ ...signNotice(body, secretKey) }, "nothex")).toBe(false);
  });

  it("signs a fixed text that anyone can rebuild", () => {
    expect(noticeText(body)).toBe(`["showup-notice-1","r1","0x${"ab".repeat(32)}","released","released_checkin",1790000000000]`);
  });
});
