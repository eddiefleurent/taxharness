import { describe, expect, it } from "vitest";
import { parseMoneyToCents, parseMoneyToMicros } from "../../src/ai/native-pdf/native-pdf-money.js";
import { runProperty } from "../helpers/property-harness.js";

describe("signed money text forms", () => {
  it.each([
    "$-123.45",
    "$ -123.45",
    "$ - 123.45",
    "($123.45)",
    "($ 123.45)",
    "$(123.45)",
    "$ (123.45)",
    "123.45-",
    "123.45\u2212",
    "123.45\u2013",
    "-$123.45",
    "-$ 123.45",
    "(123.45)",
    "\u2212123.45",
    "\u2013123.45",
    "\u2012123.45",
    "\u2010123.45",
    "\u2011123.45",
    "- 123.45",
    "- $123.45",
    "- $ 123.45",
    "\u2212$123.45",
    "\u2013 $ 123.45",
    "USD \u2212123.45",
    "USD - $123.45",
    "USD\n-123.45",
  ])("%s is negative 12345 cents", (text) => {
    expect(parseMoneyToCents(text)).toEqual({ ok: true, cents: -12_345 });
  });

  it.each([
    "+1,234.56",
    "+$1,234.56",
    "+$ 1,234.56",
    "+ 1,234.56",
    "+ $1,234.56",
    "+ $ 1,234.56",
    "$+1,234.56",
    "$ +1,234.56",
    "$ + 1,234.56",
    "USD +1,234.56",
    "USD +$1,234.56",
    "$\n1,234.56",
    "USD\n1,234.56",
  ])("%s is positive 123456 cents", (text) => {
    expect(parseMoneyToCents(text)).toEqual({ ok: true, cents: 123_456 });
  });

  it.each(["-0.00", "\u22120.00", "\u20130.00", "- 0.00", "+0.00", "($0.00)", "0.00-"])("%s normalizes zero without -0", (text) => {
    const parsed = parseMoneyToCents(text);
    expect(parsed).toEqual({ ok: true, cents: 0 });
    expect(parsed.ok && Object.is(parsed.cents, 0)).toBe(true);
  });

  it.each([
    "12.34.56",
    "1e5",
    "NaN",
    "$--1",
    "-$1-",
    "$-1-",
    "+$1-",
    "$+1-",
    "$(1.00",
    "$ ()",
    "9999999999999999.00",
    "+-100",
    "--100",
    "-+100",
    "++100",
    "\u2212\u2212100",
    "+\u2212100",
    "$+-100",
    "$-+100",
    "+-123.45",
    "+123.45-",
    "+123.45\u2212",
    "123.45+",
    "123.45--",
    "(+123.45)",
    "(-$100)",
    "($-100)",
    "(+$100)",
    "($+100)",
    "(-100)",
    "(\u2212100)",
    "$(-100)",
    "$(+100)",
    "-($100)",
    "+($100)",
    "+$ -5",
    "- $ -5",
    "1 000.00",
    "1,2",
    "1,00",
    "1,2345",
    "1234,567",
    "1,234,56",
    ",100",
    "1,,000",
    "1,000.",
    ".",
    "+.",
    "-.",
    "-$",
    "+$",
    "123\n456",
    "12\n.34",
    "1,234.\n56",
  ])("%s is rejected", (text) => {
    expect(parseMoneyToCents(text)).toEqual({ ok: false, reason: text.startsWith("9999") ? "unsafe_integer" : "unparseable" });
  });

  it("rejects pathological long malformed inputs in linear time", () => {
    expect(parseMoneyToCents(`+${" ".repeat(50_000)}!`)).toEqual({ ok: false, reason: "unparseable" });
    expect(parseMoneyToCents(`1${",234".repeat(10_000)}!`)).toEqual({ ok: false, reason: "unparseable" });
    expect(parseMoneyToCents(`${"1".repeat(50_000)}!`)).toEqual({ ok: false, reason: "unparseable" });
  });

  it("keeps sub-cent share prices exact in micros and rejects them as cents", () => {
    expect(parseMoneyToMicros("$12.3456")).toEqual({ ok: true, micros: 12_345_600 });
    expect(parseMoneyToMicros("+$12.3456")).toEqual({ ok: true, micros: 12_345_600 });
    expect(parseMoneyToMicros("$ -0.000001")).toEqual({ ok: true, micros: -1 });
    expect(parseMoneyToMicros("\u22120.000001")).toEqual({ ok: true, micros: -1 });
    expect(parseMoneyToCents("$12.3456")).toEqual({ ok: false, reason: "too_many_decimals" });
    expect(parseMoneyToMicros("1.1234567")).toEqual({ ok: false, reason: "too_many_decimals" });
  });

  it("property: printed sign, Unicode dash, and spacing forms parse to exact signed cents", () => {
    runProperty({
      name: "printed money sign and dash variants",
      runs: 120,
      baseSeed: 0x51a9e,
      generate: (rng) => ({
        dollars: rng.int(0, 999_999),
        cents: rng.int(0, 99),
        variant: rng.pick([
          { prefix: "+", suffix: "", sign: 1 },
          { prefix: "+$", suffix: "", sign: 1 },
          { prefix: "+ ", suffix: "", sign: 1 },
          { prefix: "+ $", suffix: "", sign: 1 },
          { prefix: "$ + ", suffix: "", sign: 1 },
          { prefix: "USD +$", suffix: "", sign: 1 },
          { prefix: "\u2212", suffix: "", sign: -1 },
          { prefix: "\u2013", suffix: "", sign: -1 },
          { prefix: "\u2012", suffix: "", sign: -1 },
          { prefix: "- ", suffix: "", sign: -1 },
          { prefix: "- $", suffix: "", sign: -1 },
          { prefix: "$ - ", suffix: "", sign: -1 },
          { prefix: "\u2212$", suffix: "", sign: -1 },
          { prefix: "($", suffix: ")", sign: -1 },
          { prefix: "", suffix: "\u2212", sign: -1 },
        ] as const),
      }),
      check: ({ dollars, cents, variant }) => {
        const expectedMagnitude = dollars * 100 + cents;
        const expected = expectedMagnitude === 0 ? 0 : variant.sign * expectedMagnitude;
        const formatted = `${dollars.toLocaleString("en-US")}.${String(cents).padStart(2, "0")}`;
        const parsed = parseMoneyToCents(`${variant.prefix}${formatted}${variant.suffix}`);
        expect(parsed).toEqual({ ok: true, cents: expected });
        expect(parsed.ok && Object.is(parsed.cents, expected)).toBe(true);
      },
    });
  });
});
