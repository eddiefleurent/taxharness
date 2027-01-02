import { describe, expect, it } from "vitest";
import { FILING_STATUSES, TAX_YEARS, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { roundLineCents } from "../helpers/properties-multistate-other-state-credit-helpers.js";
import { runProperty } from "../helpers/property-harness.js";

const IN_STATUTORY_RATES: Readonly<Record<(typeof TAX_YEARS)[number], bigint>> = {
  2022: 32_300n,
  2023: 31_500n,
  2024: 30_500n,
  2025: 30_000n,
  2026: 29_500n,
};

function oracleInFlatTax(incomeCents: number, rateMillionths: bigint, mode: "cents" | "wholeDollar"): number {
  if (incomeCents <= 0) return 0;
  const num = BigInt(incomeCents) * rateMillionths;
  const den = 1_000_000n;
  if (mode === "wholeDollar") return Number(((num + (den * 100n) / 2n) / (den * 100n)) * 100n);
  return Number((num + den / 2n) / den);
}

function inBaseDraft(
  taxYear: (typeof TAX_YEARS)[number],
  filingStatus: (typeof FILING_STATUSES)[number],
  roundingMode: "cents" | "wholeDollar",
  withCounty: boolean,
  wagesCents: number,
  dependentsCount = 0,
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    roundingMode,
    state: "IN",
    ...(withCounty ? { inCounty: "Marion" } : {}),
    ...(dependentsCount > 0
      ? {
          dependents: Array.from({ length: dependentsCount }, () => ({
            qualifyingChildUnder17: true,
            meetsCitizenshipRequirement: true,
            tin: "work_ssn" as const,
          })),
        }
      : {}),
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "IN", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
}

describe("Indiana multi-state flat-rate OSTC ledger and Virginia border-state guard edge cases", () => {
  it("enforces the Indiana multi-state aggregate flat-rate ledger across 2022-2026 without crediting county tax", () => {
    runProperty({
      name: "IN multi-state aggregate flat-rate ledger across 2022-2026",
      runs: 80,
      baseSeed: 0x494e_4d53,
      generate: (rng) => {
        const wagesCents = rng.cents(60_000, 240_000);
        const caDoubleTaxed = rng.int(1_000_000, wagesCents);
        return {
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          withCounty: rng.bool(0.5),
          wagesCents,
          caDoubleTaxed,
          nyDoubleTaxed: rng.bool(0.3) ? caDoubleTaxed : rng.int(1_000_000, wagesCents),
          caPaid: rng.cents(500, 10_000),
          nyPaid: rng.cents(500, 10_000),
        };
      },
      check: (c) => {
        const result = calculateReturn({
          ...inBaseDraft(c.taxYear, c.filingStatus, c.roundingMode, c.withCounty, c.wagesCents),
          partYearStates: [
            { state: "IN", residency: "full_year" },
            {
              state: "CA",
              residency: "nonresident",
              stateSourceIncomeCents: c.caDoubleTaxed,
              doubleTaxedIncomeCents: c.caDoubleTaxed,
              actualOtherStateTaxPaidCents: c.caPaid,
            },
            {
              state: "NY",
              residency: "nonresident",
              stateSourceIncomeCents: c.nyDoubleTaxed,
              doubleTaxedIncomeCents: c.nyDoubleTaxed,
              actualOtherStateTaxPaidCents: c.nyPaid,
            },
          ],
        });
        const inRow = result.stateReturns!.find((r) => r.code === "IN")!;
        const stateTaxOnly = inRow.ostcEligibleTaxCents ?? inRow.apportionedTaxBeforeCreditsCents;
        const rate = IN_STATUTORY_RATES[c.taxYear];
        const totalFlatCap = oracleInFlatTax(inRow.taxableIncomeCents, rate, c.roundingMode);
        const caCap = oracleInFlatTax(Math.min(c.caDoubleTaxed, inRow.taxableIncomeCents), rate, c.roundingMode);
        const nyCap = oracleInFlatTax(Math.min(c.nyDoubleTaxed, inRow.taxableIncomeCents), rate, c.roundingMode);
        const expectedCa = Math.min(caCap, roundLineCents(c.caPaid, c.roundingMode), stateTaxOnly, totalFlatCap);
        const expectedNy = Math.min(nyCap, roundLineCents(c.nyPaid, c.roundingMode), stateTaxOnly - expectedCa, totalFlatCap - expectedCa);
        expect(inRow.otherStateTaxCreditCents).toBe(expectedCa + expectedNy);
        expect(inRow.otherStateTaxCreditCents).toBeLessThanOrEqual(stateTaxOnly);
        expect(inRow.otherStateTaxCreditCents).toBeLessThanOrEqual(totalFlatCap);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("applies Indiana flat-rate OSTC cap and aggregate ledger in the default multi-state path across 2022-2026", () => {
    runProperty({
      name: "IN default-path flat-rate OSTC cap and aggregate ledger across 2022-2026",
      runs: 80,
      baseSeed: 0x494e_4446,
      generate: (rng) => {
        const wagesCents = rng.cents(60_000, 240_000);
        const multiState = rng.bool(0.5);
        const nySource = rng.int(1_000_000, multiState ? Math.floor(wagesCents / 2) : wagesCents);
        return {
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          withCounty: rng.bool(0.5),
          dependentsCount: rng.int(0, 3),
          wagesCents,
          multiState,
          caSource: multiState ? rng.int(1_000_000, wagesCents - nySource) : 0,
          nySource,
        };
      },
      check: (c) => {
        const nr = c.multiState
          ? [
              { state: "CA" as const, residency: "nonresident" as const, stateSourceIncomeCents: c.caSource },
              { state: "NY" as const, residency: "nonresident" as const, stateSourceIncomeCents: c.nySource },
            ]
          : [{ state: "NY" as const, residency: "nonresident" as const, stateSourceIncomeCents: c.nySource }];
        const base = inBaseDraft(c.taxYear, c.filingStatus, c.roundingMode, c.withCounty, c.wagesCents, c.dependentsCount);
        const defRes = calculateReturn({ ...base, partYearStates: [{ state: "IN", residency: "full_year" }, ...nr] });
        const expRes = calculateReturn({
          ...base,
          partYearStates: [
            { state: "IN", residency: "full_year" },
            ...nr.map((s) => ({ ...s, doubleTaxedIncomeCents: s.stateSourceIncomeCents })),
          ],
        });
        const inRow = defRes.stateReturns!.find((r) => r.code === "IN")!;
        const stateTaxOnly = inRow.ostcEligibleTaxCents ?? inRow.apportionedTaxBeforeCreditsCents;
        const rate = IN_STATUTORY_RATES[c.taxYear];
        const totalFlatCap = oracleInFlatTax(inRow.taxableIncomeCents, rate, c.roundingMode);
        let [remState, remFlat, expected] = [stateTaxOnly, totalFlatCap, 0];
        for (const s of nr) {
          const otherTax = defRes.stateReturns!.find((r) => r.code === s.state)!.apportionedTaxBeforeCreditsCents;
          const credit = Math.min(
            oracleInFlatTax(Math.min(s.stateSourceIncomeCents, inRow.taxableIncomeCents), rate, c.roundingMode),
            otherTax,
            remState,
            remFlat,
          );
          remState -= credit;
          remFlat -= credit;
          expected += credit;
        }
        expect(inRow.otherStateTaxCreditCents).toBe(expected);
        expect(inRow.otherStateTaxCreditCents).toBe(expRes.stateReturns!.find((r) => r.code === "IN")!.otherStateTaxCreditCents);
        expect(inRow.otherStateTaxCreditCents).toBeLessThanOrEqual(stateTaxOnly);
        expect(inRow.otherStateTaxCreditCents).toBeLessThanOrEqual(totalFlatCap);
        expect(defRes.invariants).toEqual([]);
      },
    });
  });

  it("preserves MD/VA reciprocal wage exemption when tax-exempt municipal interest is present with only an apportionment ratio", () => {
    const cases: readonly { label: string; extra: Partial<TaxReturnInputDraft> }[] = [
      {
        label: "1099-INT box 8 tax-exempt municipal interest",
        extra: { form1099Ints: [{ id: "muni", payer: "Muni Fund", box1InterestCents: 0, box8TaxExemptInterestCents: 500_000 }] },
      },
      {
        label: "1099-DIV exempt-interest dividends",
        extra: {
          form1099Divs: [{ id: "muni-div", payer: "Muni ETF", box1aOrdinaryDividendsCents: 0, exemptInterestDividendsCents: 500_000 }],
        },
      },
    ];
    for (const { label, extra } of cases) {
      const result = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "VA",
        w2s: [
          {
            id: "w-md",
            owner: "primary",
            employer: "Maryland Co",
            state: "MD",
            box1WagesCents: 8_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 320_000,
          },
        ],
        ...extra,
        partYearStates: [
          { state: "VA", residency: "full_year" },
          { state: "MD", residency: "nonresident", apportionmentRatio: 1 },
        ],
      });
      const va = result.stateReturns!.find((r) => r.code === "VA")!;
      const md = result.stateReturns!.find((r) => r.code === "MD")!;
      expect(md.taxableIncomeCents, label).toBe(0);
      expect(md.totalTaxCents, label).toBe(0);
      expect(md.refundCents, label).toBe(320_000);
      expect(va.otherStateTaxCreditCents, label).toBe(0);
      expect(result.invariants, label).toEqual([]);
    }
  });
});
