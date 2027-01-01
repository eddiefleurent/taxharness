import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";

function validateHints(input: Record<string, unknown>): string[] {
  const res = dispatchToolCall("taxharness_validate", { input });
  expect(res.isError).not.toBe(true);
  const payload = JSON.parse(res.content[0]?.text ?? "{}") as { ok: boolean; hints: string[] };
  expect(payload.ok).toBe(true);
  return payload.hints;
}

const BASE = {
  taxYear: 2025,
  filingStatus: "single",
  state: "MA",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
};

describe("Property: taxharness_validate cent-vs-dollar hints avoid false positives on round integer-cent amounts", () => {
  it("does not warn on normal round dollar amounts in integer cents like $640.00 and $7,600.00 on 1099s and capital lots", () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 9_999 }), (dollars) => {
        const cents = dollars * 100;
        const intHints = validateHints({ ...BASE, form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: cents }] });
        expect(intHints).toEqual([]);

        const divHints = validateHints({ ...BASE, form1099Divs: [{ id: "div-1", payer: "Fund", box1aOrdinaryDividendsCents: cents }] });
        expect(divHints).toEqual([]);

        const necHints = validateHints({
          ...BASE,
          form1099Necs: [{ id: "nec-1", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: cents }],
        });
        if (dollars >= 1_000) {
          expect(necHints).toEqual([]);
        } else {
          expect(necHints.some((h) => h.includes("1099-NEC #1 box1NonemployeeCompensationCents"))).toBe(true);
        }

        const lotHints = validateHints({
          ...BASE,
          capitalLots: [
            {
              id: "lot-1",
              source: "1099-b",
              broker: "Broker",
              description: "ETF",
              term: "long",
              covered: true,
              proceedsCents: cents,
              costBasisCents: cents,
            },
          ],
        });
        expect(lotHints).toEqual([]);
      }),
      { numRuns: 30 },
    );

    expect(
      validateHints({
        ...BASE,
        form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 64_000 }],
        form1099Gs: [{ id: "g-1", payerName: "State", box1UnemploymentCents: 760_000 }],
      }),
    ).toEqual([]);
    expect(
      validateHints({
        ...BASE,
        form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 6_400 }],
        form1099Divs: [{ id: "div-1", payer: "Fund", box1aOrdinaryDividendsCents: 640_000 }],
      }),
    ).toEqual([]);
  });

  it("does not warn on legitimate smaller 1099s or part-time cent-scale secondary W-2s when the return already has cent-scale income (>= $10,000)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 10_000, max: 250_000 }),
        fc.integer({ min: 1_000, max: 9_999 }),
        fc.integer({ min: 1, max: 9_999 }),
        (mainDollars, secondaryW2Dollars, secondaryNonWageDollars) => {
          const mainCents = mainDollars * 100;
          const secondaryW2Cents = secondaryW2Dollars * 100;
          const secondaryNonWageCents = secondaryNonWageDollars * 100;
          const withW2Hints = validateHints({
            ...BASE,
            w2s: [
              { id: "w2-1", owner: "primary", employer: "Main Corp", box1WagesCents: mainCents, box2FedWithheldCents: 0 },
              { id: "w2-2", owner: "primary", employer: "Side Corp", box1WagesCents: secondaryW2Cents, box2FedWithheldCents: 0 },
            ],
            form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: secondaryNonWageCents }],
          });
          expect(withW2Hints).toEqual([]);

          const withSsaHints = validateHints({
            ...BASE,
            ssa1099s: [{ box5NetBenefitsCents: mainCents, box6FederalTaxWithheldCents: 0, recipient: "primary" }],
            form1099Divs: [{ id: "div-1", payer: "Fund", box1aOrdinaryDividendsCents: secondaryNonWageCents }],
          });
          expect(withSsaHints).toEqual([]);
        },
      ),
      { numRuns: 25 },
    );

    expect(
      validateHints({
        ...BASE,
        filingStatus: "mfj",
        w2s: [
          { id: "w2-1", owner: "primary", employer: "Main Corp", box1WagesCents: 8_500_000, box2FedWithheldCents: 1_200_000 },
          { id: "w2-2", owner: "spouse", employer: "Part-Time Co", box1WagesCents: 150_000, box2FedWithheldCents: 15_000 },
        ],
      }),
    ).toEqual([]);

    expect(
      validateHints({
        ...BASE,
        w2s: [
          { id: "w2-1", owner: "primary", employer: "Main Corp", box1WagesCents: 8_500_000, box2FedWithheldCents: 1_200_000 },
          { id: "w2-2", owner: "spouse", employer: "Part-Time Co", box1WagesCents: 760_000, box2FedWithheldCents: 64_000 },
        ],
      }),
    ).toEqual([]);
  });

  it("still flags a second W-2 entered in whole-dollar scale even when another W-2 is in integer cents", () => {
    const mixedPair = validateHints({
      ...BASE,
      w2s: [
        { id: "w2-1", owner: "primary", employer: "Main Corp", box1WagesCents: 8_500_000, box2FedWithheldCents: 1_200_000 },
        { id: "w2-2", owner: "spouse", employer: "Spouse Corp", box1WagesCents: 85_000, box2FedWithheldCents: 15_000 },
      ],
    });
    expect(mixedPair.some((h) => h.includes("W-2 #1"))).toBe(false);
    expect(mixedPair.some((h) => h.includes("W-2 #2 box1WagesCents"))).toBe(true);
    expect(mixedPair.some((h) => h.includes("W-2 #2 box2FedWithheldCents"))).toBe(true);

    fc.assert(
      fc.property(fc.integer({ min: 10_000, max: 250_000 }), fc.integer({ min: 1_000, max: 99_999 }), (mainDollars, rawWholeDollars) => {
        const hints = validateHints({
          ...BASE,
          w2s: [
            { id: "w2-1", owner: "primary", employer: "Main Corp", box1WagesCents: mainDollars * 100, box2FedWithheldCents: 0 },
            { id: "w2-2", owner: "spouse", employer: "Spouse Corp", box1WagesCents: rawWholeDollars, box2FedWithheldCents: 0 },
          ],
        });
        expect(hints.some((h) => h.includes("W-2 #1"))).toBe(false);
        expect(hints.some((h) => h.includes("W-2 #2 box1WagesCents"))).toBe(true);
        expect(hints.some((h) => h.startsWith("Summary:"))).toBe(true);
      }),
      { numRuns: 25 },
    );
  });

  it("still warns when all amounts are tiny dollar-like figures on a return with no cent-scale income", () => {
    const w2DollarMistake = validateHints({
      ...BASE,
      w2s: [{ id: "w2-1", owner: "primary", employer: "Main Corp", box1WagesCents: 85_000, box2FedWithheldCents: 12_000 }],
    });
    expect(w2DollarMistake.some((h) => h.includes("W-2 #1 box1WagesCents"))).toBe(true);

    const intDollarMistake = validateHints({ ...BASE, form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 640 }] });
    expect(intDollarMistake.some((h) => h.includes("1099-INT #1 box1InterestCents"))).toBe(true);
  });
});
