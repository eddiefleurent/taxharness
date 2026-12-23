import { describe, expect, it } from "vitest";
import { mapNyIt201Fields, NY_IT201_FIELDS, NY_IT201_LOCAL_FIELDS } from "../../src/export/states/state-field-maps.js";
import { d, sumSafeCents } from "../../src/tax/core/index.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { summarizeMultiStateReturns } from "../../src/tax/states/client.js";
import { runProperty } from "../helpers/property-harness.js";

function w2(wagesDollars: number, extra: Partial<NonNullable<TaxReturnInputDraft["w2s"]>[number]> = {}) {
  return {
    id: "w-1",
    owner: "primary" as const,
    employer: "Synthetic NY Employer",
    state: "NY",
    box1WagesCents: d(wagesDollars),
    box2FedWithheldCents: 0,
    box17StateWithheldCents: 0,
    ...extra,
  };
}

function dep(age: number) {
  return { age, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };
}

function iraR(box7DistributionCode: string, box2aTaxableAmountCents: number) {
  return {
    id: "r-1",
    payer: "IRA Custodian",
    box1GrossDistributionCents: d(30_000),
    box2aTaxableAmountCents,
    box4FedWithheldCents: 0,
    box7DistributionCode,
    iraSepSimple: true,
  };
}

function runNy(overrides: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "NY",
    roundingMode: "wholeDollar",
    w2s: [],
    ...overrides,
  });
  const result = calculateReturn(input);
  const line = (num: string) => result.state.lines.find((row) => row.line === num)?.amountCents;
  return { input, result, line };
}

describe("NY City and Yonkers full-year resident local income tax properties", () => {
  it("property: NYC tax is monotonically non-decreasing in wages across all filing statuses", () => {
    runProperty({
      name: "NYC resident tax monotonicity",
      runs: 24,
      baseSeed: 0x2025_0101,
      generate: (rng) => {
        const filingStatus = rng.pick<FilingStatus>(["single", "mfj", "hoh", "mfs"]);
        const lowWages = rng.int(15_000, 140_000);
        const delta = rng.int(500, 60_000);
        return { filingStatus, lowWages, highWages: lowWages + delta };
      },
      check: ({ filingStatus, lowWages, highWages }) => {
        const low = runNy({ filingStatus, w2s: [w2(lowWages)], nyLocalResidency: { nycFullYearResident: true } });
        const high = runNy({ filingStatus, w2s: [w2(highWages)], nyLocalResidency: { nycFullYearResident: true } });
        expect(low.result.invariants).toEqual([]);
        expect(high.result.invariants).toEqual([]);
        expect(high.line("47a") ?? 0).toBeGreaterThanOrEqual(low.line("47a") ?? 0);
        expect(high.line("54") ?? 0).toBeGreaterThanOrEqual(low.line("54") ?? 0);
        expect(low.result.state.totalTaxCents).toBe((low.line("46") ?? 0) + (low.line("54") ?? 0));
      },
    });
  });

  it("matches 2025 IT-201-I NYC Tax Table (< $65k) and Tax Rate Schedule (>= $65k) for Single, MFJ, and HOH", () => {
    const mfjTable = runNy({ filingStatus: "mfj", w2s: [w2(31_580)], nyLocalResidency: { nycFullYearResident: true } });
    expect(mfjTable.line("47")).toBe(d(15_530));
    expect(mfjTable.line("47a")).toBe(d(478));
    expect(mfjTable.line("69")).toBe(d(125));
    expect(mfjTable.line("69a")).toBe(d(27));

    const singleSchedule = runNy({ filingStatus: "single", w2s: [w2(88_000)], nyLocalResidency: { nycFullYearResident: true } });
    expect(singleSchedule.line("47")).toBe(d(80_000));
    expect(singleSchedule.line("47a")).toBe(d(2_976));
    expect(singleSchedule.line("69")).toBe(d(63));
    expect(singleSchedule.line("69a")).toBe(d(176));

    const hohSchedule = runNy({
      filingStatus: "hoh",
      w2s: [w2(82_200)],
      federalDependentCredits: { dependents: [dep(10)] },
      nyLocalResidency: { nycFullYearResident: true },
    });
    expect(hohSchedule.line("47")).toBe(d(70_000));
    expect(hohSchedule.line("47a")).toBe(d(2_564));
    expect(hohSchedule.line("69")).toBe(d(63));
    expect(hohSchedule.line("69a")).toBe(d(152));

    const mfjSchedule = runNy({ filingStatus: "mfj", w2s: [w2(116_050)], nyLocalResidency: { nycFullYearResident: true } });
    expect(mfjSchedule.line("47")).toBe(d(100_000));
    expect(mfjSchedule.line("47a")).toBe(d(3_652));
    expect(mfjSchedule.line("69")).toBe(d(125));
    expect(mfjSchedule.line("69a")).toBe(d(216));
  });

  it("property: NYC household credit is nonrefundable, zero for claimable dependents, and zero above AGI limits", () => {
    runProperty({
      name: "NYC household credit eligibility and nonrefundability",
      runs: 20,
      baseSeed: 0x2025_0102,
      generate: (rng) => ({
        filingStatus: rng.pick<FilingStatus>(["single", "mfj", "hoh"]),
        wagesDollars: rng.int(5_000, 30_000),
        primaryClaimable: rng.bool(),
      }),
      check: ({ filingStatus, wagesDollars, primaryClaimable }) => {
        const { result, line } = runNy({
          filingStatus,
          primaryClaimable,
          w2s: [w2(wagesDollars)],
          nyLocalResidency: { nycFullYearResident: true },
        });
        expect(result.invariants).toEqual([]);
        const credit = line("48") ?? 0;
        const netNyc = line("54") ?? 0;
        expect(netNyc).toBeGreaterThanOrEqual(0);
        if (primaryClaimable) {
          expect(credit).toBe(0);
          expect(line("69")).toBeUndefined();
          expect(line("69a")).toBeUndefined();
        }
        const limit = filingStatus === "single" ? 12_500 : 22_500;
        if (wagesDollars > limit) expect(credit).toBe(0);
      },
    });
  });

  it("subtracts taxable IRA distributions when checking the $250,000 NYC school tax fixed credit threshold", () => {
    const withIra = runNy({
      filingStatus: "single",
      w2s: [w2(240_000)],
      form1099Rs: [iraR("7", d(30_000))],
      nyLocalResidency: { nycFullYearResident: true },
    });
    expect(withIra.line("69")).toBe(d(63));

    const overThreshold = runNy({ filingStatus: "single", w2s: [w2(260_000)], nyLocalResidency: { nycFullYearResident: true } });
    expect(overThreshold.line("69")).toBeUndefined();
    expect(overThreshold.line("69a")).toBeGreaterThan(0);

    const over500k = runNy({ filingStatus: "single", w2s: [w2(520_000)], nyLocalResidency: { nycFullYearResident: true } });
    expect(over500k.line("69")).toBeUndefined();
    expect(over500k.line("69a")).toBeUndefined();
  });

  it("property: NYC EITC rate steps down from 30% to 10% across NY AGI bands", () => {
    const low = runNy({
      filingStatus: "hoh",
      w2s: [w2(13_000)],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [dep(5)] },
      earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true },
      nyLocalResidency: { nycFullYearResident: true },
    });
    const high = runNy({
      filingStatus: "hoh",
      w2s: [w2(43_000)],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [dep(5)] },
      earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true },
      nyLocalResidency: { nycFullYearResident: true },
    });
    expect(low.result.invariants).toEqual([]);
    expect(high.result.invariants).toEqual([]);
    const lowFedEic = low.result.federal.earnedIncomeCreditCents;
    const highFedEic = high.result.federal.earnedIncomeCreditCents;
    expect(lowFedEic).toBeGreaterThan(0);
    expect(highFedEic).toBeGreaterThan(0);
    expect(low.line("70")).toBe(Math.round((lowFedEic * 0.25) / 100) * 100);
    expect(high.line("70")).toBe(Math.round((highFedEic * 0.1) / 100) * 100);
  });

  it("computes NYC child and dependent care credit only for children under age 4 with FAGI <= $30,000", () => {
    const under4 = runNy({
      filingStatus: "hoh",
      w2s: [w2(20_000)],
      dependentCareExpensesCents: d(4_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [dep(2), dep(9)] },
      nyLocalResidency: { nycFullYearResident: true, nycUnder4CareExpensesCents: d(2_450) },
    });
    const nonNyc = runNy({
      filingStatus: "hoh",
      w2s: [w2(20_000)],
      dependentCareExpensesCents: d(4_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [dep(2), dep(9)] },
    });
    expect(under4.line("64") ?? 0).toBeGreaterThan(nonNyc.line("64") ?? 0);

    const over30k = runNy({
      filingStatus: "hoh",
      w2s: [w2(32_000)],
      dependentCareExpensesCents: d(2_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [dep(2)] },
      nyLocalResidency: { nycFullYearResident: true, nycUnder4CareExpensesCents: d(2_000) },
    });
    const over30kNonNyc = runNy({
      filingStatus: "hoh",
      w2s: [w2(32_000)],
      dependentCareExpensesCents: d(2_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [dep(2)] },
    });
    expect(over30k.line("64")).toBe(over30kNonNyc.line("64"));

    const mixedDeps = { primaryTin: "work_ssn" as const, dependents: [dep(2), dep(10)] };
    const mixedBase = {
      filingStatus: "hoh" as const,
      w2s: [w2(20_000)],
      dependentCareExpensesCents: d(4_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: mixedDeps,
    };
    const mixed = runNy({ ...mixedBase, nyLocalResidency: { nycFullYearResident: true } });
    const mixedNonNyc = runNy(mixedBase);
    expect(mixed.line("64") ?? 0).toBeGreaterThan(0);
    expect(mixed.line("64")).toBe(mixedNonNyc.line("64"));
    expect(mixed.result.warnings.map((warning) => warning.code)).toContain("NY_NYC_CDCC_UNDER4_EXPENSES_REQUIRED");
    expect(mixed.result.invariants).toEqual([]);
  });

  it("Yonkers surcharge matches hand-calculated 16.75% worksheets after NYS credits", () => {
    const cases = [
      { wages: 50_000, tuition: 0, line46: 2_147, credit68: 0, yonkers: 360 },
      { wages: 30_000, tuition: 10_000, line46: 1_047, credit68: 400, yonkers: 108 },
      { wages: 100_000, tuition: 0, line46: 4_952, credit68: 0, yonkers: 829 },
    ];
    for (const { wages, tuition, line46, credit68, yonkers } of cases) {
      const { result, line } = runNy({
        filingStatus: "single",
        w2s: [w2(wages)],
        form8863:
          tuition > 0
            ? { students: [{ id: "s-1", creditType: "aotc", qualifiedExpensesCents: d(tuition), nyQualifiedTuitionCents: d(tuition) }] }
            : undefined,
        nyLocalResidency: { yonkersFullYearResident: true },
      });
      expect(result.invariants).toEqual([]);
      expect(line("46")).toBe(d(line46));
      expect(line("68") ?? 0).toBe(d(credit68));
      expect(line("55")).toBe(d(yonkers));
      expect(result.state.totalTaxCents).toBe(d(line46 + yonkers));
    }
  });

  it("property: credits local withholding only for declared full-year residency and fails closed otherwise", () => {
    runProperty({
      name: "NY local withholding crediting and fail-closed guard",
      runs: 24,
      baseSeed: 0x2025_0104,
      generate: (rng) => ({
        nycWithheld: rng.int(1, 2_000),
        yonkersWithheld: rng.int(1, 2_000),
        nycResident: rng.bool(),
        yonkersResident: rng.bool(),
        useTaxDollars: rng.int(0, 500),
      }),
      check: ({ nycWithheld, yonkersWithheld, nycResident, yonkersResident, useTaxDollars }) => {
        const { input, result, line } = runNy({
          filingStatus: "single",
          w2s: [
            w2(50_000, {
              box17StateWithheldCents: d(2_000),
              box19NycWithheldCents: d(nycWithheld),
              box19YonkersWithheldCents: d(yonkersWithheld),
            }),
          ],
          nyLocalResidency:
            nycResident || yonkersResident || useTaxDollars > 0
              ? {
                  ...(nycResident ? { nycFullYearResident: true } : {}),
                  ...(yonkersResident ? { yonkersFullYearResident: true } : {}),
                  useTaxCents: d(useTaxDollars),
                }
              : undefined,
        });
        expect(result.invariants).toEqual([]);
        const hasUnsupported = !nycResident || !yonkersResident;
        const warningCodes = result.warnings.map((w) => w.code);
        expect(warningCodes.includes("NY_LOCAL_WITHHOLDING_UNSUPPORTED")).toBe(hasUnsupported);
        const readiness = filingReadiness(input, result);
        expect(readiness.reasons.some((r) => r.code === "NY_LOCAL_WITHHOLDING_UNSUPPORTED")).toBe(hasUnsupported);
        const expectedCreditedLocal = (nycResident ? d(nycWithheld) : 0) + (yonkersResident ? d(yonkersWithheld) : 0);
        const expectedPayments = d(2_000) + expectedCreditedLocal + (result.state.refundableCreditsCents ?? 0);
        expect(line("76")).toBe(expectedPayments);
        const expectedBalance = expectedPayments - result.state.totalTaxCents;
        expect(result.state.refundCents).toBe(Math.max(0, expectedBalance));
        expect(result.state.amountOwedCents).toBe(Math.max(0, -expectedBalance));
      },
    });
  });

  it("property: IT-201 export fills Line 46 from engine line 46 and Line 76 from engine line 76 for a NYC resident", () => {
    const { input, result, line } = runNy({
      filingStatus: "single",
      w2s: [w2(80_000, { box17StateWithheldCents: d(2_000), box19NycWithheldCents: d(3_000) })],
      nyLocalResidency: { nycFullYearResident: true },
    });
    expect(result.invariants).toEqual([]);
    const mapped = mapNyIt201Fields(input, result.state, result);
    expect(mapped.text[NY_IT201_FIELDS.totalNysTax]).toBe(String((line("46") ?? 0) / 100));
    expect(mapped.text[NY_IT201_FIELDS.totalPayments]).toBe(String((line("76") ?? 0) / 100));
    expect(mapped.text[NY_IT201_FIELDS.nycWithholding]).toBe(String((line("73") ?? 0) / 100));
    expect(mapped.text[NY_IT201_LOCAL_FIELDS.nycTaxableIncome]).toBe(String((line("47") ?? 0) / 100));
    expect(mapped.text[NY_IT201_LOCAL_FIELDS.totalLocalTaxes]).toBe(String((line("58") ?? 0) / 100));
    expect(mapped.warnings.some((warning) => warning.includes("NY_LOCAL_LINES_NOT_EXPORTED"))).toBe(false);
    expect(mapped.warnings.some((warning) => warning.includes("NY_LOCAL_WITHHOLDING_UNSUPPORTED"))).toBe(false);
  });

  it("property: full-year NYC lines 49 and 52 replace line 50 and line 49 subtracts the household credit", () => {
    const { result, line } = runNy({ filingStatus: "single", w2s: [w2(12_000)], nyLocalResidency: { nycFullYearResident: true } });
    expect(result.invariants).toEqual([]);
    expect(line("50")).toBeUndefined();
    expect(line("49")).toBe((line("47a") ?? 0) - (line("48") ?? 0));
    expect(line("52")).toBe(line("49"));
  });

  it("property: part-year and nonresident NY entries fail closed on local withholding even when full-year flags are set", () => {
    for (const residency of ["part_year", "nonresident"] as const) {
      for (const local of [{ nycFullYearResident: true }, { yonkersFullYearResident: true }] as const) {
        const { input, result } = runNy({
          filingStatus: "single",
          w2s: [w2(50_000, { box19NycWithheldCents: d(500), box19YonkersWithheldCents: d(400) })],
          partYearStates: [{ state: "NY", residency, apportionmentRatio: 0.5 }],
          nyLocalResidency: local,
        });
        expect(result.warnings.map((warning) => warning.code)).toContain("NY_LOCAL_WITHHOLDING_UNSUPPORTED");
        expect(filingReadiness(input, result).reasons.map((reason) => reason.code)).toContain("NY_LOCAL_WITHHOLDING_UNSUPPORTED");
      }
    }
  });

  it("property: multi-state NY full-year payments include credited NYC withholding and the other-state credit is capped at NYS tax", () => {
    const { input, result, line } = runNy({
      filingStatus: "single",
      w2s: [w2(80_000, { box17StateWithheldCents: d(2_000), box19NycWithheldCents: d(3_000) })],
      form1099Ints: [{ id: "i-1", payer: "Bank", box1InterestCents: d(5_000) }],
      partYearStates: [
        { state: "NY", residency: "full_year", doubleTaxedIncomeCents: d(30_000) },
        { state: "NJ", residency: "nonresident", apportionmentRatio: 0.5, stateSourceIncomeCents: d(40_000) },
      ],
      nyLocalResidency: { nycFullYearResident: true },
    });
    expect(result.invariants).toEqual([]);
    const nyRow = result.stateReturns?.find((row) => row.code === "NY");
    expect(nyRow?.code).toBe("NY");
    expect(result.state.refundCents - result.state.amountOwedCents).toBe((line("76") ?? 0) - result.state.totalTaxCents);
    expect(nyRow?.otherStateTaxCreditCents ?? 0).toBeLessThanOrEqual(line("46") ?? Number.MAX_SAFE_INTEGER);
    expect(nyRow?.otherStateTaxCreditCents ?? 0).toBeGreaterThan(0);
    const multiState = summarizeMultiStateReturns(result.stateReturns ?? []);
    expect(multiState.netBalanceCents).toBe(
      sumSafeCents((result.stateReturns ?? []).map((r) => sumSafeCents([r.refundCents, -r.amountOwedCents]))),
    );
    const nyMapped = mapNyIt201Fields(input, result.state, result);
    expect(nyMapped.text[NY_IT201_FIELDS.totalNysTax]).toBe(
      String(Math.max(0, (line("46") ?? 0) - (nyRow?.otherStateTaxCreditCents ?? 0)) / 100),
    );
  });

  it("property: NYC residents with self-employment earnings over $50,000 calculate MCTMT on lines 54a-54b without a draft blocker", () => {
    const { result, line } = runNy({
      filingStatus: "single",
      w2s: [],
      scheduleCNetProfitCents: d(80_000),
      nyLocalResidency: { nycFullYearResident: true },
    });
    expect(result.warnings.map((warning) => warning.code)).not.toContain("NY_MCTMT_NOT_CALCULATED");
    expect(line("54a")).toBe(Math.round(80_000 * 0.9235) * 100);
    expect(line("54b")).toBe(Math.round((Math.round(80_000 * 0.9235) * 60) / 10_000) * 100);
    expect(result.invariants).toEqual([]);
  });

  it("IRA rollovers use Box 2a only and IT-201 export gates lines 73/74 and warns on line 59", () => {
    const { result, line } = runNy({
      filingStatus: "single",
      w2s: [w2(260_000)],
      form1099Rs: [iraR("G", 0)],
      nyLocalResidency: { nycFullYearResident: true },
    });
    expect(result.invariants).toEqual([]);
    expect(line("69")).toBeUndefined();
    const mixed = runNy({
      filingStatus: "single",
      w2s: [w2(80_000, { box19NycWithheldCents: d(2_000), box19YonkersWithheldCents: d(500) })],
      nyLocalResidency: { nycFullYearResident: true, useTaxCents: d(250) },
    });
    const mapped = mapNyIt201Fields(mixed.input, mixed.result.state, mixed.result);
    expect(mapped.text[NY_IT201_FIELDS.nycWithholding]).toBe("2000");
    expect(mapped.text[NY_IT201_FIELDS.yonkersWithholding]).toBeUndefined();
    const useOnly = runNy({ filingStatus: "single", w2s: [w2(50_000)], nyLocalResidency: { useTaxCents: d(250) } });
    const useMapped = mapNyIt201Fields(useOnly.input, useOnly.result.state, useOnly.result);
    expect(useMapped.text[NY_IT201_LOCAL_FIELDS.useTax]).toBe("250");
    expect(useMapped.warnings.some((w) => w.includes("NY_LOCAL_LINES_NOT_EXPORTED"))).toBe(false);
  });
});
