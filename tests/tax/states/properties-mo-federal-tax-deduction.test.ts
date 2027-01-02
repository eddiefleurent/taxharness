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

function oracleSchedule2Line5Cents2026(result: TaxCalculationResult): number {
  const f = result.federal;
  return sumSafeCents([f.earlyDistributionPenaltyCents, f.form1099Q?.totalAdditionalTaxCents ?? 0]);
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

function oracleMoFederalLines(result: TaxCalculationResult, taxYear: TaxYear, filingStatus: FilingStatus, mode: RoundingMode) {
  const f = result.federal;
  const adoptionRefundableCents = taxYear >= 2026 ? (f.individualBreaks?.adoptionCredit?.refundableCreditCents ?? 0) : 0;
  const rawLine9Cents = sumSafeCents([
    oracleLine22Cents(result),
    -f.earnedIncomeCreditCents,
    -f.educationRefundableCreditCents,
    -adoptionRefundableCents,
    -f.netPremiumTaxCreditCents,
  ]);
  const line9Cents = taxYear <= 2023 ? Math.max(0, rawLine9Cents) : rawLine9Cents;
  const retirementTaxCents = taxYear >= 2026 ? oracleSchedule2Line5Cents2026(result) : oracleSchedule2Line8Cents(result);
  const line10Cents = sumSafeCents([retirementTaxCents, f.foreignTaxCreditCents]);
  const line11Cents = Math.max(0, sumSafeCents([line9Cents, line10Cents]));
  const printedLine9Cents = roundToWholeDollarsCents(line9Cents);
  const printedLine10Cents = roundToWholeDollarsCents(line10Cents);
  const printedLine11Cents = Math.max(0, sumSafeCents([printedLine9Cents, printedLine10Cents]));
  const rateBps = moTierRateBps(f.agiCents);
  const capCents = filingStatus === "mfj" ? d(10_000) : d(5_000);
  const line13Cents = Math.min(capCents, roundHalfUpRate(line11Cents, rateBps, mode));
  return { line9Cents, line10Cents, line11Cents, printedLine9Cents, printedLine10Cents, printedLine11Cents, line13Cents };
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
  it("subtracts EITC, refundable AOTC, 2026 refundable adoption credit, and Net PTC on Line 9 and adds year-specific retirement tax and FTC on Line 10", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<TaxYear>(2022, 2023, 2024, 2025, 2026),
        fc.constantFrom(...MODES),
        fc.integer({ min: 24_000, max: 48_000 }),
        fc.integer({ min: 0, max: 300 }),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (taxYear, roundingMode, wageDollars, foreignTaxDollars, includeAotc, includePtc, include5329, includeAdoption) => {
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
            ...(includeAdoption && taxYear >= 2025
              ? { adoptionCredit: { children: [{ id: "c1", qualifiedExpensesCents: d(8_000) }] } }
              : {}),
          });
          const result = calculateReturn(draft);
          expect(result.invariants).toEqual([]);
          const oracle = oracleMoFederalLines(result, taxYear, "single", roundingMode);
          expect(moLine13Cents(result)).toBe(oracle.line13Cents);

          const F = mo1040FieldsForYear(taxYear);
          const mapped = mapMoMo1040Fields(draft, result.state, result);
          expect(mapped.text[F.fedTaxFromReturn]).toBe(whole(oracle.printedLine9Cents));
          expect(mapped.text[F.fedOtherTax]).toBe(whole(oracle.printedLine10Cents));
          expect(mapped.text[F.fedTotalTax]).toBe(whole(oracle.printedLine11Cents));
          expect(mapped.text[F.fedTaxDeduction]).toBe(whole(oracle.line13Cents));
          expect(Math.max(0, Number(mapped.text[F.fedTaxFromReturn]) + Number(mapped.text[F.fedOtherTax]))).toBe(
            Number(mapped.text[F.fedTotalTax]),
          );
        },
      ),
      { numRuns: 50 },
    );
  });

  it("reduces MO federal tax deduction for EITC, refundable AOTC, and Net PTC and increases it for early distributions and Foreign Tax Credit in TY2025 and TY2026", () => {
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
      expect(moLine13Cents(eitcResult)).toBe(oracleMoFederalLines(eitcResult, taxYear, "hoh", "cents").line13Cents);

      const aotcDraft = baseDraft(taxYear, "single", d(45_000), "cents", {
        form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000) }] },
      });
      const aotcResult = calculateReturn(aotcDraft);
      expect(aotcResult.federal.educationRefundableCreditCents).toBeGreaterThan(0);
      expect(moLine13Cents(aotcResult)).toBe(oracleMoFederalLines(aotcResult, taxYear, "single", "cents").line13Cents);

      const ptcDraft = baseDraft(taxYear, "single", d(35_000), "cents", {
        form8962: { familySize: 1, annual: { enrollmentPremiumsCents: d(4_800), slcspCents: d(4_800), aptcCents: 0 } },
      });
      const ptcResult = calculateReturn(ptcDraft);
      expect(ptcResult.federal.netPremiumTaxCreditCents).toBeGreaterThan(0);
      expect(moLine13Cents(ptcResult)).toBe(oracleMoFederalLines(ptcResult, taxYear, "single", "cents").line13Cents);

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
      expect(moLine13Cents(penaltyResult)).toBe(oracleMoFederalLines(penaltyResult, taxYear, "single", "cents").line13Cents);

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
      expect(moLine13Cents(ftcWithCredit)).toBe(oracleMoFederalLines(ftcWithCredit, taxYear, "single", "cents").line13Cents);
      expect(moLine13Cents(ftcWithCredit)).toBe(moLine13Cents(ftcBase));
    }
  });

  it("includes Roth IRA excess, HSA excess, and missed RMD taxes on MO Line 10 in TY2025 but excludes 2026 Schedule 2 Line 18 taxes", () => {
    for (const extra of [
      { form5329: { primaryRothIraExcess: { priorYearExcessCents: d(20_000) } } },
      {
        primaryAge: 75,
        form5329: {
          primaryRmd: {
            requiredMinimumDistributionCents: d(10_000),
            actualDistributionCents: d(4_000),
            timelyCorrectedWithinTwoYears: false,
            reasonableCauseWaiverCents: 0,
          },
        },
      },
      { hsa: { coverage: "self" as const, eligibleMonths: 0, priorYearExcessHsaCents: d(10_000), yearEndAccountValueCents: d(10_000) } },
    ] as const) {
      const ageExtra = "primaryAge" in extra ? { primaryAge: extra.primaryAge } : {};
      const base2025 = calculateReturn(baseDraft(2025, "single", d(40_000), "cents", ageExtra));
      const with2025 = calculateReturn(baseDraft(2025, "single", d(40_000), "cents", extra));
      expect(moLine13Cents(with2025)).toBeGreaterThan(moLine13Cents(base2025));
      expect(moLine13Cents(with2025)).toBe(oracleMoFederalLines(with2025, 2025, "single", "cents").line13Cents);
      expect(oracleMoFederalLines(with2025, 2025, "single", "cents").line10Cents).toBeGreaterThan(0);

      const base2026 = calculateReturn(baseDraft(2026, "single", d(40_000), "cents", ageExtra));
      const with2026 = calculateReturn(baseDraft(2026, "single", d(40_000), "cents", extra));
      expect(moLine13Cents(with2026)).toBe(moLine13Cents(base2026));
      expect(moLine13Cents(with2026)).toBe(oracleMoFederalLines(with2026, 2026, "single", "cents").line13Cents);

      const F2026 = mo1040FieldsForYear(2026);
      const mapped2026 = mapMoMo1040Fields(baseDraft(2026, "single", d(40_000), "cents", extra), with2026.state, with2026);
      expect(mapped2026.text[F2026.fedOtherTax]).toBe("0");
    }
  });

  it("subtracts 2026 refundable adoption credit (Form 1040 Line 30) on MO Line 9 while preserving TY2025 treatment", () => {
    const draft2026 = baseDraft(2026, "single", d(45_000), "cents", {
      adoptionCredit: { children: [{ id: "c1", qualifiedExpensesCents: d(2_000) }] },
    });
    const res2026 = calculateReturn(draft2026);
    const refAdopt2026 = res2026.federal.individualBreaks?.adoptionCredit?.refundableCreditCents ?? 0;
    expect(refAdopt2026).toBeGreaterThan(0);
    const oracle2026 = oracleMoFederalLines(res2026, 2026, "single", "cents");
    expect(moLine13Cents(res2026)).toBe(oracle2026.line13Cents);
    const F2026 = mo1040FieldsForYear(2026);
    const mapped2026 = mapMoMo1040Fields(draft2026, res2026.state, res2026);
    expect(mapped2026.text[F2026.fedTaxFromReturn]).toBe(whole(oracle2026.printedLine9Cents));

    const draft2025 = baseDraft(2025, "single", d(45_000), "cents", {
      adoptionCredit: { children: [{ id: "c1", qualifiedExpensesCents: d(2_000) }] },
    });
    const res2025 = calculateReturn(draft2025);
    const oracle2025 = oracleMoFederalLines(res2025, 2025, "single", "cents");
    expect(moLine13Cents(res2025)).toBe(oracle2025.line13Cents);
  });

  it("floors MO Line 9 at zero before adding Line 10 for TY2022-2023 while letting Line 10 offset negative Line 9 in TY2024-2026", () => {
    const earlyDist = {
      primaryAge: 40,
      form1099Rs: [
        {
          id: "r1",
          owner: "primary" as const,
          payer: "Custodian",
          box1GrossDistributionCents: d(5_000),
          box2aTaxableAmountCents: d(5_000),
          box7DistributionCode: "1",
          iraSepSimple: true,
        },
      ],
    };
    const eitc = {
      federalDependentCredits: {
        primaryTin: "work_ssn" as const,
        specialSituations: false,
        dependents: [
          {
            age: 8,
            tin: "work_ssn" as const,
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
    };
    for (const taxYear of [2022, 2023] as const) {
      const draft = baseDraft(taxYear, "hoh", d(20_000), "cents", { ...eitc, ...earlyDist });
      const result = calculateReturn(draft);
      expect(result.federal.earnedIncomeCreditCents).toBeGreaterThan(oracleLine22Cents(result));
      expect(result.federal.earlyDistributionPenaltyCents).toBe(d(500));
      const oracle = oracleMoFederalLines(result, taxYear, "hoh", "cents");
      expect(oracle.line9Cents).toBe(0);
      expect(oracle.line11Cents).toBe(d(500));
      expect(moLine13Cents(result)).toBe(oracle.line13Cents);
      expect(moLine13Cents(result)).toBeGreaterThan(0);

      const F = mo1040FieldsForYear(taxYear);
      const mapped = mapMoMo1040Fields(draft, result.state, result);
      expect(mapped.text[F.fedTaxFromReturn]).toBe("0");
      expect(mapped.text[F.fedOtherTax]).toBe("500");
      expect(mapped.text[F.fedTotalTax]).toBe("500");
    }

    for (const taxYear of [2024, 2025, 2026] as const) {
      const offsetDraft = baseDraft(taxYear, "single", d(20_000), "cents", {
        primaryAge: 40,
        form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000) }] },
        form1099Rs: [
          {
            id: "r1",
            owner: "primary",
            payer: "Custodian",
            box1GrossDistributionCents: d(15_000),
            box2aTaxableAmountCents: d(15_000),
            box7DistributionCode: "1",
            iraSepSimple: true,
          },
        ],
      });
      const offsetResult = calculateReturn(offsetDraft);
      const offsetOracle = oracleMoFederalLines(offsetResult, taxYear, "single", "cents");
      expect(offsetOracle.line9Cents).toBeLessThan(0);
      expect(offsetOracle.line10Cents).toBeGreaterThan(-offsetOracle.line9Cents);
      expect(offsetOracle.line11Cents).toBe(sumSafeCents([offsetOracle.line9Cents, offsetOracle.line10Cents]));
      expect(moLine13Cents(offsetResult)).toBe(offsetOracle.line13Cents);

      const flooredDraft = baseDraft(taxYear, "single", d(18_000), "cents", {
        primaryAge: 40,
        form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000) }] },
        form1099Rs: [
          {
            id: "r1",
            owner: "primary",
            payer: "Custodian",
            box1GrossDistributionCents: d(2_000),
            box2aTaxableAmountCents: d(2_000),
            box7DistributionCode: "1",
            iraSepSimple: true,
          },
        ],
      });
      const flooredResult = calculateReturn(flooredDraft);
      const flooredOracle = oracleMoFederalLines(flooredResult, taxYear, "single", "cents");
      expect(flooredOracle.line9Cents).toBeLessThan(0);
      expect(sumSafeCents([flooredOracle.line9Cents, flooredOracle.line10Cents])).toBeLessThan(0);
      expect(flooredOracle.line11Cents).toBe(0);
      expect(moLine13Cents(flooredResult)).toBe(0);

      const F = mo1040FieldsForYear(taxYear);
      const mapped = mapMoMo1040Fields(flooredDraft, flooredResult.state, flooredResult);
      expect(mapped.text[F.fedTaxFromReturn]).toBe(whole(flooredOracle.printedLine9Cents));
      expect(mapped.text[F.fedOtherTax]).toBe(whole(flooredOracle.printedLine10Cents));
      expect(mapped.text[F.fedTotalTax]).toBe("0");
      expect(mapped.text[F.fedTaxDeduction]).toBe("0");
    }
  });

  it("reconciles printed MO-1040 Lines 9 and 10 to Line 11 in cents mode when both lines round half-up", () => {
    for (const taxYear of YEARS) {
      const draft = baseDraft(taxYear, "single", d(44_000), "cents", {
        form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: d(1_000), box7ForeignTaxPaidCents: 10_050 }],
      });
      const result = calculateReturn(draft);
      expect(result.federal.foreignTaxCreditCents).toBe(10_050);
      const F = mo1040FieldsForYear(taxYear);
      const mapped = mapMoMo1040Fields(draft, result.state, result);
      const line9 = Number(mapped.text[F.fedTaxFromReturn]);
      const line10 = Number(mapped.text[F.fedOtherTax]);
      const line11 = Number(mapped.text[F.fedTotalTax]);
      expect(line9 + line10).toBe(line11);
    }
  });

  it("enforces $5,000 single cap, $10,000 MFJ cap, 0% tier above $125,000 AGI, and part-year apportionment", () => {
    for (const taxYear of YEARS) {
      const singleCapped = calculateReturn(baseDraft(taxYear, "single", d(95_000), "cents", { isoBargainElementCents: d(200_000) }));
      expect(moLine13Cents(singleCapped)).toBe(d(5_000));

      const mfjCapped = calculateReturn(baseDraft(taxYear, "mfj", d(95_000), "cents", { isoBargainElementCents: d(400_000) }));
      expect(moLine13Cents(mfjCapped)).toBe(d(10_000));

      const aboveTier = calculateReturn(
        baseDraft(taxYear, "single", d(130_000), "cents", {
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
        }),
      );
      expect(moLine13Cents(aboveTier)).toBe(0);

      const fullYearWithPenalty = calculateReturn(
        baseDraft(taxYear, "single", d(40_000), "cents", {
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
        }),
      );
      const partYearWithPenalty = calculateReturn(
        baseDraft(taxYear, "single", d(40_000), "cents", {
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
          partYearStates: [{ state: "MO", residency: "part_year", apportionmentRatio: 0.5 }],
        }),
      );
      const pyRow = partYearWithPenalty.stateReturns?.find((entry) => entry.code === "MO");
      expect(pyRow?.totalTaxCents).toBe(Math.round(fullYearWithPenalty.state.totalTaxCents / 2));
    }
  });
});
