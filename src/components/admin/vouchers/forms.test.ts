import { describe, expect, it } from "vitest";
import { formFrom, toBatchInput } from "./GenerateBatchDialog";
import { toResellerInput } from "../resellers/ResellerForm";
import type { VoucherBatch } from "@/lib/resale-api";

const PLAN = "6f1c3c0e-8c55-4c1e-9d43-0d9b1b0a1a11";
const base = () => ({ ...formFrom(), name: "Front desk", planId: PLAN });

describe("voucher batch form", () => {
  it("builds the API body with defaults", () => {
    expect(toBatchInput(base())).toEqual({
      name: "Front desk",
      planId: PLAN,
      quantity: 50,
      codeStyle: { charset: "mixed", length: 8, prefix: "" },
      mode: "single",
      validity: "first_use",
    });
  });

  it("enforces guess-resistant code lengths per style", () => {
    expect(toBatchInput({ ...base(), charset: "numeric", length: "8" })).toMatch(/10 to 12/);
    expect(toBatchInput({ ...base(), charset: "numeric", length: "10" })).toHaveProperty("codeStyle.length", 10);
  });

  it("checks quantity, prefix and windows", () => {
    expect(toBatchInput({ ...base(), quantity: "0" })).toMatch(/Quantity/);
    expect(toBatchInput({ ...base(), quantity: "10001" })).toMatch(/Quantity/);
    expect(toBatchInput({ ...base(), prefix: "TOO-LONG" })).toMatch(/Prefix/);
    expect(toBatchInput({ ...base(), prefix: "ka s" })).toHaveProperty("codeStyle.prefix", "KAS");
    expect(toBatchInput({ ...base(), validity: "fixed_window", windowStart: "2026-12-20T10:00", windowEnd: "2026-12-20T09:00" })).toMatch(/window/);
    expect(toBatchInput({ ...base(), validity: "use_by" })).toMatch(/last day/);
    expect(toBatchInput({ ...base(), validity: "use_by", useBy: "2027-01-31" })).toHaveProperty("useBy", "2027-01-31");
  });

  it("sends optional targeting only when set", () => {
    const body = toBatchInput({ ...base(), nasId: "n1", resellerId: "r1", faceValue: "60", deviceLimit: "2" });
    expect(body).toMatchObject({ nasIds: ["n1"], resellerId: "r1", faceValue: 60, deviceLimit: 2 });
  });

  it("'more like this' copies the style but not a past event window", () => {
    const prior = { name: "Expo", planId: PLAN, quantity: 300, codeStyle: { charset: "letters", length: 7, prefix: "EX" }, mode: "user_pin", validity: "fixed_window", deviceLimit: null, faceValue: 100, resellerId: null, nasIds: [] } as unknown as VoucherBatch;
    const f = formFrom(prior, 50);
    expect(f).toMatchObject({ quantity: "50", charset: "letters", length: "7", prefix: "EX", mode: "user_pin", validity: "first_use", faceValue: "100" });
    expect(f.name).toMatch(/^Expo \(again /);
  });
});

describe("reseller form", () => {
  const ok = { name: "Mama Njeri shop", phone: "0712 345 678", email: "", model: "wholesale" as const, discountPct: "10", creditLimit: "0", siteIds: [], notes: "" };
  it("normalises the phone and drops empty fields", () => {
    expect(toResellerInput(ok)).toEqual({ name: "Mama Njeri shop", phone: "0712345678", model: "wholesale", discountPct: 10, creditLimit: 0, siteIds: [] });
  });
  it("rejects bad input", () => {
    expect(toResellerInput({ ...ok, phone: "12345" })).toMatch(/mobile/);
    expect(toResellerInput({ ...ok, discountPct: "95" })).toMatch(/Discount/);
    expect(toResellerInput({ ...ok, email: "nope" })).toMatch(/email/);
  });
});
