import { describe, expect, it } from "vitest";
import { parseMoneyToCents, parseMoneyToMicros } from "../../src/ai/native-pdf/native-pdf-money.js";

describe("signed money text forms", () => {
  it.each(["$-123.45", "$ -123.45", "($123.45)", "$(123.45)", "123.45-", "-$123.45", "(123.45)"])("%s is negative 12345 cents", (text) => {
    expect(parseMoneyToCents(text)).toEqual({ ok: true, cents: -12_345 });
  });

  it.each(["12.34.56", "1e5", "NaN", "$--1", "-$1-", "$(1.00", "$ ()", "9999999999999999.00"])("%s is rejected", (text) => {
    expect(parseMoneyToCents(text).ok).toBe(false);
  });

  it("keeps sub-cent share prices exact in micros and rejects them as cents", () => {
    expect(parseMoneyToMicros("$12.3456")).toEqual({ ok: true, micros: 12_345_600 });
    expect(parseMoneyToMicros("$ -0.000001")).toEqual({ ok: true, micros: -1 });
    expect(parseMoneyToCents("$12.3456")).toEqual({ ok: false, reason: "too_many_decimals" });
    expect(parseMoneyToMicros("1.1234567").ok).toBe(false);
  });
});
