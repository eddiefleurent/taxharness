import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { d } from "../../src/tax/core/index.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { PROVISIONAL_2026_PARAMS, unconfirmedProvisionalParamsFor } from "../../src/tax/states/provisional-params.js";

const OR_2026_PROVISIONAL_CODES = [
  "OR_TAX_TABLES_2026_ESTIMATE",
  "OR_KIDS_CREDIT_2026_ESTIMATE",
  "OR_WFHDC_2026_ESTIMATE",
  "OR_MULTNOMAH_PFA_2026_RATE_REVIEW",
] as const;

const OR_2026_PUBLISHED_STANDARD_DEDUCTIONS = [
  { filingStatus: "single" as const, spouseItemizes: false, qualifyingSurvivingSpouse: false, expectedCents: d(2_910) },
  { filingStatus: "mfj" as const, spouseItemizes: false, qualifyingSurvivingSpouse: false, expectedCents: d(5_820) },
  { filingStatus: "hoh" as const, spouseItemizes: false, qualifyingSurvivingSpouse: false, expectedCents: d(4_685) },
  { filingStatus: "mfs" as const, spouseItemizes: false, qualifyingSurvivingSpouse: false, expectedCents: d(2_910) },
  { filingStatus: "mfs" as const, spouseItemizes: true, qualifyingSurvivingSpouse: false, expectedCents: 0 },
  { filingStatus: "mfj" as const, spouseItemizes: false, qualifyingSurvivingSpouse: true, expectedCents: d(5_820) },
] as const;

const OR_2026_PUBLISHED_TABLE_SPOTS = [
  { bandStartDollars: 0, columnS: 0, columnJ: 0 },
  { bandStartDollars: 25, columnS: 2, columnJ: 2 },
  { bandStartDollars: 75, columnS: 4, columnJ: 4 },
  { bandStartDollars: 4_500, columnS: 216, columnJ: 216 },
  { bandStartDollars: 4_600, columnS: 223, columnJ: 221 },
  { bandStartDollars: 9_100, columnS: 527, columnJ: 435 },
  { bandStartDollars: 11_400, columnS: 682, columnJ: 591 },
  { bandStartDollars: 19_525, columnS: 1_391, columnJ: 1_137 },
  { bandStartDollars: 22_800, columnS: 1_680, columnJ: 1_361 },
  { bandStartDollars: 49_900, columnS: 4_051, columnJ: 3_733 },
] as const;

const OR_2026_PUBLISHED_CHART_SPOTS = [
  { taxableDollars: 50_000, columnS: 4_056, columnJ: 3_737 },
  { taxableDollars: 76_800, columnS: 6_401, columnJ: 6_082 },
  { taxableDollars: 125_000, columnS: 10_618, columnJ: 10_300 },
  { taxableDollars: 250_000, columnS: 22_993, columnJ: 21_237 },
] as const;

const OR_2026_PUBLISHED_FED_SUB_TABLE_4 = [
  { filingStatus: "single" as const, agiDollars: 124_900, expectedCapCents: d(8_750) },
  { filingStatus: "single" as const, agiDollars: 125_000, expectedCapCents: d(7_000) },
  { filingStatus: "single" as const, agiDollars: 130_000, expectedCapCents: d(5_250) },
  { filingStatus: "single" as const, agiDollars: 135_000, expectedCapCents: d(3_500) },
  { filingStatus: "single" as const, agiDollars: 140_000, expectedCapCents: d(1_750) },
  { filingStatus: "single" as const, agiDollars: 145_000, expectedCapCents: 0 },
  { filingStatus: "mfs" as const, agiDollars: 124_900, expectedCapCents: d(4_375) },
  { filingStatus: "mfs" as const, agiDollars: 125_000, expectedCapCents: d(3_500) },
  { filingStatus: "mfs" as const, agiDollars: 130_000, expectedCapCents: d(2_625) },
  { filingStatus: "mfs" as const, agiDollars: 135_000, expectedCapCents: d(1_750) },
  { filingStatus: "mfs" as const, agiDollars: 140_000, expectedCapCents: d(875) },
  { filingStatus: "mfs" as const, agiDollars: 145_000, expectedCapCents: 0 },
  { filingStatus: "mfj" as const, agiDollars: 249_900, expectedCapCents: d(8_750) },
  { filingStatus: "mfj" as const, agiDollars: 250_000, expectedCapCents: d(7_000) },
  { filingStatus: "mfj" as const, agiDollars: 260_000, expectedCapCents: d(5_250) },
  { filingStatus: "mfj" as const, agiDollars: 270_000, expectedCapCents: d(3_500) },
  { filingStatus: "mfj" as const, agiDollars: 280_000, expectedCapCents: d(1_750) },
  { filingStatus: "mfj" as const, agiDollars: 290_000, expectedCapCents: 0 },
  { filingStatus: "hoh" as const, agiDollars: 249_900, expectedCapCents: d(8_750) },
  { filingStatus: "hoh" as const, agiDollars: 250_000, expectedCapCents: d(7_000) },
  { filingStatus: "hoh" as const, agiDollars: 290_000, expectedCapCents: 0 },
] as const;

const OR_2026_PUBLISHED_WFHDC_LIMITS = [
  { householdSize: 2, maxAgiDollars: 64_920, unitDollars: 2_164 },
  { householdSize: 3, maxAgiDollars: 81_960, unitDollars: 2_732 },
  { householdSize: 4, maxAgiDollars: 99_000, unitDollars: 3_300 },
  { householdSize: 5, maxAgiDollars: 116_040, unitDollars: 3_868 },
  { householdSize: 6, maxAgiDollars: 133_080, unitDollars: 4_436 },
  { householdSize: 7, maxAgiDollars: 150_120, unitDollars: 5_004 },
  { householdSize: 8, maxAgiDollars: 167_160, unitDollars: 5_572 },
] as const;

function lineAmount(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((entry) => entry.line === line)?.amountCents ?? 0;
}

function warningCodes(result: ReturnType<typeof calculateReturn>): string[] {
  return result.state.warnings.map((entry) => entry.code);
}

function orDraft(filingStatus: FilingStatus, wagesDollars: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2026,
    state: "OR",
    filingStatus,
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Cascadia Co",
        state: "OR",
        box1WagesCents: d(wagesDollars),
        box2FedWithheldCents: d(Math.ceil(wagesDollars * 0.25)),
        box16StateWagesCents: d(wagesDollars),
        box17StateWithheldCents: d(Math.ceil(wagesDollars * 0.08)),
      },
    ],
    earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false },
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    ...(filingStatus === "mfs" ? { spouseItemizes: false } : {}),
    ...extra,
  };
}

function wagesForTargetOrTaxableDollars(filingStatus: "single" | "mfj", targetTaxableDollars: number): TaxReturnInputDraft {
  const stdDollars = filingStatus === "mfj" ? 5_820 : 2_910;
  let guess = targetTaxableDollars + stdDollars;
  for (let step = 0; step < 6; step++) {
    const res = calculateReturn(orDraft(filingStatus, guess));
    const diff = targetTaxableDollars - Math.round(res.state.taxableIncomeCents / 100);
    if (diff === 0) break;
    guess += diff;
  }
  return orDraft(filingStatus, guess);
}

describe("2026 Oregon confirmed Form OR-40 and Publication OR-17 parameters", () => {
  it("marks all four Oregon 2026 entries confirmed with official .gov citations and leaves zero unconfirmed Oregon entries", () => {
    for (const code of OR_2026_PROVISIONAL_CODES) {
      const entry = PROVISIONAL_2026_PARAMS[code];
      expect(entry.status).toBe("confirmed");
      expect(entry.sourceCitation).toContain("https://");
      expect(entry.publicationTitle?.length ?? 0).toBeGreaterThan(10);
      expect(entry.verifiedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    expect(PROVISIONAL_2026_PARAMS.OR_TAX_TABLES_2026_ESTIMATE.sourceCitation).toContain(
      "https://www.oregon.gov/dor/forms/FormsPubs/form-or-40-inst_101-040-1_2026.pdf",
    );
    expect(PROVISIONAL_2026_PARAMS.OR_KIDS_CREDIT_2026_ESTIMATE.sourceCitation).toContain(
      "https://www.oregon.gov/dor/forms/FormsPubs/form-or-40-inst_101-040-1_2026.pdf",
    );
    expect(PROVISIONAL_2026_PARAMS.OR_WFHDC_2026_ESTIMATE.sourceCitation).toContain(
      "https://www.oregon.gov/dor/forms/FormsPubs/publication-or-17_101-431_2026.pdf",
    );
    expect(unconfirmedProvisionalParamsFor("OR", 2026)).toEqual([]);
  });

  it("matches official 2026 Form OR-40 Table 5 standard deductions and senior/blind additions for all filing statuses", () => {
    for (const spot of OR_2026_PUBLISHED_STANDARD_DEDUCTIONS) {
      const result = calculateReturn(
        orDraft(spot.filingStatus, 40_000, {
          spouseItemizes: spot.spouseItemizes,
          qualifyingSurvivingSpouse: spot.qualifyingSurvivingSpouse,
        }),
      );
      expect(lineAmount(result, "17"), `${spot.filingStatus}/${String(spot.spouseItemizes)}`).toBe(spot.expectedCents);
      expect(result.invariants).toEqual([]);
      for (const code of OR_2026_PROVISIONAL_CODES) expect(warningCodes(result)).not.toContain(code);
    }

    const singleSeniorBlind = calculateReturn(orDraft("single", 40_000, { primaryAge: 66, primaryBlind: true }));
    expect(lineAmount(singleSeniorBlind, "17")).toBe(d(2_910 + 1_200 + 1_200));

    const mfjOneSenior = calculateReturn(orDraft("mfj", 60_000, { primaryAge: 61, spouseAge: 67 }));
    expect(lineAmount(mfjOneSenior, "17")).toBe(d(5_820 + 1_000));
  });

  it("matches official 2026 Form OR-40 Tax Tables and Tax Rate Charts S and J including booklet examples", () => {
    for (const spot of OR_2026_PUBLISHED_TABLE_SPOTS) {
      const singleResult = calculateReturn(wagesForTargetOrTaxableDollars("single", spot.bandStartDollars));
      expect(singleResult.state.taxableIncomeCents).toBe(d(spot.bandStartDollars));
      expect(lineAmount(singleResult, "20"), `Table S $${spot.bandStartDollars}`).toBe(d(spot.columnS));

      const jointResult = calculateReturn(wagesForTargetOrTaxableDollars("mfj", spot.bandStartDollars));
      expect(jointResult.state.taxableIncomeCents).toBe(d(spot.bandStartDollars));
      expect(lineAmount(jointResult, "20"), `Table J $${spot.bandStartDollars}`).toBe(d(spot.columnJ));
    }

    for (const spot of OR_2026_PUBLISHED_CHART_SPOTS) {
      const singleResult = calculateReturn(wagesForTargetOrTaxableDollars("single", spot.taxableDollars));
      expect(singleResult.state.taxableIncomeCents).toBe(d(spot.taxableDollars));
      expect(lineAmount(singleResult, "20"), `Chart S $${spot.taxableDollars}`).toBe(d(spot.columnS));

      const jointResult = calculateReturn(wagesForTargetOrTaxableDollars("mfj", spot.taxableDollars));
      expect(jointResult.state.taxableIncomeCents).toBe(d(spot.taxableDollars));
      expect(lineAmount(jointResult, "20"), `Chart J $${spot.taxableDollars}`).toBe(d(spot.columnJ));
    }
  });

  it("matches official 2026 Form OR-40 Table 4 federal tax subtraction phaseout and $263 exemption credit limits", () => {
    for (const spot of OR_2026_PUBLISHED_FED_SUB_TABLE_4) {
      const result = calculateReturn(orDraft(spot.filingStatus, spot.agiDollars));
      expect(lineAmount(result, "10"), `${spot.filingStatus} $${spot.agiDollars}`).toBe(spot.expectedCapCents);
      expect(result.invariants).toEqual([]);
    }

    const singleAtLimit = calculateReturn(orDraft("single", 100_000));
    const singleOverLimit = calculateReturn(orDraft("single", 100_001));
    expect(lineAmount(singleAtLimit, "25")).toBe(d(263));
    expect(lineAmount(singleOverLimit, "25")).toBe(0);

    const mfjAtLimit = calculateReturn(orDraft("mfj", 200_000));
    const mfjOverLimit = calculateReturn(orDraft("mfj", 200_001));
    expect(lineAmount(mfjAtLimit, "25")).toBe(d(526));
    expect(lineAmount(mfjOverLimit, "25")).toBe(0);
  });

  it("matches official 2026 Form OR-40 Kids Credit, 14%/17% EITC, and Publication OR-17 Table 16 WFHDC limits", () => {
    const childUnder3 = { age: 2, qualifyingChildUnder17: true, tin: "work_ssn" as const, meetsCitizenshipRequirement: true };
    const childAge4 = { age: 4, qualifyingChildUnder17: true, tin: "work_ssn" as const, meetsCitizenshipRequirement: true };

    const kidsFull = calculateReturn(
      orDraft("hoh", 27_000, {
        earnedIncomeCredit: { qualifyingChildrenCount: 2, meetsAgeAndResidencyRules: true },
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [childUnder3, childAge4] },
      }),
    );
    expect(lineAmount(kidsFull, "35")).toBe(d(2_100));
    expect(lineAmount(kidsFull, "34")).toBe(d(Math.round((kidsFull.federal.earnedIncomeCreditCents * 17) / 10_000)));
    expect(warningCodes(kidsFull)).not.toContain("OR_KIDS_CREDIT_2026_ESTIMATE");

    const olderChildOnly = calculateReturn(
      orDraft("hoh", 27_000, {
        earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true },
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [childAge4] },
      }),
    );
    expect(lineAmount(olderChildOnly, "34")).toBe(d(Math.round((olderChildOnly.federal.earnedIncomeCreditCents * 14) / 10_000)));

    const kidsMidPhaseout = calculateReturn(
      orDraft("hoh", 30_000, {
        earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true },
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [childAge4] },
      }),
    );
    const orQualifyingIncome = kidsMidPhaseout.federal.agiCents - lineAmount(kidsMidPhaseout, "10");
    const reductionPct = Math.floor(((orQualifyingIncome - d(27_250)) * 100 + d(2_500)) / d(5_000));
    const expectedKidsCredit = d(1_050) - d(Math.round((1_050 * reductionPct) / 100));
    expect(lineAmount(kidsMidPhaseout, "35")).toBe(expectedKidsCredit);

    for (const row of OR_2026_PUBLISHED_WFHDC_LIMITS) {
      const dependents = Array.from({ length: row.householdSize - 1 }, (_, idx) => ({
        age: idx === 0 ? 2 : 7,
        qualifyingChildUnder17: true,
        tin: "work_ssn" as const,
        meetsCitizenshipRequirement: true,
      }));
      const atMax = calculateReturn(
        orDraft("hoh", row.maxAgiDollars, {
          earnedIncomeCredit: { qualifyingChildrenCount: Math.min(3, dependents.length), meetsAgeAndResidencyRules: false },
          federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents },
          dependentCareExpensesCents: d(6_000),
          dependentCareQualifyingPersons: dependents.length,
        }),
      );
      const overMax = calculateReturn(
        orDraft("hoh", row.maxAgiDollars + 1, {
          earnedIncomeCredit: { qualifyingChildrenCount: Math.min(3, dependents.length), meetsAgeAndResidencyRules: false },
          federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents },
          dependentCareExpensesCents: d(6_000),
          dependentCareQualifyingPersons: dependents.length,
        }),
      );
      expect(lineAmount(atMax, "36"), `WFHDC size=${row.householdSize} at $${row.maxAgiDollars}`).toBe(d(240));
      expect(lineAmount(overMax, "36"), `WFHDC size=${row.householdSize} over $${row.maxAgiDollars}`).toBe(0);
      expect(warningCodes(atMax)).not.toContain("OR_WFHDC_2026_ESTIMATE");
      expect(warningCodes(overMax)).not.toContain("OR_WFHDC_2026_ESTIMATE");
    }

    const rowJ2026 = calculateReturn(
      orDraft("single", 23_500, {
        earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: false },
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [childUnder3] },
        dependentCareExpensesCents: d(6_000),
        dependentCareQualifyingPersons: 1,
      }),
    );
    expect(lineAmount(rowJ2026, "36")).toBe(d(4_500));
  });

  it("Property: 2026 Oregon returns emit no cleared provisional warnings and pass filing readiness and export gate", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<FilingStatus>("single", "mfj", "hoh", "mfs"),
        fc.integer({ min: 15_000, max: 115_000 }),
        fc.boolean(),
        (filingStatus, wagesDollars, withYoungChild) => {
          const canClaimChild = (withYoungChild || filingStatus === "hoh") && filingStatus !== "mfs";
          const dependents = canClaimChild
            ? [{ age: 2, qualifyingChildUnder17: true, tin: "work_ssn" as const, meetsCitizenshipRequirement: true }]
            : [];
          const w2s =
            filingStatus === "mfj" && canClaimChild
              ? [
                  {
                    id: "w1",
                    owner: "primary" as const,
                    employer: "Cascadia Co",
                    state: "OR",
                    box1WagesCents: d(Math.floor(wagesDollars / 2)),
                    box2FedWithheldCents: d(Math.ceil(wagesDollars * 0.15)),
                    box16StateWagesCents: d(Math.floor(wagesDollars / 2)),
                    box17StateWithheldCents: d(Math.ceil(wagesDollars * 0.04)),
                  },
                  {
                    id: "w2",
                    owner: "spouse" as const,
                    employer: "Willamette Co",
                    state: "OR",
                    box1WagesCents: d(wagesDollars - Math.floor(wagesDollars / 2)),
                    box2FedWithheldCents: d(Math.ceil(wagesDollars * 0.15)),
                    box16StateWagesCents: d(wagesDollars - Math.floor(wagesDollars / 2)),
                    box17StateWithheldCents: d(Math.ceil(wagesDollars * 0.04)),
                  },
                ]
              : undefined;
          const draft = orDraft(filingStatus, wagesDollars, {
            ...(w2s ? { w2s } : {}),
            earnedIncomeCredit: { qualifyingChildrenCount: dependents.length, meetsAgeAndResidencyRules: false },
            federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents },
            ...(canClaimChild ? { dependentCareExpensesCents: d(4_000), dependentCareQualifyingPersons: 1 } : {}),
          });
          const result = calculateReturn(draft);
          expect(result.invariants).toEqual([]);
          const codes = warningCodes(result);
          for (const code of OR_2026_PROVISIONAL_CODES) {
            expect(codes).not.toContain(code);
          }
          expect(filingReadiness(draft, result).status).toBe("ready");
          expect(evaluateExportGate(draft, result).ok).toBe(true);
        },
      ),
      { numRuns: 40 },
    );
  });
});
