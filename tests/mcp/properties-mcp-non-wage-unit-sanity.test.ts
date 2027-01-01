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
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
};

const CENT_W2 = [{ id: "w2-1", owner: "primary", employer: "Example Corp", box1WagesCents: 12_000_000, box2FedWithheldCents: 2_000_000 }];

describe("Property: taxharness_validate non-wage unit sanity hints cover all major forms", () => {
  it("flags whole-dollar entries on retirement, Schedule C, Form 1098, Schedule A, and itemized deductions", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1_000, max: 99_999 }),
        fc.integer({ min: 1_000, max: 99_999 }),
        fc.integer({ min: 1_000, max: 99_999 }),
        (a, b, c) => {
          const retireeHints = validateHints({
            ...BASE,
            form1099Rs: [{ id: "r-1", payer: "Pension", box1GrossDistributionCents: a, box2aTaxableAmountCents: b }],
            ssa1099s: [{ box5NetBenefitsCents: c, box6FederalTaxWithheldCents: 0 }],
          });
          expect(retireeHints.some((h) => h.includes("1099-R #1 box1GrossDistributionCents"))).toBe(true);
          expect(retireeHints.some((h) => h.includes("1099-R #1 box2aTaxableAmountCents"))).toBe(true);
          expect(retireeHints.some((h) => h.includes("SSA-1099 #1 box5NetBenefitsCents"))).toBe(true);
          expect(retireeHints.at(-1)?.startsWith("Summary: 3 amount(s)")).toBe(true);

          const bizHints = validateHints({
            ...BASE,
            scheduleCBusinesses: [{ id: "b-1", businessName: "Consulting", grossReceiptsCents: a }],
          });
          expect(bizHints.some((h) => h.includes("scheduleCBusinesses #1 grossReceiptsCents"))).toBe(true);
          expect(bizHints.at(-1)?.startsWith("Summary: 1 amount(s)")).toBe(true);

          const f1098Hints = validateHints({
            ...BASE,
            form1098s: [{ id: "m-1", lender: "Bank", box1MortgageInterestCents: a, box6PointsPaidCents: 0, box10PropertyTaxesCents: b }],
          });
          expect(f1098Hints.some((h) => h.includes("1098 #1 box1MortgageInterestCents"))).toBe(true);
          expect(f1098Hints.some((h) => h.includes("1098 #1 box10PropertyTaxesCents"))).toBe(true);

          const schAHints = validateHints({
            ...BASE,
            scheduleA: {
              mortgageInterestCents: a,
              stateAndLocalTaxesCents: b,
              realEstateTaxesCents: c,
              charitableCashCents: Math.max(100, Math.floor(a / 2)),
            },
          });
          expect(schAHints.some((h) => h.includes("scheduleA.mortgageInterestCents"))).toBe(true);
          expect(schAHints.some((h) => h.includes("scheduleA.stateAndLocalTaxesCents"))).toBe(true);
          expect(schAHints.some((h) => h.includes("scheduleA.realEstateTaxesCents"))).toBe(true);
          expect(schAHints.some((h) => h.includes("scheduleA.charitableCashCents"))).toBe(true);

          const itemizedHints = validateHints({ ...BASE, itemizedDeductionsCents: a });
          expect(itemizedHints.some((h) => h.includes("itemizedDeductionsCents"))).toBe(true);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("flags whole-dollar entries on OBBB, HSA, Form 8606, spouse Schedule C, estimated payments, and carryforwards", () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 9_999 }), (dollars) => {
        const profiles: Array<[Record<string, unknown>, string[]]> = [
          [
            {
              ...BASE,
              obbbDeductions: {
                qualifiedTipsCents: dollars,
                qualifiedOvertimeCents: dollars,
                primaryQualifiedOvertimeCents: dollars,
                spouseQualifiedOvertimeCents: dollars,
                qualifiedAutoLoanInterestCents: dollars,
                nonItemizerCharitableCashCents: dollars,
              },
            },
            [
              "obbbDeductions.qualifiedTipsCents",
              "obbbDeductions.qualifiedOvertimeCents",
              "obbbDeductions.primaryQualifiedOvertimeCents",
              "obbbDeductions.spouseQualifiedOvertimeCents",
              "obbbDeductions.qualifiedAutoLoanInterestCents",
              "obbbDeductions.nonItemizerCharitableCashCents",
            ],
          ],
          [
            { ...BASE, hsa: { coverage: "self", directContributionsCents: dollars, yearEndAccountValueCents: dollars } },
            ["hsa.directContributionsCents", "hsa.yearEndAccountValueCents"],
          ],
          [
            {
              ...BASE,
              form8606: { nondeductibleBasisCents: dollars, rothConversionCents: dollars },
              spouseForm8606: { priorBasisCents: dollars, yearEndTraditionalIraValueCents: dollars },
            },
            [
              "form8606.nondeductibleBasisCents",
              "form8606.rothConversionCents",
              "spouseForm8606.priorBasisCents",
              "spouseForm8606.yearEndTraditionalIraValueCents",
            ],
          ],
          [{ ...BASE, filingStatus: "mfj", spouseScheduleCNetProfitCents: dollars }, ["spouseScheduleCNetProfitCents"]],
          [
            {
              ...BASE,
              fedEstimatedPaymentsCents: dollars,
              ncEstimatedPaymentsCents: dollars,
              stateEstimatedPaymentsCents: { CA: dollars },
            },
            ["fedEstimatedPaymentsCents", "ncEstimatedPaymentsCents", "stateEstimatedPaymentsCents.CA"],
          ],
          [
            {
              ...BASE,
              priorShortTermLossCarryforwardCents: dollars,
              priorLongTermLossCarryforwardCents: dollars,
              priorYearAmtCreditCents: dollars,
              priorForeignTaxCreditCarryforwardCents: dollars,
              priorQbiLossCarryforwardCents: dollars,
            },
            [
              "priorShortTermLossCarryforwardCents",
              "priorLongTermLossCarryforwardCents",
              "priorYearAmtCreditCents",
              "priorForeignTaxCreditCarryforwardCents",
              "priorQbiLossCarryforwardCents",
            ],
          ],
        ];
        for (const [profile, expectedLabels] of profiles) {
          const hints = validateHints(profile);
          expect(hints.length).toBeGreaterThan(0);
          for (const label of expectedLabels) {
            expect(hints.some((h) => h.includes(label))).toBe(true);
          }
          expect(hints.at(-1)?.startsWith("Summary:")).toBe(true);
        }
      }),
      { numRuns: 15 },
    );
  });

  it("flags mixed-scale returns with cent-scaled W-2 and whole-dollar high-magnitude forms while staying silent on small 1099-INT/DIV", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1_000, max: 9_999 }),
        fc.integer({ min: 1_000, max: 9_999 }),
        fc.integer({ min: 100, max: 99_999 }),
        (a, b, smallInterestCents) => {
          const mixedProfiles: Array<[Record<string, unknown>, string]> = [
            [
              { ...BASE, w2s: CENT_W2, scheduleA: { mortgageInterestCents: a, stateAndLocalTaxesCents: b, charitableCashCents: 5_000 } },
              "scheduleA.mortgageInterestCents",
            ],
            [
              {
                ...BASE,
                w2s: CENT_W2,
                form1098s: [
                  { id: "m-1", lender: "Bank", box1MortgageInterestCents: a, box6PointsPaidCents: 0, box10PropertyTaxesCents: b },
                ],
              },
              "1098 #1 box1MortgageInterestCents",
            ],
            [
              {
                ...BASE,
                w2s: CENT_W2,
                form1099Rs: [{ id: "r-1", payer: "IRA", box1GrossDistributionCents: a, box2aTaxableAmountCents: b }],
              },
              "1099-R #1 box1GrossDistributionCents",
            ],
            [
              { ...BASE, w2s: CENT_W2, ssa1099s: [{ box5NetBenefitsCents: a, box6FederalTaxWithheldCents: 0 }] },
              "SSA-1099 #1 box5NetBenefitsCents",
            ],
            [
              {
                ...BASE,
                w2s: CENT_W2,
                form1099Necs: [{ id: "nec-1", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: a }],
              },
              "1099-NEC #1 box1NonemployeeCompensationCents",
            ],
            [
              { ...BASE, w2s: CENT_W2, scheduleCBusinesses: [{ id: "b-1", businessName: "Studio", grossReceiptsCents: a }] },
              "scheduleCBusinesses #1 grossReceiptsCents",
            ],
            [{ ...BASE, w2s: CENT_W2, scheduleCNetProfitCents: a }, "scheduleCNetProfitCents"],
            [{ ...BASE, filingStatus: "mfj", w2s: CENT_W2, spouseScheduleCNetProfitCents: a }, "spouseScheduleCNetProfitCents"],
            [{ ...BASE, w2s: CENT_W2, itemizedDeductionsCents: a }, "itemizedDeductionsCents"],
          ];
          for (const [profile, expectedLabel] of mixedProfiles) {
            const hints = validateHints(profile);
            expect(hints.some((h) => h.includes("W-2 #1"))).toBe(false);
            expect(hints.some((h) => h.includes(expectedLabel))).toBe(true);
            expect(hints.at(-1)?.startsWith("Summary:")).toBe(true);
          }

          expect(
            validateHints({
              ...BASE,
              w2s: CENT_W2,
              form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: smallInterestCents }],
              form1099Divs: [{ id: "div-1", payer: "Fund", box1aOrdinaryDividendsCents: smallInterestCents }],
            }),
          ).toEqual([]);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("detects internal scale contradictions within a single 1099-R or 1098 record", () => {
    fc.assert(
      fc.property(fc.integer({ min: 10_000, max: 200_000 }), fc.integer({ min: 100, max: 9_999 }), (centDollars, rawDollars) => {
        const rHints = validateHints({
          ...BASE,
          form1099Rs: [{ id: "r-1", payer: "IRA", box1GrossDistributionCents: centDollars * 100, box2aTaxableAmountCents: rawDollars }],
        });
        expect(rHints.some((h) => h.includes("box1GrossDistributionCents"))).toBe(false);
        expect(rHints.some((h) => h.includes("1099-R #1 box2aTaxableAmountCents"))).toBe(true);

        const mHints = validateHints({
          ...BASE,
          form1098s: [
            {
              id: "m-1",
              lender: "Bank",
              box1MortgageInterestCents: centDollars * 100,
              box6PointsPaidCents: 0,
              box10PropertyTaxesCents: rawDollars,
            },
          ],
        });
        expect(mHints.some((h) => h.includes("box1MortgageInterestCents"))).toBe(false);
        expect(mHints.some((h) => h.includes("1098 #1 box10PropertyTaxesCents"))).toBe(true);
      }),
      { numRuns: 15 },
    );
  });

  it("returns empty hints for valid cent-scaled versions of all tested profiles", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1_000, max: 250_000 }), (dollars) => {
        const cents = dollars * 100;
        const validProfiles: Array<Record<string, unknown>> = [
          {
            ...BASE,
            form1099Rs: [{ id: "r-1", payer: "Pension", box1GrossDistributionCents: cents, box2aTaxableAmountCents: cents }],
            ssa1099s: [{ box5NetBenefitsCents: cents, box6FederalTaxWithheldCents: 0 }],
          },
          { ...BASE, scheduleCBusinesses: [{ id: "b-1", businessName: "Consulting", grossReceiptsCents: cents }] },
          { ...BASE, form1099Necs: [{ id: "nec-1", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: cents }] },
          { ...BASE, scheduleCNetProfitCents: cents },
          {
            ...BASE,
            w2s: CENT_W2,
            form1098s: [
              { id: "m-1", lender: "Bank", box1MortgageInterestCents: cents, box6PointsPaidCents: 0, box10PropertyTaxesCents: cents },
            ],
            scheduleA: {
              mortgageInterestCents: cents,
              stateAndLocalTaxesCents: cents,
              realEstateTaxesCents: cents,
              charitableCashCents: cents,
            },
          },
          { ...BASE, itemizedDeductionsCents: cents },
          { ...BASE, filingStatus: "mfj", spouseScheduleCNetProfitCents: cents },
          { ...BASE, obbbDeductions: { qualifiedTipsCents: cents, qualifiedAutoLoanInterestCents: cents } },
          { ...BASE, hsa: { coverage: "self", directContributionsCents: cents } },
          { ...BASE, form8606: { nondeductibleBasisCents: cents, rothConversionCents: cents }, spouseForm8606: { priorBasisCents: cents } },
          { ...BASE, fedEstimatedPaymentsCents: cents, ncEstimatedPaymentsCents: cents, stateEstimatedPaymentsCents: { CA: cents } },
          {
            ...BASE,
            priorShortTermLossCarryforwardCents: cents,
            priorLongTermLossCarryforwardCents: cents,
            priorYearAmtCreditCents: cents,
            priorForeignTaxCreditCarryforwardCents: cents,
            priorQbiLossCarryforwardCents: cents,
          },
        ];
        for (const profile of validProfiles) {
          expect(validateHints(profile)).toEqual([]);
        }
      }),
      { numRuns: 15 },
    );
  });

  it("flags 60000 entered for $60,000 on 1099-R, SSA, NEC, and Schedule C while keeping small 1099-INT and 1099-DIV quiet", () => {
    const flaggedProfiles: Array<[Record<string, unknown>, string]> = [
      [
        { ...BASE, form1099Rs: [{ id: "r-1", payer: "IRA", box1GrossDistributionCents: 60_000, box2aTaxableAmountCents: 60_000 }] },
        "1099-R #1 box1GrossDistributionCents",
      ],
      [{ ...BASE, ssa1099s: [{ box5NetBenefitsCents: 60_000, box6FederalTaxWithheldCents: 0 }] }, "SSA-1099 #1 box5NetBenefitsCents"],
      [
        { ...BASE, form1099Necs: [{ id: "nec-1", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: 60_000 }] },
        "1099-NEC #1 box1NonemployeeCompensationCents",
      ],
      [
        { ...BASE, scheduleCBusinesses: [{ id: "b-1", businessName: "Consulting", grossReceiptsCents: 60_000 }] },
        "scheduleCBusinesses #1 grossReceiptsCents",
      ],
      [{ ...BASE, scheduleCNetProfitCents: 60_000 }, "scheduleCNetProfitCents"],
      [{ ...BASE, filingStatus: "mfj", spouseScheduleCNetProfitCents: 60_000 }, "spouseScheduleCNetProfitCents"],
    ];
    for (const [profile, expectedLabel] of flaggedProfiles) {
      const standaloneHints = validateHints(profile);
      expect(standaloneHints.some((h) => h.includes(expectedLabel))).toBe(true);
      expect(standaloneHints.at(-1)?.startsWith("Summary:")).toBe(true);

      expect(validateHints({ ...profile, w2s: CENT_W2 })).toEqual([]);
    }

    const quietProfiles: Array<Record<string, unknown>> = [
      { ...BASE, form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 60_000 }] },
      { ...BASE, form1099Divs: [{ id: "div-1", payer: "Fund", box1aOrdinaryDividendsCents: 60_000 }] },
      {
        ...BASE,
        w2s: CENT_W2,
        form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 1_500 }],
        form1099Divs: [{ id: "div-1", payer: "Fund", box1aOrdinaryDividendsCents: 2_500 }],
      },
      { ...BASE, form1099Rs: [{ id: "r-1", payer: "IRA", box1GrossDistributionCents: 6_000_000, box2aTaxableAmountCents: 6_000_000 }] },
      { ...BASE, ssa1099s: [{ box5NetBenefitsCents: 6_000_000, box6FederalTaxWithheldCents: 0 }] },
      { ...BASE, form1099Necs: [{ id: "nec-1", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: 6_000_000 }] },
      { ...BASE, scheduleCBusinesses: [{ id: "b-1", businessName: "Consulting", grossReceiptsCents: 6_000_000 }] },
      { ...BASE, scheduleCNetProfitCents: 6_000_000 },
      { ...BASE, filingStatus: "mfj", spouseScheduleCNetProfitCents: 6_000_000 },
    ];
    for (const profile of quietProfiles) {
      expect(validateHints(profile)).toEqual([]);
    }
  });

  it("stays quiet on side income from $100 to $999.99 when a W-2 is already cent-scaled", () => {
    fc.assert(
      fc.property(fc.integer({ min: 10_000, max: 99_999 }), (cents) => {
        const sideForms: Array<Record<string, unknown>> = [
          { form1099Necs: [{ id: "nec-1", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: cents }] },
          { form1099Rs: [{ id: "r-1", payer: "IRA", box1GrossDistributionCents: cents, box2aTaxableAmountCents: cents }] },
          { ssa1099s: [{ box5NetBenefitsCents: cents, box6FederalTaxWithheldCents: 0 }] },
          { scheduleCBusinesses: [{ id: "b-1", businessName: "Studio", grossReceiptsCents: cents }] },
        ];
        for (const form of sideForms) {
          expect(validateHints({ ...BASE, w2s: CENT_W2, ...form })).toEqual([]);
        }
      }),
      { numRuns: 20 },
    );
  });

  it("flags a whole-dollar estimated payment whatever correct income accompanies it", () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 9_999 }), fc.integer({ min: 100_000, max: 5_000_000 }), (payment, interest) => {
        const correctIncome: Array<Record<string, unknown>> = [
          { form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: interest }] },
          { w2s: CENT_W2 },
        ];
        for (const income of correctIncome) {
          const hints = validateHints({
            ...BASE,
            ...income,
            fedEstimatedPaymentsCents: payment,
            ncEstimatedPaymentsCents: payment,
            stateEstimatedPaymentsCents: { CA: payment },
          });
          expect(hints).toHaveLength(4);
          expect(hints.some((h) => h.startsWith("fedEstimatedPaymentsCents "))).toBe(true);
          expect(hints.some((h) => h.startsWith("ncEstimatedPaymentsCents "))).toBe(true);
          expect(hints.some((h) => h.startsWith("stateEstimatedPaymentsCents.CA "))).toBe(true);
        }
      }),
      { numRuns: 20 },
    );
  });

  it("does not let a retirement, benefit, or payment hint make $100 to $999.99 capital lots suspect", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 10_000, max: 99_999 }),
        fc.integer({ min: 10_000, max: 99_999 }),
        fc.integer({ min: 100, max: 9_999 }),
        (proceeds, basis, tiny) => {
          const lot = {
            id: "lot-1",
            source: "1099-b",
            broker: "Broker",
            description: "ETF",
            term: "long",
            covered: true,
            proceedsCents: proceeds,
            costBasisCents: basis,
          };
          const others: Array<Record<string, unknown>> = [
            { form1099Rs: [{ id: "r-1", payer: "IRA", box1GrossDistributionCents: 60_000, box2aTaxableAmountCents: 60_000 }] },
            { ssa1099s: [{ box5NetBenefitsCents: tiny, box6FederalTaxWithheldCents: 0 }] },
            { fedEstimatedPaymentsCents: tiny },
            { priorShortTermLossCarryforwardCents: tiny },
          ];
          for (const other of others) {
            const hints = validateHints({ ...BASE, ...other, capitalLots: [lot] });
            expect(hints.length).toBeGreaterThan(0);
            expect(hints.some((h) => h.includes("capitalLots"))).toBe(false);
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  it("caps individual hints at 25 and preserves the trailing Summary line", () => {
    const many1099Rs = Array.from({ length: 20 }, (_, i) => ({
      id: `r-${i + 1}`,
      payer: `Payer ${i + 1}`,
      box1GrossDistributionCents: 20_000,
      box2aTaxableAmountCents: 15_000,
    }));
    const hints = validateHints({ ...BASE, form1099Rs: many1099Rs });
    expect(hints).toHaveLength(26);
    expect(hints[25]).toBe(
      "Summary: 40 amount(s) look like whole dollars rather than integer cents — convert dollars to cents (e.g. $85,000 = 8500000) and confirm every flagged field.",
    );
  });
});
