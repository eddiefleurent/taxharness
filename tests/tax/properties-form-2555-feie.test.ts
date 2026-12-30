import { describe, expect, it } from "vitest";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapScheduleCFields } from "../../src/export/federal/f1040sc-fields.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const EXCLUSION_LIMIT_DOLLARS = { 2022: 112_000, 2023: 120_000, 2024: 126_500, 2025: 130_000, 2026: 132_900 } as const;
type Year = keyof typeof EXCLUSION_LIMIT_DOLLARS;
const YEARS: readonly Year[] = [2022, 2023, 2024, 2025, 2026];
const SINGLE_2025_EDGES_DOLLARS = [11_925, 48_475, 103_350, 197_300, 250_525, 626_350];
const SINGLE_2025_RATES = [10n, 12n, 22n, 24n, 32n, 35n, 37n];
const STANDARD_DEDUCTION_SINGLE_2025_CENTS = 1_575_000;

const halfUp = (num: bigint, den: bigint) => Number((2n * num + den) / (2n * den));
const daysIn = (year: Year) => (year === 2024 ? 366 : 365);
const limitCents = (year: Year, days: number) => halfUp(BigInt(EXCLUSION_LIMIT_DOLLARS[year] * 100 * days), BigInt(daysIn(year)));
const shareCents = (year: Year, pct: number, days: number) =>
  halfUp(BigInt(EXCLUSION_LIMIT_DOLLARS[year] * pct * days), BigInt(daysIn(year)));

function singleTax2025(taxableCents: number): number {
  let num = 0n;
  let lower = 0;
  for (const [i, rate] of SINGLE_2025_RATES.entries()) {
    const upper = (SINGLE_2025_EDGES_DOLLARS[i] ?? Number.MAX_SAFE_INTEGER / 100) * 100;
    const slice = Math.max(0, Math.min(taxableCents, upper) - lower);
    num += BigInt(slice) * rate;
    lower = upper;
  }
  return halfUp(num, 100n);
}

function wageReturn(year: Year, wagesCents: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: year,
    filingStatus: "single",
    roundingMode: "cents",
    w2s: [{ id: "w", employer: "E", owner: "primary", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ...extra,
  };
}

describe("Form 2555 foreign earned income and housing exclusions", () => {
  it("excludes wages up to the prorated limit plus employer-paid housing above the 16% base, capped at 30%", () => {
    runProperty({
      name: "Form 2555 employee exclusion",
      runs: 60,
      baseSeed: 0x2555,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        days: rng.pick([1, 120, 330, 365, rng.int(1, 365)]),
        wages: rng.int(1_000, 260_000) * 100,
        housing: rng.int(0, 60_000) * 100,
      }),
      check: ({ year, days, wages, housing }) => {
        const result = calculateReturn(
          wageReturn(year, wages, {
            foreignEarnedIncome: [
              {
                qualifyingTest: "bona_fide_residence",
                qualifyingDays: days,
                foreignEarnedWagesCents: wages,
                housingExpensesCents: housing,
              },
            ],
          }),
        );
        const effectiveDays = Math.min(days, daysIn(year));
        const housingAmount = Math.max(0, Math.min(housing, shareCents(year, 30, effectiveDays)) - shareCents(year, 16, effectiveDays));
        const housingExclusion = Math.min(housingAmount, wages);
        const exclusion = Math.min(limitCents(year, effectiveDays), wages - housingExclusion);
        expect(result.federal.agiCents).toBe(wages - exclusion - housingExclusion);
        expect(result.federal.form2555?.foreignEarnedIncomeExclusionCents).toBe(exclusion);
        expect(result.federal.form2555?.housingExclusionCents).toBe(housingExclusion);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("taxes the remaining income at the rates that would apply without the exclusion", () => {
    runProperty({
      name: "Form 2555 tax worksheet stacking",
      runs: 40,
      baseSeed: 0x2556,
      generate: (rng) => ({ foreign: rng.int(10_000, 300_000) * 100, domestic: rng.int(0, 120_000) * 100 }),
      check: ({ foreign, domestic }) => {
        const result = calculateReturn({
          ...wageReturn(2025, foreign + domestic),
          foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: foreign }],
        });
        const excluded = Math.min(13_000_000, foreign);
        const taxable = Math.max(0, foreign + domestic - excluded - STANDARD_DEDUCTION_SINGLE_2025_CENTS);
        const expected = taxable > 0 ? Math.max(0, singleTax2025(taxable + excluded) - singleTax2025(excluded)) : 0;
        expect(result.federal.taxableIncomeCents).toBe(taxable);
        expect(result.federal.incomeTaxCents).toBe(expected);
        expect(result.federal.incomeTaxCents).toBeGreaterThanOrEqual(taxable > 0 ? singleTax2025(taxable) : 0);
      },
    });
  });

  it("excludes nothing when the physical presence test falls short of 330 full days", () => {
    for (const fullDays of [329, 330]) {
      const result = calculateReturn(
        wageReturn(2025, 9_000_000, {
          foreignEarnedIncome: [
            {
              qualifyingTest: "physical_presence",
              qualifyingDays: 300,
              physicalPresenceFullDays: fullDays,
              foreignEarnedWagesCents: 9_000_000,
            },
          ],
        }),
      );
      const excluded = fullDays >= 330 ? Math.min(9_000_000, limitCents(2025, 300)) : 0;
      expect(result.federal.agiCents).toBe(9_000_000 - excluded);
      expect(result.warnings.some((w) => w.code === "FORM_2555_TEST_NOT_MET")).toBe(fullDays < 330);
    }
  });

  it("deducts self-employed housing up to the income left after exclusions and carries the rest one year", () => {
    runProperty({
      name: "Form 2555 housing deduction",
      runs: 40,
      baseSeed: 0x2557,
      generate: (rng) => ({ se: rng.int(5_000, 200_000) * 100, housing: rng.int(20_000, 60_000) * 100, prior: rng.int(0, 20_000) * 100 }),
      check: ({ se, housing, prior }) => {
        const result = calculateReturn({
          taxYear: 2026,
          filingStatus: "single",
          roundingMode: "cents",
          scheduleCNetProfitCents: se,
          foreignEarnedIncome: [
            {
              qualifyingTest: "bona_fide_residence",
              qualifyingDays: 365,
              foreignSelfEmploymentIncomeCents: se,
              housingExpensesCents: housing,
              priorHousingDeductionCarryforwardCents: prior,
            },
          ],
        });
        const housingAmount = Math.max(0, Math.min(housing, shareCents(2026, 30, 365)) - shareCents(2026, 16, 365));
        const exclusion = Math.min(limitCents(2026, 365), se);
        const room = se - exclusion;
        const current = Math.min(housingAmount, room);
        const carryIn = Math.min(prior, room - current);
        const f = result.federal.form2555;
        expect(f?.housingExclusionCents).toBe(0);
        expect(f?.housingDeductionCents).toBe(current + carryIn);
        expect(f?.housingDeductionCarryforwardOutCents).toBe(housingAmount - current);
        expect(result.warnings.some((w) => w.code === "FORM_2555_HOUSING_DEDUCTION_CARRYFORWARD")).toBe(housingAmount > current);
      },
    });
  });

  it("gives each spouse a separate limit on a joint return and ignores the spouse when filing separately", () => {
    const people = [
      {
        owner: "primary" as const,
        qualifyingTest: "bona_fide_residence" as const,
        qualifyingDays: 365,
        foreignEarnedWagesCents: 15_000_000,
      },
      { owner: "spouse" as const, qualifyingTest: "bona_fide_residence" as const, qualifyingDays: 365, foreignEarnedWagesCents: 9_000_000 },
    ];
    const w2s = [
      { id: "a", employer: "E", owner: "primary" as const, box1WagesCents: 15_000_000, box2FedWithheldCents: 0 },
      { id: "b", employer: "F", owner: "spouse" as const, box1WagesCents: 9_000_000, box2FedWithheldCents: 0 },
    ];
    const joint = calculateReturn({ taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", w2s, foreignEarnedIncome: people });
    expect(joint.federal.form2555?.foreignEarnedIncomeExclusionCents).toBe(13_000_000 + 9_000_000);
    expect(joint.federal.agiCents).toBe(2_000_000);
    const separate = calculateReturn({ taxYear: 2025, filingStatus: "mfs", roundingMode: "cents", w2s, foreignEarnedIncome: people });
    expect(separate.federal.form2555?.foreignEarnedIncomeExclusionCents).toBe(13_000_000);
  });

  it("removes foreign tax on excluded income from the general basket and blocks the earned income credit", () => {
    const result = calculateReturn(
      wageReturn(2025, 16_000_000, {
        foreignGeneralIncomeCents: 16_000_000,
        foreignGeneralTaxPaidCents: 4_000_000,
        earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
        foreignEarnedIncome: [
          {
            qualifyingTest: "bona_fide_residence",
            qualifyingDays: 365,
            foreignEarnedWagesCents: 16_000_000,
            foreignTaxOnEarnedIncomeCents: 4_000_000,
          },
        ],
      }),
    );
    const disallowed = halfUp(4_000_000n * 13_000_000n, 16_000_000n);
    expect(result.federal.form1116General?.foreignTaxPaidCents).toBe(4_000_000 - disallowed);
    expect(result.federal.form1116General?.foreignPassiveIncomeCents).toBe(3_000_000);
    expect(result.federal.earnedIncomeCreditCents).toBe(0);
    expect(result.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(["FORM_2555_FOREIGN_TAX_SCALED_DOWN", "EIC_FORM_2555"]));
  });

  it("prints the exclusion on Schedule 1 line 8d and the housing deduction on line 24j so Part II still adds up", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", employer: "E", owner: "primary", box1WagesCents: 4_000_000, box2FedWithheldCents: 0 }],
      scheduleCNetProfitCents: 15_000_000,
      foreignEarnedIncome: [
        {
          qualifyingTest: "bona_fide_residence",
          qualifyingDays: 365,
          foreignEarnedWagesCents: 1_000_000,
          foreignSelfEmploymentIncomeCents: 15_000_000,
          housingExpensesCents: 5_000_000,
        },
      ],
    });
    const result = calculateReturn(input);
    const f = result.federal.form2555;
    const schedule1 = mapSchedule1Fields(input, result);
    const dollars = (cents: number) => (cents / 100).toLocaleString("en-US");
    expect(f?.housingDeductionCents).toBeGreaterThan(0);
    expect(schedule1.text[SCHEDULE_1_FIELDS.line8dForeignEarnedIncomeExclusion]).toContain(dollars(f?.netExclusionCents ?? 0));
    expect(schedule1.text[SCHEDULE_1_FIELDS.line24jForeignHousingDeduction]).toContain(dollars(f?.housingDeductionCents ?? 0));
    expect(schedule1.manualSteps.map((step) => step.code)).not.toContain("FORM_2555_REQUIRED");
    const issues: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f1040s1: schedule1, f1040sc: [mapScheduleCFields(input, result)] }, issues);
    expect(JSON.stringify(issues)).toBe("[]");
  });

  it("prorates housing exclusion by employer-provided income and keeps non-elected employer housing out of Line 50", () => {
    const roundForMode = (num: bigint, den: bigint, mode: RoundingMode): number =>
      mode === "wholeDollar" ? Number(((num + 50n * den) / (100n * den)) * 100n) : halfUp(num, den);
    const roundLine = (cents: number, mode: RoundingMode): number => roundForMode(BigInt(cents), 1n, mode);

    runProperty({
      name: "Form 2555 mixed-income proportional housing exclusion and Part IX deduction",
      runs: 100,
      baseSeed: 0x2558,
      generate: (rng) => {
        const scenario = rng.pick(["mixed", "mixed", "mixed", "housingOverFei", "pureWages", "pureSe", "zeroFei", "zeroDays"] as const);
        const year = rng.pick(YEARS);
        const mode = rng.pick(ROUNDING_MODES);
        const days = scenario === "zeroDays" ? 0 : rng.pick([1, 180, 330, 365, daysIn(year), rng.int(1, daysIn(year))]);
        const wages =
          scenario === "pureSe" || scenario === "zeroFei"
            ? 0
            : scenario === "housingOverFei"
              ? rng.cents(500, 5_000)
              : rng.cents(1_000, 180_000);
        const se =
          scenario === "pureWages" || scenario === "zeroFei"
            ? 0
            : scenario === "housingOverFei"
              ? rng.cents(500, 5_000)
              : rng.cents(1_000, 220_000);
        const housing = scenario === "housingOverFei" ? rng.cents(30_000, 50_000) : rng.cents(0, 60_000);
        const prior = rng.bool(0.5) ? rng.cents(0, 15_000) : 0;
        const foreignTax = rng.bool(0.7) ? rng.cents(0, 50_000) : 0;
        const interest = rng.cents(0, 120_000);
        const electHousingExclusion = rng.bool(0.65);
        return { year, mode, days, wages, se, housing, prior, foreignTax, interest, electHousingExclusion };
      },
      check: ({ year, mode, days, wages, se, housing, prior, foreignTax, interest, electHousingExclusion }) => {
        const result = calculateReturn({
          taxYear: year,
          filingStatus: "single",
          roundingMode: mode,
          w2s: wages > 0 ? [{ id: "w", employer: "E", owner: "primary", box1WagesCents: wages, box2FedWithheldCents: 0 }] : [],
          scheduleCNetProfitCents: se,
          form1099Ints: interest > 0 ? [{ id: "i", payer: "Bank", box1InterestCents: interest }] : [],
          foreignGeneralIncomeCents: wages + se,
          foreignGeneralTaxPaidCents: foreignTax,
          foreignEarnedIncome: [
            {
              qualifyingTest: "bona_fide_residence",
              qualifyingDays: days,
              foreignEarnedWagesCents: wages,
              foreignSelfEmploymentIncomeCents: se,
              housingExpensesCents: housing,
              priorHousingDeductionCarryforwardCents: prior,
              foreignTaxOnEarnedIncomeCents: foreignTax,
              electHousingExclusion,
            },
          ],
        });

        const totalYearDays = daysIn(year);
        const effectiveDays = Math.min(days, totalYearDays);
        const employerProvided = roundLine(wages, mode);
        const selfEmployment = roundLine(se, mode);
        const totalFei = employerProvided + selfEmployment;
        const housingLimit = roundForMode(BigInt(EXCLUSION_LIMIT_DOLLARS[year] * 30 * effectiveDays), BigInt(totalYearDays), mode);
        const housingBase = roundForMode(BigInt(EXCLUSION_LIMIT_DOLLARS[year] * 16 * effectiveDays), BigInt(totalYearDays), mode);
        const line33HousingAmount = Math.max(0, Math.min(roundLine(housing, mode), housingLimit) - housingBase);
        const line35Prorated =
          totalFei > 0 ? roundForMode(BigInt(line33HousingAmount) * BigInt(employerProvided), BigInt(totalFei), mode) : 0;
        const line36EmployerShare = Math.min(employerProvided, line35Prorated);
        const line36Exclusion = electHousingExclusion ? line36EmployerShare : 0;
        const line37Limit = roundForMode(BigInt(EXCLUSION_LIMIT_DOLLARS[year] * 100 * effectiveDays), BigInt(totalYearDays), mode);
        const line42Feie = Math.min(line37Limit, Math.max(0, totalFei - line36Exclusion));
        const line43TotalExclusion = line42Feie + line36Exclusion;
        const line46DeductionBase = selfEmployment > 0 ? line33HousingAmount - line36EmployerShare : 0;
        const line47DeductionLimit = Math.max(0, totalFei - line43TotalExclusion);
        const line48Current = Math.min(line46DeductionBase, line47DeductionLimit);
        const line49CarryIn = Math.min(roundLine(prior, mode), line47DeductionLimit - line48Current);
        const line50Deduction = line48Current + line49CarryIn;
        const carryforwardOut = line46DeductionBase - line48Current;
        const foreignTaxRounded = roundLine(foreignTax, mode);
        const disallowedForeignTax =
          totalFei > 0
            ? Math.min(foreignTaxRounded, roundForMode(BigInt(foreignTaxRounded) * BigInt(line43TotalExclusion), BigInt(totalFei), mode))
            : 0;
        const expectedNiitMagi = result.federal.agiCents + line43TotalExclusion;
        const expectedNiitBase = Math.min(roundLine(interest, mode), Math.max(0, expectedNiitMagi - 20_000_000));
        const expectedNiit = roundForMode(BigInt(expectedNiitBase) * 38n, 1_000n, mode);

        const f = result.federal.form2555;
        expect(f?.people[0]?.housingAmountCents).toBe(line33HousingAmount);
        expect(f?.housingExclusionCents).toBe(line36Exclusion);
        expect(f?.foreignEarnedIncomeExclusionCents).toBe(line42Feie);
        expect(f?.housingDeductionCents).toBe(line50Deduction);
        expect(f?.housingDeductionCarryforwardOutCents).toBe(carryforwardOut);
        expect(f?.disallowedForeignTaxCents).toBe(disallowedForeignTax);
        expect(result.federal.niitMagiCents).toBe(expectedNiitMagi);
        expect(result.federal.niitCents).toBe(expectedNiit);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("matches the 2025 Single mixed-income reproduction for Line 36, Line 50, Form 1116 disallowance, and NIIT", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", employer: "E", owner: "primary", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
      scheduleCNetProfitCents: 15_000_000,
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 10_000_000 }],
      foreignGeneralIncomeCents: 20_000_000,
      foreignGeneralTaxPaidCents: 4_000_000,
      foreignEarnedIncome: [
        {
          qualifyingTest: "bona_fide_residence",
          qualifyingDays: 365,
          foreignEarnedWagesCents: 5_000_000,
          foreignSelfEmploymentIncomeCents: 15_000_000,
          housingExpensesCents: 3_900_000,
          foreignTaxOnEarnedIncomeCents: 4_000_000,
        },
      ],
    });
    const f = result.federal.form2555;
    expect(f?.housingExclusionCents).toBe(455_000);
    expect(f?.housingDeductionCents).toBe(1_365_000);
    expect(f?.disallowedForeignTaxCents).toBe(2_691_000);
    expect(result.federal.form1116General?.foreignTaxPaidCents).toBe(1_309_000);
    expect(result.federal.niitCents).toBe(287_861);
    expect(result.invariants).toEqual([]);
  });
});
