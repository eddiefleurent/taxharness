import { describe, expect, it } from "vitest";
import {
  FILING_STATUSES,
  type FilingStatus,
  type RoundingMode,
  TAX_YEARS,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { summarizeMultiStateReturns } from "../../src/tax/states/index.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";
import { runProperty } from "../helpers/property-harness.js";

const IN_RECIPROCAL_PARTNERS: readonly FilingStateCode[] = ["KY", "MI", "OH", "PA", "WI"];

const IN_STATE_RATES_MILLIONTHS: Record<TaxYear, number> = { 2022: 32_300, 2023: 31_500, 2024: 30_500, 2025: 30_000, 2026: 29_500 };

const IN_COUNTY_ORACLE_MILLIONTHS = [
  ["Marion", 20_200],
  ["Hamilton", 11_000],
  ["Lake", 15_000],
  ["Clark", 20_000],
  ["St. Joseph", 17_500],
] as const;

function applyRateOracle(baseCents: number, rateMillionths: number, mode: RoundingMode): number {
  const num = BigInt(baseCents) * BigInt(rateMillionths);
  const den = 1_000_000n;
  if (mode === "wholeDollar") {
    return Number(((num + 50n * den) / (100n * den)) * 100n);
  }
  return Number((2n * num + den) / (2n * den));
}

function roundLineOracle(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  return Math.floor((cents + 50) / 100) * 100;
}

function roundRatioThousandthsOracle(num: number, den: number): bigint {
  if (num <= 0 || den <= 0) return 0n;
  if (num >= den) return 1_000n;
  const n = BigInt(num) * 1_000n;
  const d = BigInt(den);
  return (2n * n + d) / (2n * d);
}

function applyThousandthsOracle(amountCents: number, ratioThousandths: bigint, mode: RoundingMode): number {
  const num = BigInt(amountCents) * ratioThousandths;
  const den = 1_000n;
  if (mode === "wholeDollar") {
    return Number(((num + 50n * den) / (100n * den)) * 100n);
  }
  return Number((2n * num + den) / (2n * den));
}

const makeW2 = (id: string, state: FilingStateCode, wagesCents: number, stateWhCents: number, localWhCents = 0) => ({
  id,
  owner: "primary" as const,
  employer: "Synthetic Employer",
  state,
  box1WagesCents: wagesCents,
  box2FedWithheldCents: 0,
  box3SsWagesCents: 0,
  box7SocialSecurityTipsCents: 0,
  socialSecurityTaxWithheldCents: 0,
  box6MedicareWithheldCents: 0,
  box16StateWagesCents: wagesCents,
  box17StateWithheldCents: stateWhCents,
  box19LocalWithheldCents: localWhCents,
});

describe("Indiana Form IT-40RNR and IT-40PNR reciprocal nonresident county tax", () => {
  it("computes Form IT-40RNR county tax with zero exemptions under 45 IAC 3.1-4-4(g) and settles state and county withholding", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "OH",
      inNonresidentWorkCounty: "Marion",
      w2s: [makeW2("w-in", "IN", 10_000_000, 0, 200_000)],
      partYearStates: [
        { state: "OH", residency: "full_year" },
        { state: "IN", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    };
    const result = calculateReturn(base);
    const ind = result.stateReturns!.find((r) => r.code === "IN")!;
    const oh = result.stateReturns!.find((r) => r.code === "OH")!;
    const summary = summarizeMultiStateReturns(result.stateReturns!);
    expect(ind.formName).toBe("Form IT-40RNR");
    expect(ind.taxableIncomeCents).toBe(0);
    expect(ind.localTaxCents).toBe(202_000);
    expect(ind.totalTaxCents).toBe(202_000);
    expect(ind.localWithholdingCents).toBe(200_000);
    expect(ind.ostcEligibleTaxCents).toBe(0);
    expect(ind.refundCents).toBe(0);
    expect(ind.amountOwedCents).toBe(2_000);
    expect(oh.otherStateTaxCreditCents).toBe(0);
    expect(ind.warnings.some((w) => w.code === "IN_COUNTY_INCOME_TAX_NOT_INCLUDED")).toBe(false);
    expect(summary.totalLocalTaxCents).toBe(202_000);
    expect(summary.netBalanceCents).toBe(summary.totalRefundCents - summary.totalAmountOwedCents);
    expect(result.invariants).toEqual([]);

    const withStateWh = calculateReturn({ ...base, w2s: [makeW2("w-in", "IN", 10_000_000, 300_000, 200_000)] });
    const indWithStateWh = withStateWh.stateReturns!.find((r) => r.code === "IN")!;
    expect(indWithStateWh.formName).toBe("Form IT-40RNR");
    expect(indWithStateWh.totalTaxCents).toBe(202_000);
    expect(indWithStateWh.refundCents).toBe(298_000);
    expect(indWithStateWh.amountOwedCents).toBe(0);
    expect(withStateWh.invariants).toEqual([]);

    const mfjWithDeps = calculateReturn({
      ...base,
      filingStatus: "mfj",
      primaryAge: 67,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [
          { age: 8, tin: "work_ssn", meetsCitizenshipRequirement: true },
          { age: 12, tin: "work_ssn", meetsCitizenshipRequirement: true },
        ],
      },
    });
    const indMfj = mfjWithDeps.stateReturns!.find((r) => r.code === "IN")!;
    expect(indMfj.formName).toBe("Form IT-40RNR");
    expect(indMfj.localTaxCents).toBe(202_000);
    expect(indMfj.totalTaxCents).toBe(202_000);
    expect(mfjWithDeps.invariants).toEqual([]);
  });

  it("applies Form IT-40RNR county tax with zero exemptions when out-of-state investment income is present under ratio or source inputs", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "OH",
      inNonresidentWorkCounty: "Marion",
      w2s: [makeW2("w-in", "IN", 10_000_000, 300_000, 200_000)],
      form1099Ints: [{ id: "i1", payer: "Ohio Bank", box1InterestCents: 2_000_000, box3UsTreasuryInterestCents: 0 }],
      partYearStates: [
        { state: "OH", residency: "full_year" },
        { state: "IN", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    };
    const bySource = calculateReturn(base);
    const byRatio = calculateReturn({
      ...base,
      partYearStates: [
        { state: "OH", residency: "full_year" },
        { state: "IN", residency: "nonresident", apportionmentRatio: 10_000_000 / 12_000_000 },
      ],
    });
    for (const res of [bySource, byRatio]) {
      const ind = res.stateReturns!.find((r) => r.code === "IN")!;
      const oh = res.stateReturns!.find((r) => r.code === "OH")!;
      expect(ind.formName).toBe("Form IT-40RNR");
      expect(ind.taxableIncomeCents).toBe(0);
      expect(ind.localTaxCents).toBe(202_000);
      expect(ind.totalTaxCents).toBe(202_000);
      expect(ind.refundCents).toBe(298_000);
      expect(ind.ostcEligibleTaxCents).toBe(0);
      expect(oh.otherStateTaxCreditCents).toBe(0);
      expect(res.invariants).toEqual([]);
    }
  });

  it("excludes reciprocal wages from IN state tax and Schedule D exemptions while taxing them in Schedule CT-40PNR county base", () => {
    const mixed = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "OH",
      inNonresidentWorkCounty: "Marion",
      w2s: [makeW2("w-in", "IN", 10_000_000, 0, 200_000)],
      scheduleEOrdinaryIncomeCents: 2_000_000,
      partYearStates: [
        { state: "OH", residency: "full_year" },
        { state: "IN", residency: "nonresident", stateSourceIncomeCents: 12_000_000 },
      ],
    });
    const ind = mixed.stateReturns!.find((r) => r.code === "IN")!;
    const oh = mixed.stateReturns!.find((r) => r.code === "OH")!;
    const summary = summarizeMultiStateReturns(mixed.stateReturns!);
    const ratio = roundRatioThousandthsOracle(2_000_000, 12_000_000);
    const proratedEx = applyThousandthsOracle(100_000, ratio, "cents");
    const stateTaxable = 2_000_000 - proratedEx;
    const stateTax = applyRateOracle(stateTaxable, 30_000, "cents");
    const countyTax = applyRateOracle(stateTaxable + 10_000_000, 20_200, "cents");
    expect(ind.formName).toBe("Form IT-40PNR (Schedule A)");
    expect(ind.taxableIncomeCents).toBe(stateTaxable);
    expect(ind.localTaxCents).toBe(countyTax);
    expect(ind.totalTaxCents).toBe(stateTax + countyTax);
    expect(ind.localWithholdingCents).toBe(200_000);
    expect(ind.ostcEligibleTaxCents).toBe(stateTax);
    expect(oh.otherStateTaxCreditCents).toBeLessThanOrEqual(stateTax);
    expect(ind.amountOwedCents).toBe(stateTax + countyTax - 200_000);
    expect(ind.warnings.some((w) => w.code === "IN_COUNTY_INCOME_TAX_NOT_INCLUDED")).toBe(false);
    expect(summary.netBalanceCents).toBe(summary.totalRefundCents - summary.totalAmountOwedCents);
    expect(mixed.invariants).toEqual([]);
  });

  it("never spills excess Schedule D exemptions from small non-reciprocal income into reciprocal wages on Form IT-40PNR", () => {
    const smallNonWage = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "KY",
      inNonresidentWorkCounty: "Clark",
      primaryAge: 68,
      spouseAge: 67,
      w2s: [makeW2("w-in", "IN", 1_000_000, 0, 15_000)],
      scheduleEOrdinaryIncomeCents: 50_000,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [
          { age: 5, tin: "work_ssn", meetsCitizenshipRequirement: true },
          { age: 7, tin: "work_ssn", meetsCitizenshipRequirement: true },
          { age: 9, tin: "work_ssn", meetsCitizenshipRequirement: true },
        ],
      },
      partYearStates: [
        { state: "KY", residency: "full_year" },
        { state: "IN", residency: "nonresident", stateSourceIncomeCents: 1_050_000 },
      ],
    });
    const ind = smallNonWage.stateReturns!.find((r) => r.code === "IN")!;
    expect(ind.formName).toBe("Form IT-40PNR (Schedule A)");
    expect(ind.taxableIncomeCents).toBe(0);
    expect(ind.ostcEligibleTaxCents).toBe(0);
    expect(ind.localTaxCents).toBe(20_000);
    expect(ind.totalTaxCents).toBe(20_000);
    expect(smallNonWage.invariants).toEqual([]);
  });

  it("reports zero Indiana state and county tax when inNonresidentWorkCounty is omitted and retains county warning", () => {
    const noCounty = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "OH",
      w2s: [makeW2("w-in", "IN", 10_000_000, 300_000, 0)],
      partYearStates: [
        { state: "OH", residency: "full_year" },
        { state: "IN", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    });
    const ind = noCounty.stateReturns!.find((r) => r.code === "IN")!;
    expect(ind.taxableIncomeCents).toBe(0);
    expect(ind.localTaxCents).toBe(0);
    expect(ind.totalTaxCents).toBe(0);
    expect(ind.refundCents).toBe(300_000);
    expect(ind.warnings.some((w) => w.code === "IN_COUNTY_INCOME_TAX_NOT_INCLUDED")).toBe(true);
    expect(noCounty.invariants).toEqual([]);
  });

  it("does not dilute home-state OSTC for a co-occurring non-reciprocal state when IN Form IT-40RNR county tax applies", () => {
    const withIn = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "OH",
      inNonresidentWorkCounty: "Marion",
      w2s: [makeW2("w-in", "IN", 8_000_000, 0, 160_000), makeW2("w-ny", "NY", 4_000_000, 200_000, 0)],
      partYearStates: [
        { state: "OH", residency: "full_year" },
        { state: "IN", residency: "nonresident", stateSourceIncomeCents: 8_000_000 },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
      ],
    });
    const withoutIn = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "OH",
      w2s: [makeW2("w-oh", "OH", 8_000_000, 0, 0), makeW2("w-ny", "NY", 4_000_000, 200_000, 0)],
      partYearStates: [
        { state: "OH", residency: "full_year" },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
      ],
    });
    const ohWith = withIn.stateReturns!.find((r) => r.code === "OH")!;
    const indWith = withIn.stateReturns!.find((r) => r.code === "IN")!;
    const ohWithout = withoutIn.stateReturns!.find((r) => r.code === "OH")!;
    expect(indWith.formName).toBe("Form IT-40RNR");
    expect(indWith.localTaxCents).toBe(161_600);
    expect(ohWith.otherStateTaxCredits.map((c) => c.otherState)).toEqual(["NY"]);
    expect(ohWith.otherStateTaxCreditCents).toBe(ohWithout.otherStateTaxCreditCents);
    expect(withIn.invariants).toEqual([]);
  });

  it("keeps MD and other reciprocal work states fully exempt from both state and local nonresident taxes", () => {
    const mdRecip = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "VA",
      w2s: [makeW2("w-md", "MD", 10_000_000, 400_000, 200_000)],
      partYearStates: [
        { state: "VA", residency: "full_year" },
        { state: "MD", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    });
    const md = mdRecip.stateReturns!.find((r) => r.code === "MD")!;
    const va = mdRecip.stateReturns!.find((r) => r.code === "VA")!;
    expect(md.taxableIncomeCents).toBe(0);
    expect(md.localTaxCents).toBe(0);
    expect(md.totalTaxCents).toBe(0);
    expect(md.refundCents).toBe(400_000);
    expect(va.otherStateTaxCreditCents).toBe(0);
    expect(mdRecip.invariants).toEqual([]);
  });

  it("property: verifies Indiana county tax across KY, MI, OH, PA, WI for 2022-2026, all statuses, and both rounding modes", () => {
    runProperty({
      name: "IN state-only reciprocity county tax across KY/MI/OH/PA/WI",
      runs: 120,
      baseSeed: 0x2ec1_0009,
      generate: (rng) => ({
        resident: rng.pick(IN_RECIPROCAL_PARTNERS),
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES) as FilingStatus,
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        wagesCents: rng.cents(40_000, 150_000),
        otherCents: rng.bool() ? rng.cents(10_000, 50_000) : 0,
        stateWhCents: rng.cents(0, 4_000),
        localWhCents: rng.cents(0, 2_500),
        county: rng.bool() ? rng.pick(IN_COUNTY_ORACLE_MILLIONTHS) : undefined,
      }),
      check: (s) => {
        const res = calculateReturn({
          taxYear: s.taxYear,
          filingStatus: s.filingStatus,
          roundingMode: s.roundingMode,
          state: s.resident,
          ...(s.county ? { inNonresidentWorkCounty: s.county[0] } : {}),
          w2s: [makeW2("w", "IN", s.wagesCents, s.stateWhCents, s.localWhCents)],
          ...(s.otherCents > 0 ? { scheduleEOrdinaryIncomeCents: s.otherCents } : {}),
          partYearStates: [
            { state: s.resident, residency: "full_year" },
            { state: "IN", residency: "nonresident", stateSourceIncomeCents: s.wagesCents + s.otherCents },
          ],
        });
        const all = res.stateReturns!;
        const home = all.find((r) => r.code === s.resident)!;
        const ind = all.find((r) => r.code === "IN")!;
        const summary = summarizeMultiStateReturns(all);
        const lineWages = roundLineOracle(s.wagesCents, s.roundingMode);
        const lineOther = roundLineOracle(s.otherCents, s.roundingMode);
        const lineAgi = lineWages + lineOther;
        const lineSourced = roundLineOracle(s.wagesCents + s.otherCents, s.roundingMode);
        const lineNonRecipSource = Math.max(0, lineSourced - lineWages);
        const lineStateWh = roundLineOracle(s.stateWhCents, s.roundingMode);
        const lineLocalWh = roundLineOracle(s.localWhCents, s.roundingMode);
        const allowance = (s.filingStatus === "mfj" ? 2 : 1) * 100_000;
        const stateRatio = lineNonRecipSource > 0 ? roundRatioThousandthsOracle(lineNonRecipSource, lineAgi) : 0n;
        const proratedEx = lineNonRecipSource > 0 ? applyThousandthsOracle(allowance, stateRatio, s.roundingMode) : 0;
        const expectedStateTaxable = lineNonRecipSource > 0 ? Math.max(0, lineNonRecipSource - proratedEx) : 0;
        const expectedStateTax = applyRateOracle(expectedStateTaxable, IN_STATE_RATES_MILLIONTHS[s.taxYear], s.roundingMode);
        const expectedLocalTaxable = expectedStateTaxable + lineWages;
        const expectedLocalTax = s.county ? applyRateOracle(expectedLocalTaxable, s.county[1], s.roundingMode) : 0;
        expect(ind.taxableIncomeCents).toBe(expectedStateTaxable);
        expect(ind.localTaxCents).toBe(expectedLocalTax);
        expect(ind.totalTaxCents).toBe(expectedStateTax + expectedLocalTax);
        expect(ind.localWithholdingCents).toBe(s.county && lineLocalWh > 0 ? lineLocalWh : undefined);
        expect(ind.formName).toBe(s.otherCents === 0 && s.county ? "Form IT-40RNR" : "Form IT-40PNR (Schedule A)");
        expect(ind.ostcEligibleTaxCents).toBe(expectedStateTax);
        expect(home.otherStateTaxCreditCents).toBeLessThanOrEqual(expectedStateTax);
        expect(ind.warnings.some((w) => w.code === "IN_COUNTY_INCOME_TAX_NOT_INCLUDED")).toBe(!s.county);
        expect(ind.refundCents - ind.amountOwedCents).toBe(
          lineStateWh + (ind.localWithholdingCents ?? 0) + (ind.refundableCreditsCents ?? 0) - ind.totalTaxCents,
        );
        expect(summary.netBalanceCents).toBe(summary.totalRefundCents - summary.totalAmountOwedCents);
        expect(res.invariants).toEqual([]);
      },
    });
  });
});
