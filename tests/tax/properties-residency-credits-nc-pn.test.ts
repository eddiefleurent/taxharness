import { describe, expect, it } from "vitest";
import { mapNcD400Fields, mapNcSchedulePnFields, NC_D400_FIELDS, NC_SCHEDULE_PN_FIELDS } from "../../src/export/states/nc-field-maps.js";
import { d, sumSafeCents } from "../../src/tax/core/index.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { type FilingStateCode, STATE_MODULES } from "../../src/tax/states/index.js";

function w2(state: FilingStateCode, wagesCents: number, owner: "primary" | "spouse" = "primary") {
  return {
    id: `w2-${state}-${owner}`,
    owner,
    employer: "Acme",
    state,
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    box17StateWithheldCents: 0,
  };
}

function eitcReturn(
  state: FilingStateCode,
  taxYear: TaxYear,
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "hoh",
    roundingMode: "cents",
    state,
    w2s: [w2(state, wagesCents)],
    federalDependentCredits: {
      primaryTin: "work_ssn",
      dependents: [
        {
          age: 4,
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
    ...extra,
  };
}

function rowOf(input: TaxReturnInputDraft, state: FilingStateCode) {
  const result = calculateReturn(input);
  const row = result.stateReturns?.find((entry) => entry.code === state);
  if (!row) throw new Error(`Missing stateReturns row for ${state}`);
  return row;
}

function warningCodes(warnings: readonly { code: string }[]): string[] {
  return warnings.map((warning) => warning.code);
}

describe("ratio-of-tax state residency credit gating", () => {
  it("DE: blocks CDCC and EITC for both part-year and nonresident filers while keeping prorated personal credit and warnings", () => {
    const base = eitcReturn("DE", 2025, d(28_000), { dependentCareExpensesCents: d(3_000), dependentCareQualifyingPersons: 1 });
    const partYear = rowOf({ ...base, partYearStates: [{ state: "DE", residency: "part_year", apportionmentRatio: 0.5 }] }, "DE");
    const nonresident = rowOf({ ...base, partYearStates: [{ state: "DE", residency: "nonresident", apportionmentRatio: 0.5 }] }, "DE");

    expect(partYear.refundableCreditsCents ?? 0).toBe(0);
    expect(nonresident.refundableCreditsCents ?? 0).toBe(0);
    expect(nonresident.totalTaxCents).toBe(partYear.totalTaxCents);
    expect(warningCodes(partYear.warnings)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");
    expect(warningCodes(partYear.warnings)).toContain("DE_PART_YEAR_CREDITS_RESIDENT_ONLY");
    expect(warningCodes(nonresident.warnings)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");
    expect(warningCodes(nonresident.warnings)).not.toContain("DE_PART_YEAR_CREDITS_RESIDENT_ONLY");
  });

  it("KS: blocks EITC for nonresidents and part-year residents", () => {
    const base = eitcReturn("KS", 2025, d(24_000));
    const partYear = rowOf({ ...base, partYearStates: [{ state: "KS", residency: "part_year", apportionmentRatio: 0.5 }] }, "KS");
    const nonresident = rowOf({ ...base, partYearStates: [{ state: "KS", residency: "nonresident", apportionmentRatio: 0.5 }] }, "KS");

    expect(partYear.refundableCreditsCents ?? 0).toBe(0);
    expect(nonresident.refundableCreditsCents ?? 0).toBe(0);
    expect(nonresident.totalTaxCents).toBe(partYear.totalTaxCents);
    expect(warningCodes(partYear.warnings)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");
    expect(warningCodes(nonresident.warnings)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");
  });

  it("MO: blocks Working Family Tax Credit for nonresidents and applies it post-apportionment for part-year residents", () => {
    const base = eitcReturn("MO", 2025, d(28_000));
    const partYear = rowOf({ ...base, partYearStates: [{ state: "MO", residency: "part_year", apportionmentRatio: 0.5 }] }, "MO");
    const nonresident = rowOf({ ...base, partYearStates: [{ state: "MO", residency: "nonresident", apportionmentRatio: 0.5 }] }, "MO");

    expect(partYear.refundableCreditsCents ?? 0).toBe(0);
    expect(nonresident.totalTaxCents).toBeGreaterThan(partYear.totalTaxCents);
    expect(warningCodes(partYear.warnings)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");
    expect(warningCodes(nonresident.warnings)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");
  });

  it("ND: limits 2022 relief to full-year residents and warns on marriage penalty credits", () => {
    const base2022: TaxReturnInputDraft = {
      taxYear: 2022,
      filingStatus: "single",
      roundingMode: "cents",
      state: "ND",
      w2s: [w2("ND", d(65_000))],
    };
    const partYear2022 = rowOf({ ...base2022, partYearStates: [{ state: "ND", residency: "part_year", apportionmentRatio: 0.5 }] }, "ND");
    const nonresident2022 = rowOf(
      { ...base2022, partYearStates: [{ state: "ND", residency: "nonresident", apportionmentRatio: 0.5 }] },
      "ND",
    );
    expect(partYear2022.refundableCreditsCents ?? 0).toBe(0);
    expect(nonresident2022.totalTaxCents).toBe(partYear2022.totalTaxCents);
    expect(warningCodes(partYear2022.warnings)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");
    expect(warningCodes(nonresident2022.warnings)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");

    const dualEarner2025: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "ND",
      w2s: [w2("ND", d(90_000), "primary"), w2("ND", d(80_000), "spouse")],
    };
    const nrDual = rowOf({ ...dualEarner2025, partYearStates: [{ state: "ND", residency: "nonresident", apportionmentRatio: 0.5 }] }, "ND");
    expect(nrDual.refundableCreditsCents ?? 0).toBe(0);
    expect(warningCodes(nrDual.warnings)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");
  });

  it("NM: blocks WFTC, CTC, and LICTR for nonresidents while keeping part-year refundable credits unprorated", () => {
    const base = eitcReturn("NM", 2025, d(40_000));
    const fullYear = calculateReturn(base).state;
    const partYear = rowOf(
      { ...base, partYearStates: [{ state: "NM", residency: "part_year", residentDays: 200, apportionmentRatio: 0.5 }] },
      "NM",
    );
    const nonresident = rowOf({ ...base, partYearStates: [{ state: "NM", residency: "nonresident", apportionmentRatio: 0.5 }] }, "NM");
    const fullYearCredits = sumSafeCents([
      fullYear.lines.find((line) => line.line === "24")?.amountCents ?? 0,
      fullYear.lines.find((line) => line.line === "25")?.amountCents ?? 0,
      fullYear.lines.find((line) => line.line === "26")?.amountCents ?? 0,
    ]);
    const partYearBenefit = sumSafeCents([partYear.refundableCreditsCents ?? 0, partYear.absorbedRefundableCreditsCents ?? 0]);

    expect(partYearBenefit).toBe(fullYearCredits);
    expect(partYear.refundableCreditsCents ?? 0).toBeGreaterThan(0);
    expect(nonresident.refundableCreditsCents ?? 0).toBe(0);
    expect(nonresident.totalTaxCents).toBeGreaterThan(partYear.totalTaxCents);
    expect(warningCodes(partYear.warnings)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");
    expect(warningCodes(nonresident.warnings)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");
  });

  it("UT: apportions EITC and child credit for nonresidents with Utah wages", () => {
    const base = eitcReturn("UT", 2025, d(36_000));
    const partYear = rowOf({ ...base, partYearStates: [{ state: "UT", residency: "part_year", apportionmentRatio: 0.5 }] }, "UT");
    const nonresident = rowOf({ ...base, partYearStates: [{ state: "UT", residency: "nonresident", apportionmentRatio: 0.5 }] }, "UT");

    expect(partYear.refundableCreditsCents ?? 0).toBe(0);
    expect(nonresident.refundableCreditsCents ?? 0).toBe(0);
    expect(nonresident.totalTaxCents).toBe(partYear.totalTaxCents);
    expect(warningCodes(partYear.warnings)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");
    expect(warningCodes(nonresident.warnings)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");
  });

  it("UT: keeps nonresident EITC and tax invariant when W-2 wages shift between UT and CO at a fixed apportionment ratio", () => {
    const base = eitcReturn("UT", 2025, d(46_000));
    const tax = (utWages: number) =>
      rowOf(
        {
          ...base,
          w2s: [w2("UT", utWages), w2("CO", sumSafeCents([d(46_000), -utWages]))],
          partYearStates: [{ state: "UT", residency: "nonresident", apportionmentRatio: 0.5 }],
        },
        "UT",
      ).totalTaxCents;
    expect(tax(0)).toBe(tax(d(10)));
    expect(tax(0)).toBe(tax(d(46_000)));
  });

  it("WV: blocks care credit for nonresidents and prorates it for part-year residents", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "WV",
      w2s: [w2("WV", d(55_000))],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [{ age: 6, tin: "work_ssn", qualifyingChildUnder17: true }] },
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
    };
    const partYear = rowOf({ ...base, partYearStates: [{ state: "WV", residency: "part_year", apportionmentRatio: 0.5 }] }, "WV");
    const nonresident = rowOf({ ...base, partYearStates: [{ state: "WV", residency: "nonresident", apportionmentRatio: 0.5 }] }, "WV");

    expect(partYear.refundableCreditsCents ?? 0).toBe(0);
    const withoutCare = rowOf(
      { ...base, dependentCareExpensesCents: 0, partYearStates: [{ state: "WV", residency: "nonresident", apportionmentRatio: 0.5 }] },
      "WV",
    );
    expect(nonresident.totalTaxCents).toBe(withoutCare.totalTaxCents);
    expect(nonresident.totalTaxCents).toBeGreaterThan(partYear.totalTaxCents);
    expect(sumSafeCents([withoutCare.totalTaxCents, -partYear.totalTaxCents])).toBe(d(150));
    expect(warningCodes(partYear.warnings)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");
    expect(warningCodes(nonresident.warnings)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");
  });

  it("WV: gates 2024-2026 care credit by residency and prorates part-year claims across rounding modes", () => {
    const prorateOracle = (amountCents: number, num: bigint, den: bigint, mode: RoundingMode): number => {
      const scaled = BigInt(amountCents) * num;
      if (mode === "cents") return Number((scaled * 2n + den) / (2n * den));
      const dollarDen = den * 100n;
      return Number((scaled * 2n + dollarDen) / (2n * dollarDen)) * 100;
    };
    const ratioCases: readonly { ratio: number; num: bigint; den: bigint }[] = [
      { ratio: 0.25, num: 1n, den: 4n },
      { ratio: 0.5, num: 1n, den: 2n },
      { ratio: 0.75, num: 3n, den: 4n },
    ];
    const modes: readonly RoundingMode[] = ["cents", "wholeDollar"];
    const activeYears: readonly TaxYear[] = [2024, 2025, 2026];

    for (const taxYear of activeYears) {
      for (const mode of modes) {
        const base: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "mfj",
          roundingMode: mode,
          state: "WV",
          w2s: [w2("WV", d(65_000), "primary"), w2("WV", d(35_000), "spouse")],
          federalDependentCredits: {
            primaryTin: "work_ssn",
            spouseTin: "work_ssn",
            dependents: [
              { age: 4, tin: "work_ssn", meetsCitizenshipRequirement: true, qualifyingChildUnder17: true },
              { age: 7, tin: "work_ssn", meetsCitizenshipRequirement: true, qualifyingChildUnder17: true },
            ],
          },
          dependentCareExpensesCents: d(6_000),
          dependentCareQualifyingPersons: 2,
        };
        const fullWithCare = calculateReturn(base);
        const fullWithoutCare = calculateReturn({ ...base, dependentCareExpensesCents: 0 });
        const fullYearCreditCents = sumSafeCents([fullWithoutCare.state.totalTaxCents, -fullWithCare.state.totalTaxCents]);
        expect(fullYearCreditCents).toBeGreaterThan(0);

        for (const { ratio, num, den } of ratioCases) {
          const partYear = rowOf({ ...base, partYearStates: [{ state: "WV", residency: "part_year", apportionmentRatio: ratio }] }, "WV");
          const nonresident = rowOf(
            { ...base, partYearStates: [{ state: "WV", residency: "nonresident", apportionmentRatio: ratio }] },
            "WV",
          );
          const nrNoCare = rowOf(
            {
              ...base,
              dependentCareExpensesCents: 0,
              partYearStates: [{ state: "WV", residency: "nonresident", apportionmentRatio: ratio }],
            },
            "WV",
          );
          expect(nonresident.totalTaxCents).toBe(nrNoCare.totalTaxCents);
          expect(nonresident.totalTaxCents).toBe(prorateOracle(fullWithoutCare.state.totalTaxCents, num, den, mode));
          expect(partYear.totalTaxCents).toBe(prorateOracle(fullWithCare.state.totalTaxCents, num, den, mode));
          expect(partYear.totalTaxCents).toBeLessThan(nonresident.totalTaxCents);
          expect(warningCodes(partYear.warnings)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");
          expect(warningCodes(nonresident.warnings)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");
        }
      }
    }

    for (const taxYear of [2022, 2023] as const) {
      const base: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        roundingMode: "cents",
        state: "WV",
        w2s: [w2("WV", d(55_000))],
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [{ age: 6, tin: "work_ssn", qualifyingChildUnder17: true }] },
        dependentCareExpensesCents: d(3_000),
        dependentCareQualifyingPersons: 1,
      };
      const fullWithCare = calculateReturn(base);
      const fullWithoutCare = calculateReturn({ ...base, dependentCareExpensesCents: 0 });
      expect(fullWithCare.state.totalTaxCents).toBe(fullWithoutCare.state.totalTaxCents);
      const partYear = rowOf({ ...base, partYearStates: [{ state: "WV", residency: "part_year", apportionmentRatio: 0.5 }] }, "WV");
      const nonresident = rowOf({ ...base, partYearStates: [{ state: "WV", residency: "nonresident", apportionmentRatio: 0.5 }] }, "WV");
      expect(partYear.totalTaxCents).toBe(nonresident.totalTaxCents);
    }

    const lowIncomeBase: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "hoh",
      roundingMode: "cents",
      state: "WV",
      w2s: [w2("WV", d(21_500))],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [{ age: 5, tin: "work_ssn", qualifyingChildUnder17: true }] },
      dependentCareExpensesCents: d(2_000),
      dependentCareQualifyingPersons: 1,
    };
    const lowIncomeFull = calculateReturn(lowIncomeBase);
    const lowIncomePy = rowOf(
      { ...lowIncomeBase, partYearStates: [{ state: "WV", residency: "part_year", apportionmentRatio: 0.5 }] },
      "WV",
    );
    const lowIncomeNr = rowOf(
      { ...lowIncomeBase, partYearStates: [{ state: "WV", residency: "nonresident", apportionmentRatio: 0.5 }] },
      "WV",
    );
    expect(lowIncomePy.totalTaxCents).toBe(prorateOracle(lowIncomeFull.state.totalTaxCents, 1n, 2n, "cents"));
    expect(lowIncomeNr.totalTaxCents).toBeGreaterThan(lowIncomePy.totalTaxCents);
    expect(warningCodes(lowIncomePy.warnings)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");
    expect(warningCodes(lowIncomeNr.warnings)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");
  });

  it("AR: applies the low-income table to eligible AR1000NR filers", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "AR",
      w2s: [w2("AR", d(15_000))],
    };
    const partYear = rowOf({ ...base, partYearStates: [{ state: "AR", residency: "part_year", apportionmentRatio: 0.5 }] }, "AR");
    const nonresident = rowOf({ ...base, partYearStates: [{ state: "AR", residency: "nonresident", apportionmentRatio: 0.5 }] }, "AR");

    expect(partYear.refundableCreditsCents ?? 0).toBe(0);
    expect(nonresident.totalTaxCents).toBe(partYear.totalTaxCents);
    expect(warningCodes(partYear.warnings)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");
    expect(warningCodes(nonresident.warnings)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");
  });

  it("LA: blocks Child Care Credit for nonresidents while keeping prorated EITC and warning", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "LA",
      w2s: [w2("LA", d(45_000))],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [{ age: 6, tin: "work_ssn", qualifyingChildUnder17: true }] },
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
    };
    const partYear = rowOf({ ...base, partYearStates: [{ state: "LA", residency: "part_year", apportionmentRatio: 0.5 }] }, "LA");
    const nonresident = rowOf({ ...base, partYearStates: [{ state: "LA", residency: "nonresident", apportionmentRatio: 0.5 }] }, "LA");

    expect(partYear.refundableCreditsCents ?? 0).toBe(0);
    expect(nonresident.totalTaxCents).toBeGreaterThan(partYear.totalTaxCents);
    expect(warningCodes(partYear.warnings)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");
    expect(warningCodes(nonresident.warnings)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");
  });

  it("OK, NE, and RI: emit STATE_PART_YEAR_CREDIT_PRORATION when nonrefundable credits reduce tax with zero refundable excess", () => {
    const okBase: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "OK",
      w2s: [w2("OK", d(60_000))],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [{ age: 6, tin: "work_ssn", qualifyingChildUnder17: true }] },
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
    };
    const okNr = rowOf({ ...okBase, partYearStates: [{ state: "OK", residency: "nonresident", apportionmentRatio: 0.5 }] }, "OK");
    expect(okNr.refundableCreditsCents ?? 0).toBe(0);
    expect(warningCodes(okNr.warnings)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");

    const neBase: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "NE",
      w2s: [w2("NE", d(60_000))],
    };
    const neNr = rowOf({ ...neBase, partYearStates: [{ state: "NE", residency: "nonresident", apportionmentRatio: 0.5 }] }, "NE");
    expect(neNr.refundableCreditsCents ?? 0).toBe(0);
    expect(warningCodes(neNr.warnings)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");

    const riBase: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "RI",
      w2s: [w2("RI", d(60_000))],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [{ age: 6, tin: "work_ssn", qualifyingChildUnder17: true }] },
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
    };
    const riNr = rowOf({ ...riBase, partYearStates: [{ state: "RI", residency: "nonresident", apportionmentRatio: 0.5 }] }, "RI");
    expect(riNr.refundableCreditsCents ?? 0).toBe(0);
    expect(warningCodes(riNr.warnings)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");
  });
});

describe("NC_STATE_MODULE Form D-400 Schedule PN apportionment", () => {
  it("defines apportionment with ratioScale 10_000n and includes ncAdditionsCents in worldwideIncomeCents", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "NC",
      ncScheduleSAdditionsCents: d(20_000),
      w2s: [w2("NC", d(80_000))],
      form1099Ints: [{ id: "tsy", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: d(5_000) }],
      ssa1099s: [{ box5NetBenefitsCents: d(10_000), box6FederalTaxWithheldCents: 0 }],
    });
    const full = calculateReturn(input);
    const ncModule = STATE_MODULES.NC;
    if (!ncModule) throw new Error("Missing NC_STATE_MODULE");
    const out = ncModule.calculate(
      input,
      {
        agiCents: full.federal.agiCents,
        taxableIncomeCents: full.federal.taxableIncomeCents,
        totalFederalTaxCents: full.federal.totalTaxCents,
        federalIncomeTaxCents: full.federal.totalTaxCents,
        federalIncomeTaxAfterCreditsCents: full.federal.totalTaxCents,
        federalNetInvestmentIncomeTaxCents: 0,
        deductionCents: full.federal.deductionCents,
        qbiDeductionCents: 0,
        wagesCents: d(80_000),
        socialSecurityTaxableCents: full.federal.socialSecurityTaxableCents,
        taxableInterestCents: d(5_000),
        ordinaryDividendsCents: 0,
        usTreasuryInterestCents: d(5_000),
        usTreasuryDividendCents: 0,
        netLongTermGainLossCents: 0,
        netShortTermGainLossCents: 0,
        combinedCapitalGainLossCents: 0,
        earnedIncomeCreditCents: 0,
        childAndDependentCareCreditCents: 0,
        childTaxCreditAndOdcCents: 0,
        additionalChildTaxCreditCents: 0,
      },
      makeLineMath("cents"),
    );

    expect(out.apportionment !== undefined).toBe(true);
    expect(out.apportionment?.ratioScale).toBe(10_000n);
    const ncLine = (line: string) => full.state.lines.find((row) => row.line === line)?.amountCents ?? 0;
    const expectedWorldwide = full.federal.agiCents + ncLine("7") - ncLine("9");
    expect(out.apportionment?.worldwideIncomeCents({ state: "NC", residency: "part_year", stateSourceIncomeCents: d(50_000) })).toBe(
      expectedWorldwide,
    );

    const partYear = rowOf(
      {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "NC",
        ncScheduleSAdditionsCents: d(20_000),
        w2s: [w2("NC", d(80_000))],
        form1099Ints: [{ id: "tsy", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: d(5_000) }],
        ssa1099s: [{ box5NetBenefitsCents: d(10_000), box6FederalTaxWithheldCents: 0 }],
        partYearStates: [{ state: "NC", residency: "part_year", stateSourceIncomeCents: d(50_000) }],
      },
      "NC",
    );
    const expectedRatio4 =
      Number((2n * BigInt(d(50_000)) * 10_000n + BigInt(expectedWorldwide)) / (2n * BigInt(expectedWorldwide))) / 10_000;
    expect(partYear.apportionmentRatio).toBe(expectedRatio4);
    expect(partYear.lines.find((line) => line.line === "S19")?.amountCents).toBe(full.federal.socialSecurityTaxableCents);
  });

  it("allows Schedule PN above 100% when out-of-state losses reduce worldwide income", () => {
    for (const allocation of [{ stateSourceIncomeCents: d(100_000) }, { apportionmentRatio: 1.25 }]) {
      const row = rowOf(
        {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "NC",
          w2s: [w2("NC", d(80_000))],
          partYearStates: [{ state: "NC", residency: "nonresident", ...allocation }],
        },
        "NC",
      );
      expect(row.apportionmentRatio).toBe(1.25);
      expect(row.taxableIncomeCents).toBe(8_406_250);
      expect(row.totalTaxCents).toBe(357_266);
    }
  });

  it("exports Schedule S additions and the uncapped percentage to both NC forms", () => {
    const entry = { state: "NC", residency: "nonresident", stateSourceIncomeCents: d(125_000) } as const;
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      w2s: [w2("NC", d(80_000))],
      ncScheduleSAdditionsCents: d(20_000),
      partYearStates: [entry],
    };
    const result = calculateReturn(draft);
    const pn = mapNcSchedulePnFields(draft, result.state, result, entry).text;
    expect(pn[NC_SCHEDULE_PN_FIELDS.line23AllIncome]).toBe("100000");
    expect(pn[NC_SCHEDULE_PN_FIELDS.line22NcIncome]).toBe("125000");
    expect(pn[NC_SCHEDULE_PN_FIELDS.line24Percentage]).toBe("1.2500");
    expect(mapNcD400Fields(draft, result.state, result, entry).text[NC_D400_FIELDS.partYearRatio]).toBe("1.2500");
  });

  it("renders real NC itemized deductions on line 11 and Schedule S line 19 for Social Security on Schedule PN", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "NC",
      w2s: [w2("NC", d(120_000))],
      ssa1099s: [{ box5NetBenefitsCents: d(20_000), box6FederalTaxWithheldCents: 0 }],
      scheduleA: {
        medicalExpensesCents: 0,
        stateAndLocalTaxesCents: d(8_000),
        mortgageInterestCents: d(18_000),
        charitableCashCents: d(5_000),
        charitableNonCashCents: 0,
        otherItemizedCents: 0,
      },
    };
    const full = calculateReturn(base);
    const partYear = rowOf({ ...base, partYearStates: [{ state: "NC", residency: "part_year", apportionmentRatio: 0.5 }] }, "NC");

    const line11 = partYear.lines.find((line) => line.line === "11");
    expect(line11?.label).toBe("NC itemized deductions");
    expect(line11?.amountCents).toBe(d(23_000));

    const scheduleS19 = partYear.lines.find((line) => line.line === "S19");
    expect(scheduleS19?.label).toBe("Taxable Social Security (Sch S line 19)");
    expect(scheduleS19?.amountCents).toBe(full.federal.socialSecurityTaxableCents);
  });
});
