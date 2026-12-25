import { describe, expect, it } from "vitest";
import { parseMoneyToCents, parseMoneyToMicros } from "../../src/ai/native-pdf/native-pdf-money.js";
import { runProperty } from "../helpers/property-harness.js";

describe("signed money text forms", () => {
  it.each([
    "$-123.45",
    "$ -123.45",
    "($123.45)",
    "$(123.45)",
    "123.45-",
    "-$123.45",
    "(123.45)",
    "\u2212123.45",
    "\u2013123.45",
    "- 123.45",
    "- $123.45",
    "\u2212$123.45",
    "\u2013 $ 123.45",
    "USD \u2212123.45",
  ])("%s is negative 12345 cents", (text) => {
    expect(parseMoneyToCents(text)).toEqual({ ok: true, cents: -12_345 });
  });

  it.each(["+1,234.56", "+$1,234.56", "+ 1,234.56", "+ $1,234.56", "+ $ 1,234.56", "$+1,234.56", "USD +1,234.56"])(
    "%s is positive 123456 cents",
    (text) => {
      expect(parseMoneyToCents(text)).toEqual({ ok: true, cents: 123_456 });
    },
  );

  it("parses +$500.00, Unicode dashes, and spaced negatives to exact cents", () => {
    expect(parseMoneyToCents("+$500.00")).toEqual({ ok: true, cents: 50_000 });
    expect(parseMoneyToCents("\u2212500.00")).toEqual({ ok: true, cents: -50_000 });
    expect(parseMoneyToCents("\u2013500.00")).toEqual({ ok: true, cents: -50_000 });
    expect(parseMoneyToCents("- 500.00")).toEqual({ ok: true, cents: -50_000 });
  });

  it.each([
    "12.34.56",
    "1e5",
    "NaN",
    "$--1",
    "-$1-",
    "$(1.00",
    "$ ()",
    "9999999999999999.00",
    "+-123.45",
    "+123.45-",
    "(+123.45)",
    "+-5",
    "-+5",
    "++5",
    "+$ -5",
    "+5-",
    "(+5)",
    "1 000.00",
    "1,00",
    "1,2345",
    ",100",
    "1,,000",
  ])("%s is rejected", (text) => {
    expect(parseMoneyToCents(text)).toEqual({ ok: false, reason: text.startsWith("9999") ? "unsafe_integer" : "unparseable" });
  });

  it("keeps sub-cent share prices exact in micros and rejects them as cents", () => {
    expect(parseMoneyToMicros("$12.3456")).toEqual({ ok: true, micros: 12_345_600 });
    expect(parseMoneyToMicros("+$12.3456")).toEqual({ ok: true, micros: 12_345_600 });
    expect(parseMoneyToMicros("$ -0.000001")).toEqual({ ok: true, micros: -1 });
    expect(parseMoneyToMicros("\u22120.000001")).toEqual({ ok: true, micros: -1 });
    expect(parseMoneyToCents("$12.3456")).toEqual({ ok: false, reason: "too_many_decimals" });
    expect(parseMoneyToMicros("1.1234567").ok).toBe(false);
  });

  it("property: printed sign, Unicode dash, and spacing forms parse to exact signed cents", () => {
    runProperty({
      name: "printed money sign and dash variants",
      runs: 100,
      baseSeed: 0x51a9e,
      generate: (rng) => ({
        dollars: rng.int(0, 999_999),
        cents: rng.int(0, 99),
        variant: rng.pick([
          { prefix: "+", sign: 1 },
          { prefix: "+$", sign: 1 },
          { prefix: "+ ", sign: 1 },
          { prefix: "+ $", sign: 1 },
          { prefix: "\u2212", sign: -1 },
          { prefix: "\u2013", sign: -1 },
          { prefix: "- ", sign: -1 },
          { prefix: "- $", sign: -1 },
          { prefix: "\u2212$", sign: -1 },
        ] as const),
      }),
      check: ({ dollars, cents, variant }) => {
        const expectedMagnitude = dollars * 100 + cents;
        const expected = expectedMagnitude === 0 ? 0 : variant.sign * expectedMagnitude;
        const formatted = `${dollars.toLocaleString("en-US")}.${String(cents).padStart(2, "0")}`;
        expect(parseMoneyToCents(`${variant.prefix}${formatted}`)).toEqual({ ok: true, cents: expected });
      },
    });
  });
});
