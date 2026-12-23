import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MD_505_FIELDS, mapMd505Fields } from "../../src/export/states/az-md-pynr-field-maps.js";
import { MD_502_FIELDS, mapMd502Fields } from "../../src/export/states/co-az-md-in-field-maps.js";
import { CA_540NR_FIELDS, mapCa540NrFields } from "../../src/export/states/state-field-maps.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function mdInput(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "MD",
    mdCounty: "Montgomery",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 10_000_000,
        box2FedWithheldCents: 1_500_000,
        state: "MD",
        box16StateWagesCents: 10_000_000,
        box17StateWithheldCents: 500_000,
      },
    ],
    stateEstimatedPaymentsCents: { MD: 0 },
    ...overrides,
  });
}

describe("property invariants for MD 502/505 additions and CA 540NR CDCC fields", () => {
  it("MD Form 502 resident and part-year satisfy Enter 6 = Enter 2 + Enter 5, Enter 7 = Enter 1 + Enter 6, and Enter 7 - Enter 15 = Enter 16", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 50_000, max: 180_000 }),
        fc.integer({ min: 0, max: 15_000 }),
        fc.integer({ min: 0, max: 15_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        fc.boolean(),
        (wagesDollars, muniDollars, ptetDollars, treasuryDollars, isPartYear) => {
          const input = mdInput({
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Synthetic Employer",
                box1WagesCents: wagesDollars * 100,
                box2FedWithheldCents: 1_000_000,
                state: "MD",
                box16StateWagesCents: wagesDollars * 100,
                box17StateWithheldCents: 400_000,
              },
            ],
            form1099Ints: [
              ...(muniDollars > 0
                ? [
                    {
                      id: "muni",
                      payer: "Muni Fund",
                      box1InterestCents: 0,
                      box8TaxExemptInterestCents: muniDollars * 100,
                      state: "NY" as const,
                    },
                  ]
                : []),
              ...(treasuryDollars > 0
                ? [
                    {
                      id: "ust",
                      payer: "TreasuryDirect",
                      box1InterestCents: treasuryDollars * 100,
                      box3UsTreasuryInterestCents: treasuryDollars * 100,
                    },
                  ]
                : []),
            ],
            k1s:
              ptetDollars > 0
                ? [
                    {
                      id: "k1",
                      entityName: "MD Pass-Through LLC",
                      entityType: "P",
                      nonpassiveIncomeCents: 0,
                      ptetElections: [{ state: "MD", entityPtetPaidCents: ptetDollars * 100, ownerCreditCents: ptetDollars * 100 }],
                    },
                  ]
                : [],
            ...(isPartYear
              ? {
                  partYearStates: [
                    {
                      state: "MD",
                      residency: "part_year",
                      startDate: "2025-01-01",
                      endDate: "2025-06-30",
                      residentDays: 181,
                      apportionmentRatio: 0.5,
                    },
                  ],
                }
              : {}),
          });
          const result = calculateReturn(input);
          const s = result.stateReturns?.[0] ?? result.state;
          const mapped = mapMd502Fields(input, s, result, input.partYearStates?.[0]);

          const enter1 = Number(mapped.text[MD_502_FIELDS.federalAgi]);
          const enter2 = mapped.text[MD_502_FIELDS.muniInterestAddition];
          const enter5 = mapped.text[MD_502_FIELDS.otherAdditions];
          const enter6 = Number(mapped.text[MD_502_FIELDS.additionsTotal]);
          const enter7 = Number(mapped.text[MD_502_FIELDS.additionsAndAgi]);
          const enter15 = Number(mapped.text[MD_502_FIELDS.subtractionsTotal]);
          const enter16 = Number(mapped.text[MD_502_FIELDS.mdAgi]);

          expect(enter2).toBe(muniDollars > 0 ? String(muniDollars) : undefined);
          expect(enter5).toBe(ptetDollars > 0 ? String(ptetDollars) : undefined);
          expect(enter6).toBe(muniDollars + ptetDollars);
          expect(enter7).toBe(enter1 + enter6);
          expect(enter7 - enter15).toBe(enter16);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("MD Form 505 nonresident satisfies Line 19/20 = additions, Line 21 = Line 17 + Line 20, and Line 21 - Line 24 = Line 25", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 60_000, max: 180_000 }),
        fc.integer({ min: 0, max: 15_000 }),
        fc.integer({ min: 0, max: 15_000 }),
        fc.integer({ min: 10, max: 90 }),
        (wagesDollars, muniDollars, ptetDollars, pct) => {
          const input = mdInput({
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Synthetic Employer",
                box1WagesCents: wagesDollars * 100,
                box2FedWithheldCents: 1_000_000,
                state: "MD",
                box16StateWagesCents: Math.round((wagesDollars * pct) / 100) * 100,
                box17StateWithheldCents: 300_000,
              },
            ],
            form1099Ints:
              muniDollars > 0
                ? [{ id: "muni", payer: "Muni Fund", box1InterestCents: 0, box8TaxExemptInterestCents: muniDollars * 100, state: "VA" }]
                : [],
            k1s:
              ptetDollars > 0
                ? [
                    {
                      id: "k1",
                      entityName: "MD Pass-Through LLC",
                      entityType: "P",
                      nonpassiveIncomeCents: 0,
                      ptetElections: [{ state: "MD", entityPtetPaidCents: ptetDollars * 100, ownerCreditCents: ptetDollars * 100 }],
                    },
                  ]
                : [],
            partYearStates: [{ state: "MD", residency: "nonresident", apportionmentRatio: pct / 100 }],
          });
          const result = calculateReturn(input);
          const s = result.stateReturns?.[0] ?? result.state;
          const mapped = mapMd505Fields(input, s, result);
          const expectedAdditions = muniDollars + ptetDollars;

          expect(mapped.text[MD_505_FIELDS.otherAdditions19]).toBe(expectedAdditions > 0 ? String(expectedAdditions) : undefined);
          expect(mapped.text[MD_505_FIELDS.additionsTotal20]).toBe(expectedAdditions > 0 ? String(expectedAdditions) : undefined);
          expect(Number(mapped.text[MD_505_FIELDS.federalPlusAdditions21])).toBe(
            Number(mapped.text[MD_505_FIELDS.agiFederal17]) + expectedAdditions,
          );
          expect(Number(mapped.text[MD_505_FIELDS.federalPlusAdditions21]) - Number(mapped.text[MD_505_FIELDS.subtractionsTotal24])).toBe(
            Number(mapped.text[MD_505_FIELDS.mdAgiBeforeNonMd25]),
          );
        },
      ),
      { numRuns: 25 },
    );
  });

  it("CA Form 540NR satisfies Line 62 = Line 50 + Line 58 and emits Line 62/63 iff either credit is positive", () => {
    const baseInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Employer",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 500_000,
          state: "CA",
          box16StateWagesCents: 3_000_000,
          box17StateWithheldCents: 150_000,
        },
      ],
      stateEstimatedPaymentsCents: { CA: 0 },
      partYearStates: [
        { state: "CA", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181, apportionmentRatio: 0.5 },
      ],
    });
    const baseResult = calculateReturn(baseInput);
    const baseState = baseResult.stateReturns?.[0] ?? baseResult.state;

    fc.assert(
      fc.property(fc.integer({ min: 0, max: 500 }), fc.integer({ min: 0, max: 500 }), (cdccDollars, ostcDollars) => {
        const lines = [
          ...baseState.lines.filter((l) => l.line !== "41"),
          ...(cdccDollars > 0 ? [{ line: "41", label: "California child and dependent care credit", amountCents: cdccDollars * 100 }] : []),
        ];
        const stateWithCredits = { ...baseState, lines, ...(ostcDollars > 0 ? { otherStateTaxCreditCents: ostcDollars * 100 } : {}) };
        const mapped = mapCa540NrFields(baseInput, stateWithCredits, baseResult, baseInput.partYearStates?.[0]);
        const total = cdccDollars + ostcDollars;

        expect(mapped.text[CA_540NR_FIELDS.cdccCredit]).toBe(cdccDollars > 0 ? String(cdccDollars) : undefined);
        expect(mapped.text[CA_540NR_FIELDS.line58CreditAmount]).toBe(ostcDollars > 0 ? String(ostcDollars) : undefined);
        expect(mapped.text[CA_540NR_FIELDS.line58CreditCode]).toBe(ostcDollars > 0 ? "187" : undefined);
        expect(mapped.text[CA_540NR_FIELDS.totalCredits]).toBe(total > 0 ? String(total) : undefined);
        expect(mapped.text[CA_540NR_FIELDS.taxAfterCredits]).toBe(
          total > 0 ? String(Math.round(baseState.totalTaxCents / 100)) : undefined,
        );
      }),
      { numRuns: 30 },
    );
  });

  it("maps real-engine CA Form 540NR CDCC with zero OSTC onto Line 50, Line 62, and Line 63", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Employer",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 500_000,
          state: "CA",
          box16StateWagesCents: 3_000_000,
          box17StateWithheldCents: 150_000,
        },
      ],
      stateEstimatedPaymentsCents: { CA: 0 },
      partYearStates: [
        { state: "CA", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181, apportionmentRatio: 0.5 },
      ],
      dependentCareExpensesCents: 300_000,
      dependentCareQualifyingPersons: 1,
    });
    const result = calculateReturn(input);
    const s = result.stateReturns?.[0] ?? result.state;
    const cdccCents = s.lines.find((l) => l.line === "41")?.amountCents ?? 0;
    expect(cdccCents).toBeGreaterThan(0);
    const mapped = mapCa540NrFields(input, s, result, input.partYearStates?.[0]);
    expect(mapped.text[CA_540NR_FIELDS.cdccCredit]).toBe(String(Math.round(cdccCents / 100)));
    expect(mapped.text[CA_540NR_FIELDS.line58CreditAmount]).toBeUndefined();
    expect(mapped.text[CA_540NR_FIELDS.totalCredits]).toBe(String(Math.round(cdccCents / 100)));
    expect(mapped.text[CA_540NR_FIELDS.taxAfterCredits]).toBe(String(Math.round(s.totalTaxCents / 100)));
  });
});
