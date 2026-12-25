import { describe, expect, it } from "vitest";
import { FORM_8889_FIELDS, mapForm8889Fields } from "../../src/export/federal/f8889-fields.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { dedupeInfoReturnRecords } from "../../src/pipeline/dedupe-info-returns.js";
import { type Form1099Sa, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { type IngestBatch, mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

interface Scenario {
  dollars: number;
  medicalDollars: number;
  rolloverDollars: number;
}

function generate(rng: SeededRng): Scenario {
  return { dollars: rng.int(1, 5000), medicalDollars: rng.int(0, 5000), rolloverDollars: rng.int(0, 5000) };
}

function sa(overrides: Partial<Form1099Sa>): Form1099Sa {
  return {
    id: "sa-1",
    payerName: "HSA Bank",
    owner: "primary",
    box1GrossDistributionCents: 100_000,
    box2EarningsOnExcessCents: 0,
    qualifiedMedicalExpensesCents: 0,
    rolloverCents: 0,
    timelyExcessContributionWithdrawalCents: 0,
    additionalTaxException: false,
    distributionCode: "1",
    accountType: "hsa",
    ...overrides,
  };
}

function inputWith(forms: Form1099Sa[], filingStatus: "mfj" | "mfs" = "mfj") {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus,
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
    hsa: { coverage: "self", eligibleMonths: 12 },
    form1099SAs: forms,
  });
}

function fieldCents(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  return Math.round(Number(text.replace(/,/g, "")) * 100);
}

function warningCodes(result: ReturnType<typeof calculateReturn>): string[] {
  return result.warnings.map((warning) => warning.code);
}

describe("Form 8889 Form 1099-SA distribution codes", () => {
  it("excludes Code 6 death distributions after the year of death from tax and PDF export with an advisory warning", () => {
    runProperty({
      name: "Code 6 contributes zero Form 8889 income, tax, and PDF distribution lines",
      runs: 80,
      baseSeed: 0x1099_5a01,
      generate,
      check: (s) => {
        const form = sa({
          box1GrossDistributionCents: s.dollars * 100,
          distributionCode: "6",
          additionalTaxException: true,
          box4FmvOnDateOfDeathCents: s.dollars * 100,
        });
        const input = inputWith([form]);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.federal.hsa?.primary.grossDistributionCents ?? 0).toBe(0);
        expect(result.federal.hsa?.primary.taxableDistributionCents ?? 0).toBe(0);
        expect(result.federal.hsa?.primary.distributionAdditionalTaxCents ?? 0).toBe(0);
        expect(result.federal.hsa?.taxableIncomeCents ?? 0).toBe(0);
        expect(result.federal.hsa?.additionalTaxesCents ?? 0).toBe(0);
        expect(warningCodes(result)).toContain("FORM_1099SA_DEATH_DISTRIBUTION_REVIEW");
        const mapped = mapForm8889Fields(input, result);
        expect(mapped.text[FORM_8889_FIELDS.line14aDistributions]).toBeUndefined();
        expect(mapped.text[FORM_8889_FIELDS.line16TaxableDistributions]).toBeUndefined();
        expect(mapped.text[FORM_8889_FIELDS.line17bAdditionalTax]).toBeUndefined();
        expect(mapped.divergence).toBeUndefined();
      },
    });
  });

  it("taxes the Box 4 FMV for a Code 4 form with Box 1 of zero and no additional tax", () => {
    runProperty({
      name: "Code 4 with Box 1 = 0 taxes Box 4 FMV at zero additional tax",
      runs: 80,
      baseSeed: 0x1099_5a02,
      generate,
      check: (s) => {
        const fmvCents = s.dollars * 100;
        const form = sa({
          box1GrossDistributionCents: 0,
          distributionCode: "4",
          box4FmvOnDateOfDeathCents: fmvCents,
          additionalTaxException: true,
        });
        const input = inputWith([form]);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.federal.hsa?.primary.grossDistributionCents).toBe(fmvCents);
        expect(result.federal.hsa?.primary.taxableDistributionCents).toBe(fmvCents);
        expect(result.federal.hsa?.primary.distributionAdditionalTaxCents).toBe(0);
        expect(warningCodes(result)).toContain("FORM_1099SA_DEATH_DISTRIBUTION_REVIEW");
        const mapped = mapForm8889Fields(input, result);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line14aDistributions])).toBe(fmvCents);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line16TaxableDistributions])).toBe(fmvCents);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line17bAdditionalTax])).toBe(0);
        expect(mapped.divergence).toBeUndefined();
      },
    });
    const bothBoxAmounts = inputWith([
      sa({ box1GrossDistributionCents: 85_500, distributionCode: "4", box4FmvOnDateOfDeathCents: 85_500, additionalTaxException: true }),
    ]);
    const bothResult = calculateReturn(bothBoxAmounts);
    expect(bothResult.federal.hsa?.primary.taxableDistributionCents).toBe(85_500);
    expect(bothResult.federal.hsa?.primary.distributionAdditionalTaxCents).toBe(0);

    const fmvBelowGross = inputWith([
      sa({ box1GrossDistributionCents: 90_000, box4FmvOnDateOfDeathCents: 85_500, distributionCode: "4", additionalTaxException: false }),
    ]);
    const fmvResult = calculateReturn(fmvBelowGross);
    expect(fmvResult.federal.hsa?.primary.grossDistributionCents).toBe(90_000);
    expect(fmvResult.federal.hsa?.primary.taxableDistributionCents).toBe(90_000);
    expect(fmvResult.federal.hsa?.primary.distributionAdditionalTaxCents).toBe(0);
    expect(warningCodes(fmvResult)).toContain("FORM_1099SA_DEATH_DISTRIBUTION_REVIEW");
    const fmvMapped = mapForm8889Fields(fmvBelowGross, fmvResult);
    expect(fieldCents(fmvMapped.text[FORM_8889_FIELDS.line14aDistributions])).toBe(90_000);
    expect(fmvMapped.checkboxes[FORM_8889_FIELDS.line17aException]).toBe(true);
    expect(fmvMapped.divergence).toBeUndefined();

    const directCode3 = inputWith([sa({ box1GrossDistributionCents: 100_000, distributionCode: "3", additionalTaxException: false })]);
    const code3Result = calculateReturn(directCode3);
    expect(code3Result.federal.hsa?.primary.taxableDistributionCents).toBe(100_000);
    expect(code3Result.federal.hsa?.primary.distributionAdditionalTaxCents).toBe(0);
    const code3Mapped = mapForm8889Fields(directCode3, code3Result);
    expect(code3Mapped.checkboxes[FORM_8889_FIELDS.line17aException]).toBe(true);
    expect(fieldCents(code3Mapped.text[FORM_8889_FIELDS.line17bAdditionalTax])).toBe(0);
    expect(code3Mapped.divergence).toBeUndefined();
  });

  it("ignores entered medical expenses and rollovers for Code 5 prohibited transactions", () => {
    runProperty({
      name: "Code 5 taxes the full gross amount plus twenty percent in calculation and export",
      runs: 80,
      baseSeed: 0x1099_5a03,
      generate,
      check: (s) => {
        const grossCents = s.dollars * 100;
        const form = sa({
          box1GrossDistributionCents: grossCents,
          distributionCode: "5",
          qualifiedMedicalExpensesCents: s.medicalDollars * 100,
          rolloverCents: s.rolloverDollars * 100,
          timelyExcessContributionWithdrawalCents: grossCents,
          additionalTaxException: false,
        });
        const input = inputWith([form]);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.federal.hsa?.primary.grossDistributionCents).toBe(grossCents);
        expect(result.federal.hsa?.primary.taxableDistributionCents).toBe(grossCents);
        expect(result.federal.hsa?.primary.distributionAdditionalTaxCents).toBe(grossCents / 5);
        expect(warningCodes(result)).not.toContain("FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED");
        const mapped = mapForm8889Fields(input, result);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line14aDistributions])).toBe(grossCents);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line14bExcludedDistributions])).toBe(0);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line15QualifiedMedical])).toBe(0);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line16TaxableDistributions])).toBe(grossCents);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line17bAdditionalTax])).toBe(grossCents / 5);
        expect(mapped.divergence).toBeUndefined();
      },
    });
  });

  it("warns when an ordinary Code 1 distribution has no confirmed qualified expenses or rollover", () => {
    runProperty({
      name: "Code 1 with zero medical expenses and zero rollover warns in warnings only",
      runs: 80,
      baseSeed: 0x1099_5a04,
      generate,
      check: (s) => {
        const grossCents = s.dollars * 100;
        const unconfirmed = inputWith([sa({ box1GrossDistributionCents: grossCents, qualifiedMedicalExpensesCents: 0, rolloverCents: 0 })]);
        const unconfirmedResult = calculateReturn(unconfirmed);
        expect(unconfirmedResult.invariants).toEqual([]);
        expect(warningCodes(unconfirmedResult)).toContain("FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED");

        const confirmedMedical = inputWith([
          sa({ box1GrossDistributionCents: grossCents, qualifiedMedicalExpensesCents: 100, rolloverCents: 0 }),
        ]);
        expect(warningCodes(calculateReturn(confirmedMedical))).not.toContain("FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED");

        const confirmedRollover = inputWith([
          sa({ box1GrossDistributionCents: grossCents, qualifiedMedicalExpensesCents: 0, rolloverCents: 100 }),
        ]);
        expect(warningCodes(calculateReturn(confirmedRollover))).not.toContain("FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED");

        const spouseOnNonjoint = inputWith(
          [sa({ owner: "spouse", box1GrossDistributionCents: grossCents, qualifiedMedicalExpensesCents: 0, rolloverCents: 0 })],
          "mfs",
        );
        const spouseResult = calculateReturn(spouseOnNonjoint);
        expect(spouseResult.invariants).toEqual([]);
        expect(warningCodes(spouseResult)).not.toContain("FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED");
      },
    });
  });

  it("leaves the HSA deduction unchanged when a Code 2 timely withdrawal is within the annual limit", () => {
    runProperty({
      name: "Code 2 timely withdrawal within limit does not reduce deductible contributions",
      runs: 80,
      baseSeed: 0x1099_5a06,
      generate: (rng) => ({ directDollars: rng.int(300, 4_200), earningsDollars: rng.int(0, 200) }),
      check: (s) => {
        const directCents = s.directDollars * 100;
        const earningsCents = s.earningsDollars * 100;
        const withdrawnCents = Math.min(150_000, directCents);
        const withForm = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "mfj",
          roundingMode: "cents",
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
          hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: directCents },
          form1099SAs: [
            sa({
              distributionCode: "2",
              box1GrossDistributionCents: withdrawnCents + earningsCents,
              box2EarningsOnExcessCents: earningsCents,
              timelyExcessContributionWithdrawalCents: withdrawnCents,
            }),
          ],
        });
        const withoutForm = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "mfj",
          roundingMode: "cents",
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
          hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: directCents },
          form1099SAs: [],
        });
        const result = calculateReturn(withForm);
        expect(result.invariants).toEqual([]);
        expect(result.federal.hsa?.primary.deductionCents).toBe(calculateReturn(withoutForm).federal.hsa?.primary.deductionCents);
        expect(result.federal.hsa?.primary.deductionCents).toBe(directCents);
        expect(result.federal.hsa?.primary.taxableDistributionCents).toBe(0);
        expect(result.federal.hsa?.primary.earningsOnExcessCents).toBe(earningsCents);
        expect(result.federal.hsa?.primary.taxableIncomeCents).toBe(earningsCents);
      },
    });
    const withinLimit = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: 250_000 },
      form1099SAs: [
        sa({
          distributionCode: "2",
          box1GrossDistributionCents: 155_000,
          box2EarningsOnExcessCents: 5_000,
          timelyExcessContributionWithdrawalCents: 150_000,
        }),
      ],
    });
    const withinResult = calculateReturn(withinLimit);
    expect(withinResult.federal.hsa?.primary.deductionCents).toBe(250_000);
    expect(withinResult.federal.hsa?.primary.taxableDistributionCents).toBe(0);
    expect(withinResult.federal.hsa?.primary.earningsOnExcessCents).toBe(5_000);
  });

  it("reduces only the excess portion when a Code 2 timely withdrawal follows contributions above the annual limit", () => {
    runProperty({
      name: "Code 2 timely withdrawal above limit never cuts deductible contributions below the limit",
      runs: 80,
      baseSeed: 0x1099_5a07,
      generate: (rng) => ({ directDollars: rng.int(4_400, 9_000), withdrawnDollars: rng.int(100, 3_000) }),
      check: (s) => {
        const directCents = s.directDollars * 100;
        const withdrawnCents = s.withdrawnDollars * 100;
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
          hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: directCents },
          form1099SAs: [
            sa({
              distributionCode: "2",
              box1GrossDistributionCents: withdrawnCents,
              box2EarningsOnExcessCents: 0,
              timelyExcessContributionWithdrawalCents: withdrawnCents,
            }),
          ],
        });
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.federal.hsa?.primary.deductionCents).toBe(430_000);
        expect(result.federal.hsa?.primary.taxableDistributionCents).toBe(0);
        expect(result.federal.hsa?.primary.excessContributionCents).toBe(
          Math.max(0, directCents - Math.min(withdrawnCents, directCents - 430_000) - 430_000),
        );
      },
    });
  });

  it("deduplicates a re-imported 1099-SA by printed fields and preserves user-entered expenses", () => {
    runProperty({
      name: "Re-import after editing qualified expenses dedupes in pipeline and UI merge",
      runs: 80,
      baseSeed: 0x1099_5a05,
      generate,
      check: (s) => {
        const printed = {
          payerName: "HSA Bank",
          owner: "primary" as const,
          box1GrossDistributionCents: s.dollars * 100,
          box2EarningsOnExcessCents: 0,
          distributionCode: "1" as const,
          accountType: "hsa" as const,
        };
        const edited = sa({ ...printed, id: "sa-edited", qualifiedMedicalExpensesCents: 12_345, rolloverCents: 0 });
        const reimported = sa({
          ...printed,
          id: "sa-reimport",
          qualifiedMedicalExpensesCents: 0,
          rolloverCents: 9_876,
          timelyExcessContributionWithdrawalCents: 5_432,
          additionalTaxException: true,
        });

        const deduped = dedupeInfoReturnRecords({ form1099SAs: [edited, reimported] });
        expect(deduped.form1099SAs).toHaveLength(1);
        expect(deduped.form1099SAs[0]?.id).toBe("sa-edited");
        expect(deduped.form1099SAs[0]?.qualifiedMedicalExpensesCents).toBe(12_345);
        expect(deduped.duplicatesDropped).toBe(1);

        const batch: IngestBatch = { taxInput: { taxYear: 2025, form1099SAs: [reimported] } };
        const merged = mergeIngestBatch(
          { taxInput: { taxYear: 2025, form1099SAs: [edited] }, audit: [], importWarnings: [], totalCostUsd: 0 },
          batch,
        );
        expect(merged.stats.recordsAdded).toBe(0);
        expect(merged.stats.duplicatesSkipped).toBe(1);
        expect(merged.taxInput.form1099SAs).toHaveLength(1);
        expect(merged.taxInput.form1099SAs?.[0]?.id).toBe("sa-edited");
        expect(merged.taxInput.form1099SAs?.[0]?.qualifiedMedicalExpensesCents).toBe(12_345);
      },
    });
  });
});

const IRS_HSA_ANNUAL_LIMIT_DOLLARS: Record<TaxYear, { self: number; family: number }> = {
  2022: { self: 3_650, family: 7_300 },
  2023: { self: 3_850, family: 7_750 },
  2024: { self: 4_150, family: 8_300 },
  2025: { self: 4_300, family: 8_550 },
  2026: { self: 4_400, family: 8_750 },
};

const ALL_TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

function form8889Part7Oracle(year: TaxYear, coverage: "self" | "family" | undefined, months: number, codeWDollars: number) {
  const limitDollars = coverage ? Math.round((IRS_HSA_ANNUAL_LIMIT_DOLLARS[year][coverage] * months) / 12) : 0;
  const excessDollars = Math.max(0, codeWDollars - limitDollars);
  const exciseDollars = Math.round(excessDollars * 0.06);
  return {
    limitCents: limitDollars * 100,
    excessCents: excessDollars * 100,
    taxableIncomeCents: excessDollars * 100,
    exciseTaxCents: exciseDollars * 100,
  };
}

describe("Form 8889 W-2 Box 12 Code W and missing HSA coverage readiness", () => {
  it("computes Form 8889 excess income and 6% Form 5329 excise tax and blocks filing when primary Code W lacks input.hsa across 2022-2026", () => {
    runProperty({
      name: "primary W-2 Code W computes Form 8889 and blocks filing until input.hsa is supplied",
      runs: 100,
      baseSeed: 0x8889_c001,
      generate: (rng) => ({
        year: rng.pick(ALL_TAX_YEARS),
        coverage: rng.pick(["self", "family"] as const),
        months: rng.int(1, 12),
        codeWDollars: rng.int(500, 12_000),
      }),
      check: ({ year, coverage, months, codeWDollars }) => {
        const codeWCents = codeWDollars * 100;
        const base = {
          taxYear: year,
          filingStatus: "single" as const,
          roundingMode: "wholeDollar" as const,
          state: "none" as const,
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w-primary",
              owner: "primary" as const,
              employer: "Acme Corp",
              box1WagesCents: 10_000_000,
              box2FedWithheldCents: 3_000_000,
              box12: [{ code: "W", amountCents: codeWCents }],
            },
          ],
        };
        const missingHsaInput = TaxReturnInputSchema.parse(base);
        const missingResult = calculateReturn(missingHsaInput);
        const missingOracle = form8889Part7Oracle(year, undefined, 0, codeWDollars);
        expect(missingResult.invariants).toEqual([]);
        expect(missingResult.federal.hsa?.primary.employerBox12WCents).toBe(codeWCents);
        expect(missingResult.federal.hsa?.primary.annualLimitCents).toBe(0);
        expect(missingResult.federal.hsa?.primary.excessContributionCents).toBe(missingOracle.excessCents);
        expect(missingResult.federal.hsa?.primary.excessEmployerContributionCents).toBe(missingOracle.excessCents);
        expect(missingResult.federal.hsa?.taxableIncomeCents).toBe(missingOracle.taxableIncomeCents);
        expect(missingResult.federal.hsa?.primary.excessContributionExciseCents).toBe(missingOracle.exciseTaxCents);
        expect(missingResult.federal.hsa?.additionalTaxesCents).toBe(missingOracle.exciseTaxCents);
        const missingWarn = missingResult.warnings.find((w) => w.code === "W2_CODE_W_HSA_COVERAGE_MISSING");
        expect(missingWarn?.target).toEqual({ group: "w2s", index: 0 });
        const missingPlan = buildFilingPlan(missingHsaInput, missingResult);
        expect(missingPlan.readyToFile).toBe(false);
        expect(missingPlan.blockingReasons.map((r) => r.code)).toContain("W2_CODE_W_HSA_COVERAGE_MISSING");

        const withHsaInput = TaxReturnInputSchema.parse({ ...base, hsa: { coverage, eligibleMonths: months } });
        const withHsaResult = calculateReturn(withHsaInput);
        const withHsaOracle = form8889Part7Oracle(year, coverage, months, codeWDollars);
        expect(withHsaResult.invariants).toEqual([]);
        expect(withHsaResult.federal.hsa?.primary.annualLimitCents).toBe(withHsaOracle.limitCents);
        expect(withHsaResult.federal.hsa?.primary.excessContributionCents).toBe(withHsaOracle.excessCents);
        expect(withHsaResult.federal.hsa?.taxableIncomeCents).toBe(withHsaOracle.taxableIncomeCents);
        expect(withHsaResult.federal.hsa?.primary.excessContributionExciseCents).toBe(withHsaOracle.exciseTaxCents);
        expect(warningCodes(withHsaResult)).not.toContain("W2_CODE_W_HSA_COVERAGE_MISSING");
        const withHsaPlan = buildFilingPlan(withHsaInput, withHsaResult);
        expect(withHsaPlan.readyToFile).toBe(true);
      },
    });
  });

  it("computes spouse Form 8889 for MFJ spouse W-2 Code W and excludes spouse Code W on non-joint returns across 2022-2026", () => {
    runProperty({
      name: "MFJ spouse Code W computes spouse Form 8889 and blocks missing coverage; non-joint excludes spouse Code W",
      runs: 100,
      baseSeed: 0x8889_c002,
      generate: (rng) => ({
        year: rng.pick(ALL_TAX_YEARS),
        nonJointStatus: rng.pick(["single", "mfs", "hoh"] as const),
        spouseCodeWDollars: rng.int(500, 10_000),
      }),
      check: ({ year, nonJointStatus, spouseCodeWDollars }) => {
        const spouseCodeWCents = spouseCodeWDollars * 100;
        const w2s = [
          {
            id: "w-primary",
            owner: "primary" as const,
            employer: "Primary Co",
            box1WagesCents: 9_000_000,
            box2FedWithheldCents: 3_000_000,
          },
          {
            id: "w-spouse",
            owner: "spouse" as const,
            employer: "Spouse Co",
            box1WagesCents: 7_000_000,
            box2FedWithheldCents: 2_000_000,
            box12: [{ code: "W", amountCents: spouseCodeWCents }],
          },
        ];

        const mfjMissingInput = TaxReturnInputSchema.parse({
          taxYear: year,
          filingStatus: "mfj",
          roundingMode: "wholeDollar",
          state: "none",
          federalDependentCredits: { dependents: [] },
          w2s,
        });
        const mfjMissingResult = calculateReturn(mfjMissingInput);
        const missingOracle = form8889Part7Oracle(year, undefined, 0, spouseCodeWDollars);
        expect(mfjMissingResult.invariants).toEqual([]);
        expect(mfjMissingResult.federal.hsa?.spouse?.employerBox12WCents).toBe(spouseCodeWCents);
        expect(mfjMissingResult.federal.hsa?.spouse?.excessContributionCents).toBe(missingOracle.excessCents);
        expect(mfjMissingResult.federal.hsa?.spouse?.taxableIncomeCents).toBe(missingOracle.taxableIncomeCents);
        expect(mfjMissingResult.federal.hsa?.spouse?.excessContributionExciseCents).toBe(missingOracle.exciseTaxCents);
        expect(mfjMissingResult.federal.hsa?.taxableIncomeCents).toBe(missingOracle.taxableIncomeCents);
        expect(mfjMissingResult.federal.hsa?.additionalTaxesCents).toBe(missingOracle.exciseTaxCents);
        const spouseWarn = mfjMissingResult.warnings.find((w) => w.code === "W2_CODE_W_HSA_COVERAGE_MISSING");
        expect(spouseWarn?.target).toEqual({ group: "w2s", index: 1 });
        const mfjMissingPlan = buildFilingPlan(mfjMissingInput, mfjMissingResult);
        expect(mfjMissingPlan.readyToFile).toBe(false);
        expect(mfjMissingPlan.blockingReasons.map((r) => r.code)).toContain("W2_CODE_W_HSA_COVERAGE_MISSING");

        const mfjWithHsaInput = TaxReturnInputSchema.parse({
          taxYear: year,
          filingStatus: "mfj",
          roundingMode: "wholeDollar",
          state: "none",
          federalDependentCredits: { dependents: [] },
          w2s,
          hsa: { coverage: "self", eligibleMonths: 12, spouseCoverage: "self", spouseEligibleMonths: 12 },
        });
        const mfjWithHsaResult = calculateReturn(mfjWithHsaInput);
        const spouseOracle = form8889Part7Oracle(year, "self", 12, spouseCodeWDollars);
        expect(mfjWithHsaResult.invariants).toEqual([]);
        expect(mfjWithHsaResult.federal.hsa?.spouse?.annualLimitCents).toBe(spouseOracle.limitCents);
        expect(mfjWithHsaResult.federal.hsa?.spouse?.excessContributionCents).toBe(spouseOracle.excessCents);
        expect(mfjWithHsaResult.federal.hsa?.spouse?.excessContributionExciseCents).toBe(spouseOracle.exciseTaxCents);
        expect(warningCodes(mfjWithHsaResult)).not.toContain("W2_CODE_W_HSA_COVERAGE_MISSING");
        expect(buildFilingPlan(mfjWithHsaInput, mfjWithHsaResult).readyToFile).toBe(true);

        const nonJointInput = TaxReturnInputSchema.parse({
          taxYear: year,
          filingStatus: nonJointStatus,
          roundingMode: "wholeDollar",
          state: "none",
          w2s,
        });
        const nonJointResult = calculateReturn(nonJointInput);
        expect(nonJointResult.invariants).toEqual([]);
        expect(nonJointResult.federal.hsa).toBeUndefined();
        expect(warningCodes(nonJointResult)).not.toContain("W2_CODE_W_HSA_COVERAGE_MISSING");
      },
    });
  });
});

describe("Form 8889 age 65+ 20% additional tax exemption", () => {
  it("exempts age 65+ owners from the 20% Code 1 tax while enforcing age 64 and mixed-age MFJ isolation", () => {
    runProperty({
      name: "age 65+ waives 20% tax and checks Line 17a; age 64 pays 20%; mixed-age MFJ checks each owner independently",
      runs: 120,
      baseSeed: 0x8889_6501,
      generate: (rng) => {
        const pGross = rng.int(200, 5_000);
        const sGross = rng.int(200, 5_000);
        const p65 = rng.bool();
        const s65 = rng.bool();
        return {
          year: rng.pick(ALL_TAX_YEARS),
          pGross,
          pMed: rng.int(0, pGross - 100),
          sGross,
          sMed: rng.int(0, sGross - 100),
          p65,
          s65,
          pAge: p65 ? rng.int(65, 85) : 64,
          sAge: s65 ? rng.int(65, 85) : 64,
          flag: rng.bool(),
        };
      },
      check: (s) => {
        const pTax = (s.pGross - s.pMed) * 100;
        const sTax = (s.sGross - s.sMed) * 100;
        const pPen = s.p65 ? 0 : (s.pGross - s.pMed) * 20;
        const sPen = s.s65 ? 0 : (s.sGross - s.sMed) * 20;
        const ages = s.flag
          ? { obbbDeductions: { primaryAge65OrOlder: s.p65, spouseAge65OrOlder: s.s65 } }
          : { primaryAge: s.pAge, spouseAge: s.sAge };
        const input = TaxReturnInputSchema.parse({
          taxYear: s.year,
          filingStatus: "mfj",
          roundingMode: "cents",
          state: "none",
          ...ages,
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
          form1099SAs: [
            sa({ id: "sa-p", owner: "primary", box1GrossDistributionCents: s.pGross * 100, qualifiedMedicalExpensesCents: s.pMed * 100 }),
            sa({ id: "sa-s", owner: "spouse", box1GrossDistributionCents: s.sGross * 100, qualifiedMedicalExpensesCents: s.sMed * 100 }),
          ],
        });
        const result = calculateReturn(input);
        const hsa = result.federal.hsa;
        expect(result.invariants).toEqual([]);
        expect(hsa?.primary.taxableDistributionCents).toBe(pTax);
        expect(hsa?.primary.taxableIncomeCents).toBe(pTax);
        expect(hsa?.primary.distributionAdditionalTaxCents).toBe(pPen);
        expect(hsa?.spouse?.taxableDistributionCents).toBe(sTax);
        expect(hsa?.spouse?.taxableIncomeCents).toBe(sTax);
        expect(hsa?.spouse?.distributionAdditionalTaxCents).toBe(sPen);
        expect(hsa?.additionalTaxesCents).toBe(pPen + sPen);
        const mapped = mapForm8889Fields(input, result);
        expect(mapped.checkboxes[FORM_8889_FIELDS.line17aException]).toBe(s.p65);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line17bAdditionalTax])).toBe(pPen);
        expect(mapped.extraCopies?.[0]?.values.checkboxes[FORM_8889_FIELDS.line17aException]).toBe(s.s65);
        expect(fieldCents(mapped.extraCopies?.[0]?.values.text[FORM_8889_FIELDS.line17bAdditionalTax])).toBe(sPen);
        expect(mapped.divergence).toBeUndefined();
      },
    });
  });
});
