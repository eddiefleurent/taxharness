import { expect } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { SeededRng } from "./property-harness.js";

const dollars = (n: number): number => n * 100;

export type MakeReturnFn = (overrides?: Partial<TaxReturnInputDraft>) => TaxReturnInputDraft;

export const DROPPED_INPUT_BLOCKING_CODES = [
  "ADOPTION_CARRYFORWARD_INVALID_ORIGIN_YEAR",
  "FORM_2210_WITHHOLDING_MISMATCH",
  "FORM_5329_DISASTER_MIXED_ELECT_OUT",
  "SCHEDULE_C_CAR_AND_TRUCK_IGNORED_WITH_STANDARD_MILEAGE",
  "SCHEDULE_C_SECOND_HALF_MILES_EXCEED_TOTAL",
  "QOF_COMBINED_ADJUSTMENT_CODE_REVIEW",
  "QOF_INVALID_SPECIAL_GAIN_CODE",
] as const;

export type DroppedInputBlockingCode = (typeof DROPPED_INPUT_BLOCKING_CODES)[number];

export interface DroppedInputScenario {
  code: DroppedInputBlockingCode;
  conflicting: TaxReturnInputDraft;
  resolved: TaxReturnInputDraft;
}

const ALL_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const PRE_2026_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025];
const SPLIT_MILEAGE_YEARS: readonly TaxYear[] = [2022, 2026];
const COMBINED_Z_CODES = ["BZ", "WZ", "ZB", "ZW"] as const;
const INVALID_QOF_CODES = ["I", "J", "Z", "9", "AB"] as const;
const VALID_QOF_CODES = ["", "A", "B", "C", "D", "E", "F", "G", "H"] as const;

export function droppedInputHardBlockingCases(
  makeReturn: MakeReturnFn,
): Array<{ code: DroppedInputBlockingCode; draft: TaxReturnInputDraft }> {
  return [
    {
      code: "ADOPTION_CARRYFORWARD_INVALID_ORIGIN_YEAR",
      draft: makeReturn({ adoptionCredit: { carryforwards: [{ originYear: 2025, amountCents: dollars(3_000) }] } }),
    },
    {
      code: "FORM_2210_WITHHOLDING_MISMATCH",
      draft: makeReturn({
        form2210: {
          priorYearTaxCents: dollars(10_000),
          quarterlyWithholdingCents: [dollars(4_000), dollars(4_000), dollars(4_000), dollars(4_000)],
        },
      }),
    },
    {
      code: "FORM_5329_DISASTER_MIXED_ELECT_OUT",
      draft: makeReturn({
        form1099Rs: [
          {
            id: "r-dis-a",
            payer: "Plan A",
            owner: "primary",
            box1GrossDistributionCents: dollars(3_000),
            box2aTaxableAmountCents: dollars(3_000),
            box7DistributionCode: "1",
            qualifiedDisasterRecoveryDistribution: true,
            electOutOfThreeYearDisasterSpread: true,
          },
          {
            id: "r-dis-b",
            payer: "Plan B",
            owner: "primary",
            box1GrossDistributionCents: dollars(3_000),
            box2aTaxableAmountCents: dollars(3_000),
            box7DistributionCode: "1",
            qualifiedDisasterRecoveryDistribution: true,
            electOutOfThreeYearDisasterSpread: false,
          },
        ],
      }),
    },
    {
      code: "SCHEDULE_C_CAR_AND_TRUCK_IGNORED_WITH_STANDARD_MILEAGE",
      draft: makeReturn({
        scheduleCBusinesses: [
          {
            id: "biz-std-car",
            owner: "primary",
            businessName: "Consulting",
            grossReceiptsCents: dollars(25_000),
            vehicleMethod: "standard_mileage",
            businessMiles: 1_000,
            carAndTruckCents: dollars(1_200),
          },
        ],
      }),
    },
    {
      code: "SCHEDULE_C_SECOND_HALF_MILES_EXCEED_TOTAL",
      draft: makeReturn({
        taxYear: 2022,
        scheduleCBusinesses: [
          {
            id: "biz-h2-miles",
            owner: "primary",
            businessName: "Delivery",
            grossReceiptsCents: dollars(25_000),
            vehicleMethod: "standard_mileage",
            businessMiles: 1_000,
            businessMilesSecondHalf2022: 1_500,
          },
        ],
      }),
    },
    {
      code: "QOF_COMBINED_ADJUSTMENT_CODE_REVIEW",
      draft: makeReturn({
        capitalLots: [
          {
            id: "lot-bz",
            source: "1099-b",
            broker: "Broker",
            description: "ACME",
            term: "long",
            covered: true,
            dateAcquired: "2023-01-10",
            dateSold: "2025-05-15",
            proceedsCents: dollars(20_000),
            costBasisCents: dollars(10_000),
            washSaleDisallowedCents: 0,
            adjustmentCode: "BZ",
            adjustmentCents: -dollars(5_000),
          },
        ],
      }),
    },
    {
      code: "QOF_INVALID_SPECIAL_GAIN_CODE",
      draft: makeReturn({
        opportunityZones: {
          beginningHoldings: [
            {
              qofEin: "12-3456789",
              dateAcquired: "2024-06-01",
              description: "Alpha QOF",
              code: "Z",
              shortTermDeferredGainCents: 0,
              longTermDeferredGainCents: dollars(10_000),
            },
          ],
        },
      }),
    },
  ];
}

export function contradictoryInputHardBlockingCases(makeReturn: MakeReturnFn): Array<{ code: string; draft: TaxReturnInputDraft }> {
  return [
    {
      code: "IRA_SPOUSE_IGNORED_NON_JOINT",
      draft: makeReturn({
        iraDeduction: {
          primary: { traditionalContributionCents: dollars(3_000) },
          spouse: { traditionalContributionCents: dollars(2_000) },
        },
      }),
    },
    {
      code: "QCD_SPOUSE_IGNORED_NON_JOINT",
      draft: makeReturn({ qcd: { spouse: { distributionCents: dollars(2_500), age70HalfOrOlder: true } } }),
    },
    {
      code: "FORM_4562_COST_SEG_BASIS_EXCEEDED",
      draft: makeReturn({
        scheduleEProperties: [{ name: "Rental A", rentsReceivedCents: dollars(24_000) }],
        form4562: {
          assets: [
            {
              activity: "scheduleE",
              activityIndex: 0,
              description: "Rental Building",
              costBasisCents: dollars(200_000),
              placedInServiceDate: "2025-01-15",
              acquisitionDate: "2025-01-15",
              recoveryPeriodYears: 27.5,
              bonusEligible: false,
              costSegregation: {
                studyCompleted: true,
                fiveYearCents: dollars(120_000),
                sevenYearCents: dollars(60_000),
                fifteenYearCents: dollars(50_000),
              },
            },
          ],
        },
      }),
    },
    {
      code: "PASS_THROUGH_K1_SE_NOT_PARTNERSHIP",
      draft: makeReturn({
        scheduleK1s: [
          {
            id: "k1-scorp-se",
            entityName: "Acme S Corp",
            form: "1120S",
            materialParticipation: true,
            ordinaryBusinessCents: dollars(40_000),
            selfEmploymentEarningsCents: dollars(15_000),
          },
        ],
      }),
    },
    {
      code: "SPOUSE_HSA_ON_NON_JOINT_RETURN",
      draft: makeReturn({
        hsa: { coverage: "self", directContributionsCents: dollars(1_000), spouseDirectContributionsCents: dollars(1_500) },
      }),
    },
  ];
}

export function generateDroppedInputScenario(
  rng: SeededRng,
  code: DroppedInputBlockingCode,
  makeReturn: MakeReturnFn,
): DroppedInputScenario {
  if (code === "ADOPTION_CARRYFORWARD_INVALID_ORIGIN_YEAR") {
    const taxYear = rng.pick(ALL_YEARS);
    const amountCents = rng.cents(500, 10_000, false);
    const badOriginYear = taxYear + rng.int(0, 2);
    const goodOriginYear = taxYear - rng.int(1, 5);
    return {
      code,
      conflicting: makeReturn({ taxYear, state: "none", adoptionCredit: { carryforwards: [{ originYear: badOriginYear, amountCents }] } }),
      resolved: makeReturn({ taxYear, state: "none", adoptionCredit: { carryforwards: [{ originYear: goodOriginYear, amountCents }] } }),
    };
  }

  if (code === "FORM_2210_WITHHOLDING_MISMATCH") {
    const taxYear = rng.pick(ALL_YEARS);
    const totalWithheldCents = 2_000_000;
    const q1 = rng.cents(1_000, 6_000, false);
    const q2 = rng.cents(1_000, 6_000, false);
    const q3 = rng.cents(1_000, 6_000, false);
    const q4 = totalWithheldCents - q1 - q2 - q3;
    const deltaCents = rng.cents(100, 2_500, false);
    return {
      code,
      conflicting: makeReturn({
        taxYear,
        state: "none",
        form2210: { priorYearTaxCents: 1_000_000, quarterlyWithholdingCents: [q1 + deltaCents, q2, q3, q4] },
      }),
      resolved: makeReturn({
        taxYear,
        state: "none",
        form2210: { priorYearTaxCents: 1_000_000, quarterlyWithholdingCents: [q1, q2, q3, q4] },
      }),
    };
  }

  if (code === "FORM_5329_DISASTER_MIXED_ELECT_OUT") {
    const taxYear = rng.pick(ALL_YEARS);
    const amt1 = rng.cents(1_000, 6_000, false);
    const amt2 = rng.cents(1_000, 6_000, false);
    const resolvedElectOut = rng.bool();
    const makePair = (firstElectOut: boolean, secondElectOut: boolean) => [
      {
        id: "r-dis-1",
        payer: "Plan A",
        owner: "primary" as const,
        box1GrossDistributionCents: amt1,
        box2aTaxableAmountCents: amt1,
        box7DistributionCode: "1",
        qualifiedDisasterRecoveryDistribution: true,
        electOutOfThreeYearDisasterSpread: firstElectOut,
      },
      {
        id: "r-dis-2",
        payer: "Plan B",
        owner: "primary" as const,
        box1GrossDistributionCents: amt2,
        box2aTaxableAmountCents: amt2,
        box7DistributionCode: "1",
        qualifiedDisasterRecoveryDistribution: true,
        electOutOfThreeYearDisasterSpread: secondElectOut,
      },
    ];
    return {
      code,
      conflicting: makeReturn({ taxYear, state: "none", form1099Rs: makePair(true, false) }),
      resolved: makeReturn({ taxYear, state: "none", form1099Rs: makePair(resolvedElectOut, resolvedElectOut) }),
    };
  }

  if (code === "SCHEDULE_C_CAR_AND_TRUCK_IGNORED_WITH_STANDARD_MILEAGE") {
    const taxYear = rng.pick(ALL_YEARS);
    const businessMiles = rng.int(100, 12_000);
    const carAndTruckCents = rng.cents(100, 4_000, false);
    const grossReceiptsCents = rng.cents(5_000, 20_000, false);
    const fixByActual = rng.bool();
    const baseBiz = { id: "biz-car", owner: "primary" as const, businessName: "Consulting", grossReceiptsCents, businessMiles };
    return {
      code,
      conflicting: makeReturn({
        taxYear,
        state: "none",
        scheduleCBusinesses: [{ ...baseBiz, vehicleMethod: "standard_mileage", carAndTruckCents }],
      }),
      resolved: makeReturn({
        taxYear,
        state: "none",
        scheduleCBusinesses: [
          fixByActual
            ? { ...baseBiz, vehicleMethod: "actual", carAndTruckCents }
            : { ...baseBiz, vehicleMethod: "standard_mileage", carAndTruckCents: 0 },
        ],
      }),
    };
  }

  if (code === "SCHEDULE_C_SECOND_HALF_MILES_EXCEED_TOTAL") {
    const taxYear = rng.pick(SPLIT_MILEAGE_YEARS);
    const businessMiles = rng.int(500, 10_000);
    const extraMiles = rng.int(1, 5_000);
    const validSecondHalf = rng.int(0, businessMiles);
    const baseBiz = {
      id: "biz-miles",
      owner: "primary" as const,
      businessName: "Delivery",
      grossReceiptsCents: 3_000_000,
      vehicleMethod: "standard_mileage" as const,
      businessMiles,
    };
    return {
      code,
      conflicting: makeReturn({
        taxYear,
        state: "none",
        scheduleCBusinesses: [{ ...baseBiz, businessMilesSecondHalf2022: businessMiles + extraMiles }],
      }),
      resolved: makeReturn({ taxYear, state: "none", scheduleCBusinesses: [{ ...baseBiz, businessMilesSecondHalf2022: validSecondHalf }] }),
    };
  }

  if (code === "QOF_COMBINED_ADJUSTMENT_CODE_REVIEW") {
    const taxYear = rng.pick(PRE_2026_YEARS);
    const costBasisCents = rng.cents(5_000, 20_000, false);
    const gainCents = rng.cents(2_000, 15_000, false);
    const proceedsCents = costBasisCents + gainCents;
    const adjCents = -rng.cents(500, Math.floor(gainCents / 100), false);
    const combinedCode = rng.pick(COMBINED_Z_CODES);
    const baseLot = {
      id: "lot-qof-z",
      source: "1099-b" as const,
      broker: "Broker",
      description: "ACME Stock",
      term: "long" as const,
      covered: true,
      dateAcquired: `${taxYear - 2}-03-10`,
      dateSold: `${taxYear}-05-15`,
      proceedsCents,
      costBasisCents,
      washSaleDisallowedCents: 0,
      adjustmentCents: adjCents,
    };
    return {
      code,
      conflicting: makeReturn({ taxYear, state: "none", capitalLots: [{ ...baseLot, adjustmentCode: combinedCode }] }),
      resolved: makeReturn({
        taxYear,
        state: "none",
        capitalLots: [{ ...baseLot, adjustmentCode: "Z", qofEin: "12-3456789", qofInvestmentDate: `${taxYear}-07-01` }],
      }),
    };
  }

  const taxYear = rng.pick(PRE_2026_YEARS);
  const deferredCents = rng.cents(1_000, 25_000, false);
  const invalidCode = rng.pick(INVALID_QOF_CODES);
  const validCode = rng.pick(VALID_QOF_CODES);
  const makeHolding = (holdingCode: string) => ({
    qofEin: "12-3456789",
    dateAcquired: `${taxYear - 1}-06-01`,
    description: "Alpha QOF",
    code: holdingCode,
    shortTermDeferredGainCents: 0,
    longTermDeferredGainCents: deferredCents,
  });
  return {
    code,
    conflicting: makeReturn({ taxYear, state: "none", opportunityZones: { beginningHoldings: [makeHolding(invalidCode)] } }),
    resolved: makeReturn({ taxYear, state: "none", opportunityZones: { beginningHoldings: [makeHolding(validCode)] } }),
  };
}

export function assertDroppedInputScenario({ code, conflicting, resolved }: DroppedInputScenario): void {
  const policy = warningReadinessPolicy(code);
  expect(policy?.disposition, code).toBe("blocking");
  expect((policy?.manualStep ?? "").trim().length, code).toBeGreaterThan(0);

  const badRes = calculateReturn(conflicting);
  expect(badRes.invariants, code).toEqual([]);
  expect(
    badRes.warnings.map((w) => w.code),
    code,
  ).toContain(code);
  const badGate = evaluateExportGate(conflicting, badRes);
  expect(badGate.ok, code).toBe(false);
  expect(badGate.readiness.status, code).toBe("draft");
  expect(
    badGate.readiness.reasons.map((r) => r.code),
    code,
  ).toContain(code);
  if (!badGate.ok) expect(badGate.response.status, code).toBe(422);

  const bypass = evaluateExportGate({ ...conflicting, reviewedWarnings: [code] }, badRes);
  expect(bypass.ok, code).toBe(false);
  expect(bypass.readiness.status, code).toBe("draft");
  expect(
    bypass.readiness.reasons.map((r) => r.code),
    code,
  ).toContain(code);

  const goodRes = calculateReturn(resolved);
  expect(goodRes.invariants, code).toEqual([]);
  expect(
    goodRes.warnings.map((w) => w.code),
    code,
  ).not.toContain(code);
  const goodGate = evaluateExportGate(resolved, goodRes);
  expect(goodGate.ok, code).toBe(true);
  expect(goodGate.readiness.status, code).toBe("ready");
}
