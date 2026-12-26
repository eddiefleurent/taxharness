import { EIC_FILING_STATUS_RULES, EIC_YEAR_PARAMS } from "../../src/tax/core/eic-params.ts";
import { calculateForm8863 } from "../../src/tax/core/form-8863.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateSocialSecurityBenefits } from "../../src/tax/core/social-security.ts";
import { calculateForm7203 } from "../../src/tax/form-7203.ts";
import { calculateForm8396CurrentYear, finalizeForm8396Credit } from "../../src/tax/form-8396.ts";
import { allocateCentsByBigIntWeights } from "../../src/tax/qbi-shared-deductions.ts";
import { calculateScheduleR } from "../../src/tax/schedule-r.ts";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function eicParamsChecks() {
  assertEq(EIC_FILING_STATUS_RULES.single.jointThresholds, false, "eic single jointThresholds");
  assertEq(EIC_FILING_STATUS_RULES.hoh.jointThresholds, false, "eic hoh jointThresholds");
  assertEq(EIC_FILING_STATUS_RULES.mfj.jointThresholds, true, "eic mfj jointThresholds");
  assertEq(EIC_FILING_STATUS_RULES.mfs.jointThresholds, false, "eic mfs jointThresholds");

  const earnedByYear = [
    [2023, [784_000, 1_175_000, 1_651_000, 1_651_000]],
    [2024, [826_000, 1_239_000, 1_740_000, 1_740_000]],
    [2026, [868_000, 1_302_000, 1_829_000, 1_829_000]],
  ];
  for (const [year, expected] of earnedByYear) {
    const got = EIC_YEAR_PARAMS[year].earnedIncomeAmountCents;
    for (let i = 0; i < 4; i++) {
      assertEq(got[i], expected[i], `eic ${year} earnedIncomeAmountCents[${i}]`);
    }
  }
}

function socialSecurityChecks() {
  const math = makeLineMath("cents");
  const ssa = (filingStatus, magi, box5, mfsLivedApartAllYear) =>
    calculateSocialSecurityBenefits(
      {
        taxYear: 2025,
        filingStatus,
        qualifyingSurvivingSpouse: false,
        mfsLivedApartAllYear,
        ssa1099s: [{ id: "s1", recipient: "primary", box5NetBenefitsCents: box5, box6FederalTaxWithheldCents: 0 }],
      },
      magi,
      0,
      math,
    );

  assertEq(ssa("single", 2_400_004, 2_000_000).taxableCents, 450_003, "ssa single adjustedBase boundary");
  assertEq(ssa("hoh", 1_500_001, 2_000_000).taxableCents, 1, "ssa hoh base boundary");
  assertEq(ssa("hoh", 2_400_004, 2_000_000).taxableCents, 450_003, "ssa hoh adjustedBase boundary");
  assertEq(ssa("hoh", 1_000_000, 2_000_000, true).warnings.length, 0, "ssa hoh isMfs false");
  assertEq(ssa("hoh", 1_000_000, 2_000_000, undefined).warnings.length, 0, "ssa hoh no mfs warning");
  assertEq(ssa("mfj", 3_400_004, 2_000_000).taxableCents, 600_003, "ssa mfj adjustedBase boundary");
  assertEq(ssa("mfj", 1_000_000, 2_000_000, undefined).warnings.length, 0, "ssa mfj no mfs warning");
  assertEq(ssa("mfs", 0, 8, false).taxableCents, 3, "ssa mfs base/adjustedBase 0 boundary");
  assertEq(ssa("mfs", 1_500_001, 2_000_000, true).taxableCents, 1, "ssa mfs livedApart base boundary");
  assertEq(ssa("mfs", 2_400_004, 2_000_000, true).taxableCents, 450_003, "ssa mfs livedApart adjustedBase boundary");
}

function form7203Checks() {
  const res = calculateForm7203({
    id: "sc1",
    entityName: "Acme S",
    beginningStockBasisCents: 1_000_000,
    capitalContributionsCents: 0,
    increases: {},
    distributionsCents: 0,
    nondeductibleExpensesCents: 3_000_000,
    nondeductibleCarryoverCents: 0,
    businessCreditBasisReductionCents: 0,
    oilGasDepletionCents: 0,
    otherDecreasesCents: 0,
    electLossesBeforeNondeductible: true,
    losses: { ordinary: { currentCents: 500_000, carryoverCents: 0 } },
    loans: [
      {
        id: "l1",
        kind: "open_account",
        beginningBalanceCents: 2_500_001,
        additionalLoansCents: 0,
        repaymentCents: 0,
        beginningDebtBasisCents: 2_500_000,
        heldOverOneYear: false,
      },
    ],
  });
  assertEq(res.nondeductibleCarryoverOutCents, 0, "f7203 elect nondeductibleCarryoverOutCents");
  assertEq(res.loans[0]?.line31EndingDebtBasisCents, 500_000, "f7203 elect loan line31EndingDebtBasisCents");
  assertEq(res.warnings.some((w) => w.code === "FORM_7203_OPEN_ACCOUNT_AS_NOTE"), true, "f7203 open account > 25k");
}

function form8863And8396AndScheduleRChecks() {
  const math = makeLineMath("cents");
  const p25 = taxParamsFor(2025, "single");
  const edu = calculateForm8863(
    {
      students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: 500_000, meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: false,
    },
    p25,
    5_000_000,
    1_000_000,
    math,
  );
  assertEq(edu.result.tentativeAotcCents, 250_000, "f8863 AOTC second tier cap 200k");

  const f8396In = {
    mortgageInterestPaidCents: 1_000_000,
    certificateCreditRatePercent: 25,
    ownershipSharePercent: 50,
    carryforwardFromThreeYearsAgoCents: 10_000,
    carryforwardFromTwoYearsAgoCents: 20_000,
    carryforwardFromOneYearAgoCents: 30_000,
  };
  const f8396Full = calculateForm8396CurrentYear({ ...f8396In, ownershipSharePercent: 100 }, p25, math);
  assertEq(f8396Full?.highRateCapCents, 200_000, "f8396 ownershipShare 100% of 200k");
  const f8396Cur = calculateForm8396CurrentYear(f8396In, p25, math);
  assertEq(f8396Cur?.highRateCapCents, 100_000, "f8396 ownershipShare half of 200k");
  const f8396Fin = finalizeForm8396Credit(f8396In, f8396Cur, 140_000, math);
  assertEq(f8396Fin?.result.carryforwardOutFromOneYearAgoCents, 20_000, "f8396 carryforwardOutFromOneYearAgoCents");

  const sr64 = calculateScheduleR(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      primaryAge: 64,
      scheduleR: { primaryDisabled: false, spouseDisabled: false, nontaxablePensionAndDisabilityCents: 0 },
    }),
    p25,
    math,
    { agiCents: 500_000, nontaxableSocialSecurityCents: 0, taxLimitCents: 100_000 },
  );
  assertEq(sr64, undefined, "scheduleR age 64 not elderly");
}

function qbiChecks() {
  const defaultUnit = allocateCentsByBigIntWeights(2, [1, 1]);
  assertEq(defaultUnit[0], 1, "qbi allocateCentsByBigIntWeights default unitCents=1");
  assertEq(defaultUnit[1], 1, "qbi allocateCentsByBigIntWeights default unitCents=1 [1]");
}

export function runAstMutationChecks10() {
  eicParamsChecks();
  socialSecurityChecks();
  form7203Checks();
  form8863And8396AndScheduleRChecks();
  qbiChecks();
}
