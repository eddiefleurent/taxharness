import { describe, expect, it } from "vitest";
import { mapUtTc40Fields as mapUtTc40FieldsAr } from "../../../src/export/states/ut-ar-field-maps.js";
import { mapUtTc40Fields, UT_TC40_FIELDS } from "../../../src/export/states/ut-ia-ks-field-maps.js";
import { type FilingStatus, TaxReturnInputSchema, type TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { stateReceipt } from "../../../src/tax/state-receipt.js";
import { runProperty } from "../../helpers/property-harness.js";

const cents = (dollars: number): number => Math.round(dollars * 100);

const UT_FLAT_RATE_BPS: Record<TaxYear, bigint> = { 2022: 485n, 2023: 465n, 2024: 455n, 2025: 450n, 2026: 445n };

const UT_DEP_EXEMPTION_DOLLARS: Record<TaxYear, number> = { 2022: 1_802, 2023: 1_941, 2024: 2_046, 2025: 2_111, 2026: 2_167 };

const UT_PHASEOUT_DOLLARS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 15_548, mfs: 15_548, hoh: 23_322, mfj: 31_096 },
  2023: { single: 16_742, mfs: 16_742, hoh: 25_114, mfj: 33_484 },
  2024: { single: 17_652, mfs: 17_652, hoh: 26_478, mfj: 35_304 },
  2025: { single: 18_213, mfs: 18_213, hoh: 27_320, mfj: 36_426 },
  2026: { single: 18_696, mfs: 18_696, hoh: 28_045, mfj: 37_392 },
};

const FED_STD_DOLLARS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 12_950, mfs: 12_950, hoh: 19_400, mfj: 25_900 },
  2023: { single: 13_850, mfs: 13_850, hoh: 20_800, mfj: 27_700 },
  2024: { single: 14_600, mfs: 14_600, hoh: 21_900, mfj: 29_200 },
  2025: { single: 15_750, mfs: 15_750, hoh: 23_625, mfj: 31_500 },
  2026: { single: 16_100, mfs: 16_100, hoh: 24_150, mfj: 32_200 },
};

function roundHalfUpCents(num: bigint, den: bigint): number {
  return Number((num * 2n + den) / (2n * den));
}

function oracleSaltLimitCents(year: TaxYear, status: FilingStatus, agiCents: number): number {
  if (year <= 2024) return status === "mfs" ? cents(5_000) : cents(10_000);
  const baseCents = year === 2025 ? (status === "mfs" ? cents(20_000) : cents(40_000)) : status === "mfs" ? cents(20_200) : cents(40_400);
  const floorCents = status === "mfs" ? cents(5_000) : cents(10_000);
  const thresholdCents =
    year === 2025 ? (status === "mfs" ? cents(250_000) : cents(500_000)) : status === "mfs" ? cents(252_500) : cents(505_000);
  if (agiCents <= thresholdCents) return baseCents;
  const phaseoutCents = roundHalfUpCents(BigInt(agiCents - thresholdCents) * 30n, 100n);
  return Math.max(floorCents, baseCents - phaseoutCents);
}

function oracleUtTaxCents(params: {
  year: TaxYear;
  status: FilingStatus;
  wagesCents: number;
  mortgageCents: number;
  incomeTaxCents: number;
  salesTaxCents?: number;
  realEstateCents: number;
  personalPropertyCents: number;
  dependentCount: number;
  utEitcCents?: number;
}): { taxCents: number; line14Cents: number } {
  const {
    year,
    status,
    wagesCents,
    mortgageCents,
    incomeTaxCents,
    salesTaxCents = 0,
    realEstateCents,
    personalPropertyCents,
    dependentCount,
    utEitcCents = 0,
  } = params;
  const line5aCents = Math.max(incomeTaxCents, salesTaxCents);
  const electedIncomeTax = incomeTaxCents >= salesTaxCents && incomeTaxCents > 0;
  const line5dCents = line5aCents + realEstateCents + personalPropertyCents;
  const saltCapCents = oracleSaltLimitCents(year, status, wagesCents);
  const line5eCents = Math.min(line5dCents, saltCapCents);
  const itemizedCents = mortgageCents + line5eCents;
  const stdCents = cents(FED_STD_DOLLARS[year][status]);
  const usedItemized = itemizedCents > stdCents;
  const fedDeductionCents = usedItemized ? itemizedCents : stdCents;
  let line14Cents = 0;
  if (usedItemized && electedIncomeTax) {
    if (year <= 2024) {
      line14Cents = Math.min(incomeTaxCents, cents(10_000));
    } else {
      line14Cents = Math.min(incomeTaxCents, Math.max(0, line5eCents - realEstateCents - personalPropertyCents));
    }
  }
  const initialTaxCents = roundHalfUpCents(BigInt(wagesCents) * UT_FLAT_RATE_BPS[year], 10_000n);
  const creditBaseCents = Math.max(0, fedDeductionCents - line14Cents) + dependentCount * cents(UT_DEP_EXEMPTION_DOLLARS[year]);
  const initialCreditCents = roundHalfUpCents(BigInt(creditBaseCents) * 6n, 100n);
  const phaseoutBaseCents = Math.max(0, wagesCents - cents(UT_PHASEOUT_DOLLARS[year][status]));
  const phaseoutCents = roundHalfUpCents(BigInt(phaseoutBaseCents) * 13n, 1_000n);
  const taxpayerCreditCents = Math.max(0, initialCreditCents - phaseoutCents);
  return { taxCents: Math.max(0, initialTaxCents - taxpayerCreditCents - utEitcCents), line14Cents };
}

function utDraft(params: {
  year: TaxYear;
  status: FilingStatus;
  wagesCents: number;
  mortgageCents: number;
  incomeTaxCents: number;
  salesTaxCents?: number;
  realEstateCents: number;
  personalPropertyCents?: number;
  dependents?: number;
}) {
  const {
    year,
    status,
    wagesCents,
    mortgageCents,
    incomeTaxCents,
    salesTaxCents = 0,
    realEstateCents,
    personalPropertyCents = 0,
    dependents = 0,
  } = params;
  return {
    taxYear: year,
    state: "UT" as const,
    filingStatus: status,
    roundingMode: "cents" as const,
    primaryAge: 42,
    ...(status === "mfj" ? { spouseAge: 40 } : {}),
    w2s: [
      {
        id: "w1",
        owner: "primary" as const,
        employer: "Utah Employer",
        state: "UT",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        box3SsWagesCents: Math.min(wagesCents, cents(168_600)),
        box5MedicareWagesCents: wagesCents,
      },
    ],
    scheduleA: {
      stateAndLocalTaxesCents: incomeTaxCents,
      stateAndLocalGeneralSalesTaxCents: salesTaxCents,
      mortgageInterestCents: mortgageCents,
      realEstateTaxesCents: realEstateCents,
      personalPropertyTaxesCents: personalPropertyCents,
    },
    ...(dependents > 0
      ? {
          federalDependentCredits: {
            dependents: Array.from({ length: dependents }, () => ({
              age: 8,
              qualifyingChildUnder17: true,
              meetsCitizenshipRequirement: true,
              tin: "work_ssn" as const,
            })),
            primaryTin: "work_ssn" as const,
            specialSituations: false,
          },
        }
      : {}),
  };
}

describe("Utah TC-40 Line 14 state income tax subtraction (Utah Code § 59-10-1018)", () => {
  it("2022-2024: subtracts min(Schedule A line 5a, $10,000) across all filing statuses without SALT proration", () => {
    runProperty({
      name: "UT 2022-2024 TC-40 Line 14 statutory cap",
      runs: 150,
      baseSeed: 0x55_5424,
      generate: (rng) => ({
        year: rng.pick([2022, 2023, 2024] as const),
        status: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        wagesCents: cents(rng.int(40_000, 180_000)),
        mortgageCents: cents(rng.int(24_000, 42_000)),
        incomeTaxCents: cents(rng.int(0, 45_000)),
        realEstateCents: cents(rng.int(0, 12_000)),
        personalPropertyCents: cents(rng.int(0, 3_000)),
        dependents: rng.int(0, 3),
      }),
      check: ({ year, status, wagesCents, mortgageCents, incomeTaxCents, realEstateCents, personalPropertyCents, dependents }) => {
        const result = calculateReturn(
          utDraft({ year, status, wagesCents, mortgageCents, incomeTaxCents, realEstateCents, personalPropertyCents, dependents }),
        );
        const expected = oracleUtTaxCents({
          year,
          status,
          wagesCents,
          mortgageCents,
          incomeTaxCents,
          realEstateCents,
          personalPropertyCents,
          dependentCount: dependents,
        });
        expect(result.state.totalTaxCents).toBe(expected.taxCents);
      },
    });
  });

  it("2025-2026: subtracts max(0, Schedule A line 5e - line 5b - line 5c) across normal and MAGI-phased SALT caps", () => {
    runProperty({
      name: "UT 2025-2026 TC-40 Line 14 line 5e less lines 5b and 5c",
      runs: 150,
      baseSeed: 0x55_5425,
      generate: (rng) => ({
        year: rng.pick([2025, 2026] as const),
        status: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        wagesCents: cents(rng.pick([38_000, 85_000, 145_000, 290_000, 530_000])),
        mortgageCents: cents(rng.int(22_000, 42_000)),
        incomeTaxCents: cents(rng.int(0, 45_000)),
        realEstateCents: cents(rng.int(0, 25_000)),
        personalPropertyCents: cents(rng.int(0, 5_000)),
        dependents: rng.int(0, 2),
      }),
      check: ({ year, status, wagesCents, mortgageCents, incomeTaxCents, realEstateCents, personalPropertyCents, dependents }) => {
        const result = calculateReturn(
          utDraft({ year, status, wagesCents, mortgageCents, incomeTaxCents, realEstateCents, personalPropertyCents, dependents }),
        );
        const expected = oracleUtTaxCents({
          year,
          status,
          wagesCents,
          mortgageCents,
          incomeTaxCents,
          realEstateCents,
          personalPropertyCents,
          dependentCount: dependents,
        });
        expect(result.state.totalTaxCents).toBe(expected.taxCents);
      },
    });
  });

  it("matches exact 2024 MFS and Single statutory examples where SALT exceeds the federal cap", () => {
    const mfs5k = calculateReturn(
      utDraft({
        year: 2024,
        status: "mfs",
        wagesCents: cents(38_000),
        mortgageCents: cents(20_000),
        incomeTaxCents: cents(5_000),
        realEstateCents: cents(4_000),
        dependents: 1,
      }),
    );
    expect(mfs5k.state.totalTaxCents).toBe(67_076);

    const mfs21k = calculateReturn(
      utDraft({
        year: 2024,
        status: "mfs",
        wagesCents: cents(38_000),
        mortgageCents: cents(20_000),
        incomeTaxCents: cents(21_000),
        realEstateCents: cents(4_000),
        dependents: 1,
      }),
    );
    expect(mfs21k.state.totalTaxCents).toBe(97_076);

    const single21k = calculateReturn({
      ...utDraft({
        year: 2024,
        status: "single",
        wagesCents: cents(38_000),
        mortgageCents: cents(20_000),
        incomeTaxCents: cents(21_000),
        realEstateCents: cents(4_000),
        dependents: 1,
      }),
      earnedIncomeCredit: {
        qualifyingChildrenCount: 1,
        meetsAgeAndResidencyRules: true,
        allRequiredSsnsValidForEmployment: true,
        mfsSeparatedSpouseException: false,
      },
    });
    expect(single21k.state.totalTaxCents).toBe(31_651);
  });

  it("matches exact 2025 TC-40 Line 14 (5e - 5b - 5c) and floors at zero when property taxes exhaust line 5e", () => {
    const mfs2025 = calculateReturn(
      utDraft({
        year: 2025,
        status: "mfs",
        wagesCents: cents(38_000),
        mortgageCents: cents(20_000),
        incomeTaxCents: cents(21_000),
        realEstateCents: cents(4_000),
        dependents: 1,
      }),
    );
    expect(mfs2025.state.totalTaxCents).toBe(40_057);

    const mfj2025 = calculateReturn(
      utDraft({
        year: 2025,
        status: "mfj",
        wagesCents: cents(145_000),
        mortgageCents: cents(20_000),
        incomeTaxCents: cents(45_000),
        realEstateCents: cents(4_000),
        dependents: 1,
      }),
    );
    expect(mfj2025.state.totalTaxCents).toBe(636_980);

    const propExhaustsCap = calculateReturn(
      utDraft({
        year: 2025,
        status: "mfs",
        wagesCents: cents(80_000),
        mortgageCents: cents(20_000),
        incomeTaxCents: cents(8_000),
        realEstateCents: cents(22_000),
        dependents: 0,
      }),
    );
    const noIncomeTax = calculateReturn(
      utDraft({
        year: 2025,
        status: "mfs",
        wagesCents: cents(80_000),
        mortgageCents: cents(20_000),
        incomeTaxCents: 0,
        realEstateCents: cents(22_000),
        dependents: 0,
      }),
    );
    expect(propExhaustsCap.state.totalTaxCents).toBe(noIncomeTax.state.totalTaxCents);
  });

  it("excludes Line 14 subtraction when general sales tax is elected over income tax on Schedule A", () => {
    for (const year of [2024, 2025] as const) {
      const salesElected = calculateReturn(
        utDraft({
          year,
          status: "single",
          wagesCents: cents(60_000),
          mortgageCents: cents(22_000),
          incomeTaxCents: cents(5_000),
          salesTaxCents: cents(8_000),
          realEstateCents: cents(4_000),
        }),
      );
      const salesOnly = calculateReturn(
        utDraft({
          year,
          status: "single",
          wagesCents: cents(60_000),
          mortgageCents: cents(22_000),
          incomeTaxCents: 0,
          salesTaxCents: cents(8_000),
          realEstateCents: cents(4_000),
        }),
      );
      expect(salesElected.state.totalTaxCents).toBe(salesOnly.state.totalTaxCents);
    }
  });

  it("keeps TC-40 PDF export Line 14 and calculation receipt statute citation synchronized with the engine", () => {
    const draft2024 = TaxReturnInputSchema.parse(
      utDraft({
        year: 2024,
        status: "mfs",
        wagesCents: cents(38_000),
        mortgageCents: cents(20_000),
        incomeTaxCents: cents(21_000),
        realEstateCents: cents(4_000),
        dependents: 1,
      }),
    );
    const res2024 = calculateReturn(draft2024);
    expect(mapUtTc40Fields(draft2024, res2024.state, res2024).text[UT_TC40_FIELDS.stateTaxInItemized]).toBe("10000");
    expect(mapUtTc40FieldsAr(draft2024, res2024.state, res2024).text["40 Line 14"]).toBe("10000");

    const draft2025 = TaxReturnInputSchema.parse(
      utDraft({
        year: 2025,
        status: "mfs",
        wagesCents: cents(38_000),
        mortgageCents: cents(20_000),
        incomeTaxCents: cents(21_000),
        realEstateCents: cents(4_000),
        dependents: 1,
      }),
    );
    const res2025 = calculateReturn(draft2025);
    expect(mapUtTc40Fields(draft2025, res2025.state, res2025).text[UT_TC40_FIELDS.stateTaxInItemized]).toBe("16000");
    expect(mapUtTc40FieldsAr(draft2025, res2025.state, res2025).text["40 Line 14"]).toBe("16000");

    const receipt = stateReceipt(res2025.state, draft2025);
    expect(receipt.statute).toContain("59-10-1018");
  });
});
