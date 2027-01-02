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

  it("excludes California employer HSA additions from the default Indiana flat-rate OSTC base and falls back with a prompt when overlap is unattributable", () => {
    const twoW2Draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "IN",
      hsa: { coverage: "self", eligibleMonths: 12 },
      w2s: [
        { id: "w-in", owner: "primary", employer: "IN Co", state: "IN", box1WagesCents: 7_500_000, box2FedWithheldCents: 0 },
        {
          id: "w-ca",
          owner: "primary",
          employer: "CA Co",
          state: "CA",
          box1WagesCents: 7_100_000,
          box16StateWagesCents: 7_500_000,
          box2FedWithheldCents: 0,
          box12: [{ code: "W", amountCents: 400_000 }],
        },
      ],
      partYearStates: [
        { state: "IN", residency: "full_year" },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: 7_500_000 },
      ],
    };
    const exactSource = calculateReturn(twoW2Draft);
    const inExact = exactSource.stateReturns!.find((r) => r.code === "IN")!;
    expect(inExact.otherStateTaxCreditCents).toBe(213_000);
    expect(inExact.totalTaxCents).toBe(inExact.apportionedTaxBeforeCreditsCents - 213_000);
    expect(exactSource.invariants).toEqual([]);

    const ratioSource = calculateReturn({
      ...twoW2Draft,
      partYearStates: [
        { state: "IN", residency: "full_year" },
        { state: "CA", residency: "nonresident", apportionmentRatio: 0.5 },
      ],
    });
    expect(ratioSource.stateReturns!.find((r) => r.code === "IN")!.otherStateTaxCreditCents).toBe(213_000);

    const box1Source = calculateReturn({
      ...twoW2Draft,
      partYearStates: [
        { state: "IN", residency: "full_year" },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: 7_100_000 },
      ],
    });
    expect(box1Source.stateReturns!.find((r) => r.code === "IN")!.otherStateTaxCreditCents).toBe(213_000);

    const withUiOffset = calculateReturn({ ...twoW2Draft, form1099Gs: [{ id: "g1", box1UnemploymentCents: 600_000 }] });
    expect(withUiOffset.stateReturns!.find((r) => r.code === "IN")!.otherStateTaxCreditCents).toBe(213_000);

    const unattributable = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "IN",
      hsa: { coverage: "self", eligibleMonths: 12 },
      w2s: [
        {
          id: "w-all",
          owner: "primary",
          employer: "Multi Co",
          state: "IN",
          box1WagesCents: 14_600_000,
          box2FedWithheldCents: 0,
          box12: [{ code: "W", amountCents: 400_000 }],
        },
      ],
      partYearStates: [
        { state: "IN", residency: "full_year" },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: 7_500_000 },
      ],
    });
    const inFallback = unattributable.stateReturns!.find((r) => r.code === "IN")!;
    expect(inFallback.otherStateTaxCreditCents).toBe(217_500);
    expect(inFallback.otherStateTaxCreditCents).toBeLessThan(225_000);
    expect(
      inFallback.warnings.some((w) => w.code === "STATE_OTHER_STATE_TAX_CREDIT_ESTIMATE" && w.message.includes("doubleTaxedIncomeCents")),
    ).toBe(true);
    expect(unattributable.invariants).toEqual([]);

    const explicitOverlap = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "IN",
      hsa: { coverage: "self", eligibleMonths: 12 },
      w2s: [
        {
          id: "w-all",
          owner: "primary",
          employer: "Multi Co",
          state: "IN",
          box1WagesCents: 14_600_000,
          box2FedWithheldCents: 0,
          box12: [{ code: "W", amountCents: 400_000 }],
        },
      ],
      partYearStates: [
        { state: "IN", residency: "full_year" },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: 7_500_000, doubleTaxedIncomeCents: 7_100_000 },
      ],
    });
    expect(explicitOverlap.stateReturns!.find((r) => r.code === "IN")!.otherStateTaxCreditCents).toBe(213_000);
  });

  it("matches the independent mutually-taxable flat-rate oracle for Indiana residents with California HSA wage differences across 2022-2026", () => {
    runProperty({
      name: "IN resident with CA W-2 employer HSA excludes CA-only HSA dollars from default OSTC cap",
      runs: 60,
      baseSeed: 0x494e_4341,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        withCounty: rng.bool(0.4),
        inWagesCents: rng.int(50_000, 140_000) * 100,
        caBox1WagesCents: rng.int(40_000, 120_000) * 100,
        caHsaBox12Cents: rng.int(500, 3_600) * 100,
        caRentalCents: rng.bool(0.4) ? rng.int(2_000, 20_000) * 100 : 0,
      }),
      check: (c) => {
        const caSourceCents = c.caBox1WagesCents + c.caHsaBox12Cents + c.caRentalCents;
        const mutualSourceCents = c.caBox1WagesCents + c.caRentalCents;
        const res = calculateReturn({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          roundingMode: c.roundingMode,
          state: "IN",
          hsa: { coverage: "self", eligibleMonths: 12 },
          ...(c.withCounty ? { inCounty: "Marion" } : {}),
          ...(c.caRentalCents > 0 ? { scheduleEOrdinaryIncomeCents: c.caRentalCents } : {}),
          w2s: [
            { id: "w-in", owner: "primary", employer: "IN Co", state: "IN", box1WagesCents: c.inWagesCents, box2FedWithheldCents: 0 },
            {
              id: "w-ca",
              owner: "primary",
              employer: "CA Co",
              state: "CA",
              box1WagesCents: c.caBox1WagesCents,
              box16StateWagesCents: c.caBox1WagesCents + c.caHsaBox12Cents,
              box2FedWithheldCents: 0,
              box12: [{ code: "W", amountCents: c.caHsaBox12Cents }],
            },
          ],
          partYearStates: [
            { state: "IN", residency: "full_year" },
            { state: "CA", residency: "nonresident", stateSourceIncomeCents: caSourceCents },
          ],
        });
        const inRow = res.stateReturns!.find((r) => r.code === "IN")!;
        const caRow = res.stateReturns!.find((r) => r.code === "CA")!;
        const stateTaxOnly = inRow.ostcEligibleTaxCents ?? inRow.apportionedTaxBeforeCreditsCents;
        const rate = IN_STATUTORY_RATES[c.taxYear];
        const expected = Math.min(
          oracleInFlatTax(Math.min(mutualSourceCents, inRow.taxableIncomeCents), rate, c.roundingMode),
          caRow.apportionedTaxBeforeCreditsCents,
          stateTaxOnly,
        );
        const inflated = Math.min(
          oracleInFlatTax(Math.min(caSourceCents, inRow.taxableIncomeCents), rate, c.roundingMode),
          caRow.apportionedTaxBeforeCreditsCents,
          stateTaxOnly,
        );
        expect(inRow.otherStateTaxCreditCents).toBe(expected);
        if (caRow.apportionedTaxBeforeCreditsCents > expected && inRow.taxableIncomeCents > mutualSourceCents) {
          expect(inRow.otherStateTaxCreditCents).toBeLessThan(inflated);
        }
        expect(res.invariants).toEqual([]);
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
