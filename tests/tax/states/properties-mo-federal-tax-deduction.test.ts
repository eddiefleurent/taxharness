import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapMoMo1040Fields, mo1040FieldsForYear } from "../../../src/export/states/mo-field-map.js";
import { d } from "../../../src/tax/core/index.js";
import { roundToWholeDollarsCents, sumSafeCents } from "../../../src/tax/core/money.js";
import type { FilingStatus, RoundingMode, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../../src/tax/engine.js";

const YEARS: readonly TaxYear[] = [2025, 2026];
const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

function roundHalfUpRate(amountCents: number, rateBps: bigint, mode: RoundingMode): number {
  const num = BigInt(amountCents) * rateBps;
  const den = 10_000n;
  if (mode === "cents") return Number((2n * num + den) / (2n * den));
  const scaled = den * 100n;
  return Number((2n * num + scaled) / (2n * scaled)) * 100;
}

function moTierRateBps(moAgiCents: number): bigint {
  if (moAgiCents <= d(25_000)) return 3_500n;
  if (moAgiCents <= d(50_000)) return 2_500n;
  if (moAgiCents <= d(100_000)) return 1_500n;
  if (moAgiCents <= d(125_000)) return 500n;
  return 0n;
}

function oracleLine22Cents(result: TaxCalculationResult): number {
  const f = result.federal;
  const form5329NonPart1 = f.form5329 ? sumSafeCents([f.form5329.totalAdditionalTaxCents, -f.form5329.totalPartOneTaxCents]) : 0;
  return Math.max(
    0,
    sumSafeCents([
      f.totalTaxCents,
      -f.seTaxCents,
      -f.niitCents,
      -f.additionalMedicareTaxCents,
      -f.earlyDistributionPenaltyCents,
      -form5329NonPart1,
      -(f.hsa?.additionalTaxesCents ?? 0),
      -f.otherTaxesCents,
    ]),
  );
}

function oracleSchedule2Line8Cents(result: TaxCalculationResult): number {
  const f = result.federal;
  return sumSafeCents([
    f.earlyDistributionPenaltyCents,
    f.form5329?.totalPartThreeTaxCents ?? 0,
    f.form5329?.totalPartFourTaxCents ?? 0,
    f.form5329?.totalPartNineTaxCents ?? 0,
    f.hsa?.primary.excessContributionExciseCents ?? 0,
    f.hsa?.spouse?.excessContributionExciseCents ?? 0,
    f.form1099Q?.totalAdditionalTaxCents ?? 0,
  ]);
}

function oracleMoFederalLines(result: TaxCalculationResult, filingStatus: FilingStatus, mode: RoundingMode) {
  const f = result.federal;
  const line9Cents = sumSafeCents([
    oracleLine22Cents(result),
    -f.earnedIncomeCreditCents,
    -f.educationRefundableCreditCents,
    -f.netPremiumTaxCreditCents,
  ]);
  const line10Cents = sumSafeCents([oracleSchedule2Line8Cents(result), f.foreignTaxCreditCents]);
  const line11Cents = Math.max(0, sumSafeCents([line9Cents, line10Cents]));
  const rateBps = moTierRateBps(f.agiCents);
  const capCents = filingStatus === "mfj" ? d(10_000) : d(5_000);
  const line13Cents = Math.min(capCents, roundHalfUpRate(line11Cents, rateBps, mode));
  return { line9Cents, line10Cents, line11Cents, line13Cents };
}

function moLine13Cents(result: TaxCalculationResult): number {
  return result.state.lines.find((row) => row.line === "13")?.amountCents ?? 0;
}

function whole(cents: number): string {
  return String(Math.round(roundToWholeDollarsCents(cents) / 100));
}

function baseDraft(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  roundingMode: RoundingMode = "cents",
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    roundingMode,
    state: "MO",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Missouri Employer",
        state: "MO",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 0,
      },
    ],
    ...extra,
  };
}

describe("Missouri MO-1040 Line 9 and Line 10 federal tax deduction adjustments", () => {
  it("subtracts EITC, refundable AOTC, and Net PTC on Line 9 and adds Form 5329 and Foreign Tax Credit on Line 10 across TY2025-2026", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...YEARS),
        fc.constantFrom(...MODES),
        fc.integer({ min: 24_000, max: 48_000 }),
        fc.integer({ min: 0, max: 300 }),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (taxYear, roundingMode, wageDollars, foreignTaxDollars, includeAotc, includePtc, include5329) => {
          const draft = baseDraft(taxYear, "single", d(wageDollars), roundingMode, {
            ...(foreignTaxDollars > 0
              ? {
                  form1099Divs: [
                    { id: "div-1", payer: "Intl Fund", box1aOrdinaryDividendsCents: d(500), box7ForeignTaxPaidCents: d(foreignTaxDollars) },
                  ],
                }
              : {}),
            ...(includeAotc ? { form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000) }] } } : {}),
            ...(includePtc
              ? { form8962: { familySize: 1, annual: { enrollmentPremiumsCents: d(4_000), slcspCents: d(4_000), aptcCents: 0 } } }
              : {}),
            ...(include5329 ? { form5329: { primaryRothIraExcess: { priorYearExcessCents: d(20_000) } } } : {}),
          });
          const result = calculateReturn(draft);
          expect(result.invariants).toEqual([]);
          const oracle = oracleMoFederalLines(result, "single", roundingMode);
          expect(moLine13Cents(result)).toBe(oracle.line13Cents);

          const F = mo1040FieldsForYear(taxYear);
          const mapped = mapMoMo1040Fields(draft, result.state, result);
          expect(mapped.text[F.fedTaxFromReturn]).toBe(whole(oracle.line9Cents));
          expect(mapped.text[F.fedOtherTax]).toBe(whole(oracle.line10Cents));
          expect(mapped.text[F.fedTotalTax]).toBe(whole(oracle.line11Cents));
          expect(mapped.text[F.fedTaxDeduction]).toBe(whole(oracle.line13Cents));
        },
      ),
      { numRuns: 40 },
    );
  });

  it("reduces MO federal tax deduction for EITC, refundable AOTC, and Net PTC and increases it for Form 5329 and Foreign Tax Credit in TY2025 and TY2026", () => {
    for (const taxYear of YEARS) {
      const eitcDraft = baseDraft(taxYear, "hoh", d(42_000), "cents", {
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: [
            {
              age: 8,
              tin: "work_ssn",
              meetsCitizenshipRequirement: true,
              qualifyingChildUnder17: true,
              eicDetails: { qualifyingForEic: true },
            },
          ],
        },
        earnedIncomeCredit: {
          qualifyingChildrenCount: 1,
          meetsAgeAndResidencyRules: true,
          allRequiredSsnsValidForEmployment: true,
          isQualifyingChildOfAnother: false,
        },
      });
      const eitcResult = calculateReturn(eitcDraft);
      expect(eitcResult.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
      expect(moLine13Cents(eitcResult)).toBe(oracleMoFederalLines(eitcResult, "hoh", "cents").line13Cents);

      const aotcDraft = baseDraft(taxYear, "single", d(45_000), "cents", {
        form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000) }] },
      });
      const aotcResult = calculateReturn(aotcDraft);
      expect(aotcResult.federal.educationRefundableCreditCents).toBeGreaterThan(0);
      expect(moLine13Cents(aotcResult)).toBe(oracleMoFederalLines(aotcResult, "single", "cents").line13Cents);

      const ptcDraft = baseDraft(taxYear, "single", d(35_000), "cents", {
        form8962: { familySize: 1, annual: { enrollmentPremiumsCents: d(4_800), slcspCents: d(4_800), aptcCents: 0 } },
      });
      const ptcResult = calculateReturn(ptcDraft);
      expect(ptcResult.federal.netPremiumTaxCreditCents).toBeGreaterThan(0);
      expect(moLine13Cents(ptcResult)).toBe(oracleMoFederalLines(ptcResult, "single", "cents").line13Cents);

      const penaltyDraft = baseDraft(taxYear, "single", d(35_000), "cents", {
        primaryAge: 40,
        form1099Rs: [
          {
            id: "r1",
            owner: "primary",
            payer: "Custodian",
            box1GrossDistributionCents: d(10_000),
            box2aTaxableAmountCents: d(10_000),
            box7DistributionCode: "1",
            iraSepSimple: true,
          },
        ],
      });
      const penaltyResult = calculateReturn(penaltyDraft);
      expect(penaltyResult.federal.earlyDistributionPenaltyCents).toBe(d(1_000));
      expect(moLine13Cents(penaltyResult)).toBe(oracleMoFederalLines(penaltyResult, "single", "cents").line13Cents);

      const ftcBase = calculateReturn(
        baseDraft(taxYear, "single", d(44_000), "cents", {
          form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: d(1_000), box7ForeignTaxPaidCents: 0 }],
        }),
      );
      const ftcWithCredit = calculateReturn(
        baseDraft(taxYear, "single", d(44_000), "cents", {
          form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: d(1_000), box7ForeignTaxPaidCents: d(300) }],
        }),
      );
      expect(ftcWithCredit.federal.foreignTaxCreditCents).toBe(d(300));
      expect(moLine13Cents(ftcWithCredit)).toBe(oracleMoFederalLines(ftcWithCredit, "single", "cents").line13Cents);
      expect(moLine13Cents(ftcWithCredit)).toBe(moLine13Cents(ftcBase));
    }
  });

  it("floors Line 11 at zero rather than Line 9 separately so Line 10 additions offset negative Line 9 balances", () => {
    for (const taxYear of YEARS) {
      const offsetDraft = baseDraft(taxYear, "single", d(25_000), "cents", {
        form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000) }] },
        form5329: { primaryRothIraExcess: { priorYearExcessCents: d(50_000) } },
      });
      const offsetResult = calculateReturn(offsetDraft);
      const offsetOracle = oracleMoFederalLines(offsetResult, "single", "cents");
      expect(offsetOracle.line9Cents).toBeLessThan(0);
      expect(offsetOracle.line10Cents).toBeGreaterThan(-offsetOracle.line9Cents);
      expect(offsetOracle.line11Cents).toBeGreaterThan(0);
      expect(offsetOracle.line11Cents).toBe(sumSafeCents([offsetOracle.line9Cents, offsetOracle.line10Cents]));
      expect(moLine13Cents(offsetResult)).toBe(offsetOracle.line13Cents);

      const flooredDraft = baseDraft(taxYear, "single", d(25_000), "cents", {
        form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000) }] },
        form5329: { primaryRothIraExcess: { priorYearExcessCents: d(5_000) } },
      });
      const flooredResult = calculateReturn(flooredDraft);
      const flooredOracle = oracleMoFederalLines(flooredResult, "single", "cents");
      expect(flooredOracle.line9Cents).toBeLessThan(0);
      expect(sumSafeCents([flooredOracle.line9Cents, flooredOracle.line10Cents])).toBeLessThan(0);
      expect(flooredOracle.line11Cents).toBe(0);
      expect(moLine13Cents(flooredResult)).toBe(0);

      const F = mo1040FieldsForYear(taxYear);
      const mapped = mapMoMo1040Fields(flooredDraft, flooredResult.state, flooredResult);
      expect(mapped.text[F.fedTaxFromReturn]).toBe(whole(flooredOracle.line9Cents));
      expect(mapped.text[F.fedOtherTax]).toBe(whole(flooredOracle.line10Cents));
      expect(mapped.text[F.fedTotalTax]).toBe("0");
      expect(mapped.text[F.fedTaxDeduction]).toBe("0");
    }
  });

  it("enforces $5,000 single cap, $10,000 MFJ cap, 0% tier above $125,000 AGI, and part-year apportionment", () => {
    for (const taxYear of YEARS) {
      const singleCapped = calculateReturn(
        baseDraft(taxYear, "single", d(95_000), "cents", { form5329: { primaryRothIraExcess: { priorYearExcessCents: d(400_000) } } }),
      );
      expect(moLine13Cents(singleCapped)).toBe(d(5_000));

      const mfjCapped = calculateReturn(
        baseDraft(taxYear, "mfj", d(95_000), "cents", { form5329: { primaryRothIraExcess: { priorYearExcessCents: d(1_100_000) } } }),
      );
      expect(moLine13Cents(mfjCapped)).toBe(d(10_000));

      const aboveTier = calculateReturn(
        baseDraft(taxYear, "single", d(130_000), "cents", { form5329: { primaryRothIraExcess: { priorYearExcessCents: d(100_000) } } }),
      );
      expect(moLine13Cents(aboveTier)).toBe(0);

      const fullYearWithPenalty = calculateReturn(
        baseDraft(taxYear, "single", d(40_000), "cents", { form5329: { primaryRothIraExcess: { priorYearExcessCents: d(50_000) } } }),
      );
      const partYearWithPenalty = calculateReturn(
        baseDraft(taxYear, "single", d(40_000), "cents", {
          form5329: { primaryRothIraExcess: { priorYearExcessCents: d(50_000) } },
          partYearStates: [{ state: "MO", residency: "part_year", apportionmentRatio: 0.5 }],
        }),
      );
      const pyRow = partYearWithPenalty.stateReturns?.find((entry) => entry.code === "MO");
      expect(pyRow?.totalTaxCents).toBe(Math.round(fullYearWithPenalty.state.totalTaxCents / 2));
    }
  });
});
