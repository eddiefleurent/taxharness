import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { calculateForm4562 } from "../../src/tax/form-4562.ts";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function form4562Checks() {
  const math = makeLineMath("cents");
  const p25s = taxParamsFor(2025, "single");
  const p25mfj = taxParamsFor(2025, "mfj");
  const p25mfs = taxParamsFor(2025, "mfs");

  const baseCtx = {
    defaultScheduleCOwner: "primary",
    scheduleCNetProfitBefore179Cents: 50_000_000,
    w2WagesCents: 10_000_000,
  };

  assertEq(calculateForm4562(undefined, p25s, baseCtx, math), undefined, "f4562 undef");
  assertEq(
    calculateForm4562({ assets: [], priorYearSection179CarryforwardCents: 0, includeW2WagesInSection179Limit: true }, p25s, baseCtx, math),
    undefined,
    "f4562 empty",
  );

  const macrsAndMethods = calculateForm4562(
    {
      priorYearSection179CarryforwardCents: 0,
      includeW2WagesInSection179Limit: true,
      assets: [
        {
          description: "5yr HY 200DB",
          activity: "scheduleC",
          owner: "primary",
          costBasisCents: 1_000_000,
          businessUsePercent: 80,
          placedInServiceDate: "2025-06-15",
          recoveryPeriodYears: 5,
          bonusEligible: false,
          section179ElectedCents: 0,
          priorDepreciationCents: 0,
          priorYearSection179CarryforwardCents: 0,
        },
        {
          description: "15yr MQ 150DB",
          activity: "scheduleE",
          activityIndex: 1,
          owner: "primary",
          costBasisCents: 2_000_000,
          businessUsePercent: 100,
          placedInServiceDate: "2023-10-15",
          recoveryPeriodYears: 15,
          convention: "MQ",
          bonusEligible: false,
          section179ElectedCents: 0,
          priorDepreciationCents: 100_000,
          priorYearSection179CarryforwardCents: 0,
        },
        {
          description: "27.5yr MM SL",
          activity: "scheduleE",
          activityIndex: 1,
          owner: "primary",
          costBasisCents: 27_500_000,
          businessUsePercent: 100,
          placedInServiceDate: "2025-07-01",
          recoveryPeriodYears: 27.5,
          bonusEligible: true,
          section179ElectedCents: 500_000,
          priorDepreciationCents: 0,
          priorYearSection179CarryforwardCents: 0,
        },
        {
          description: "39yr MM SL",
          activity: "scheduleE",
          owner: "primary",
          costBasisCents: 39_000_000,
          businessUsePercent: 100,
          placedInServiceDate: "2025-01-15",
          recoveryPeriodYears: 39,
          bonusEligible: false,
          section179ElectedCents: 0,
          priorDepreciationCents: 0,
          priorYearSection179CarryforwardCents: 0,
        },
        {
          description: "Future asset",
          activity: "scheduleC",
          costBasisCents: 500_000,
          businessUsePercent: 100,
          placedInServiceDate: "2026-02-01",
          recoveryPeriodYears: 5,
          bonusEligible: true,
          section179ElectedCents: 100_000,
          priorDepreciationCents: 0,
          priorYearSection179CarryforwardCents: 0,
        },
        {
          description: "Fully depreciated 3yr",
          activity: "scheduleC",
          costBasisCents: 1_000_000,
          businessUsePercent: 100,
          placedInServiceDate: "2020-03-01",
          recoveryPeriodYears: 3,
          bonusEligible: false,
          section179ElectedCents: 0,
          priorDepreciationCents: 1_000_000,
          priorYearSection179CarryforwardCents: 0,
        },
        {
          description: "Prior year 5yr switching to SL",
          activity: "scheduleC",
          costBasisCents: 1_000_000,
          businessUsePercent: 100,
          placedInServiceDate: "2021-06-01",
          recoveryPeriodYears: 5,
          bonusEligible: false,
          section179ElectedCents: 0,
          priorDepreciationCents: 500_000,
          priorExpensingCents: 200_000,
          priorYearSection179CarryforwardCents: 0,
        },
      ],
    },
    p25s,
    baseCtx,
    math,
  );
  assertEq(macrsAndMethods?.result.assets[0]?.convention, "HY", "f4562 5yr default HY");
  assertEq(macrsAndMethods?.result.assets[0]?.method, "200DB", "f4562 5yr default 200DB");
  assertEq(macrsAndMethods?.result.assets[0]?.depreciableBasisCents, 800_000, "f4562 80% bus use");
  assertEq(macrsAndMethods?.result.assets[0]?.macrsDepreciationCents, 160_000, "f4562 5yr HY yr1 20%");
  assertEq(macrsAndMethods?.result.assets[1]?.method, "150DB", "f4562 15yr default 150DB");
  assertEq(macrsAndMethods?.result.assets[1]?.macrsDepreciationCents, 177_750, "f4562 15yr MQ yr3");
  assertEq(macrsAndMethods?.result.assets[2]?.convention, "MM", "f4562 27.5yr default MM");
  assertEq(macrsAndMethods?.result.assets[2]?.method, "SL", "f4562 27.5yr default SL");
  assertEq(macrsAndMethods?.result.assets[2]?.section179AllowedCents, 0, "f4562 real prop 179 disallowed");
  assertEq(macrsAndMethods?.result.assets[2]?.bonusDepreciationCents, 0, "f4562 real prop no bonus");
  assertEq(macrsAndMethods?.result.assets[2]?.macrsDepreciationCents, 458_333, "f4562 27.5yr Jul MM 5.5/12");
  assertEq(macrsAndMethods?.result.assets[3]?.convention, "MM", "f4562 39yr default MM");
  assertEq(macrsAndMethods?.result.assets[3]?.macrsDepreciationCents, 958_333, "f4562 39yr Jan MM 11.5/12");
  assertEq(macrsAndMethods?.result.assets[4]?.macrsDepreciationCents, 0, "f4562 future asset 0 macrs");
  assertEq(macrsAndMethods?.result.assets[5]?.macrsDepreciationCents, 0, "f4562 past recovery period 0 macrs");
  assertEq(macrsAndMethods?.result.assets[6]?.macrsBasisCents, 800_000, "f4562 priorExpensing reduces macrsBasis");
  assertEq(macrsAndMethods?.result.assets[6]?.macrsDepreciationCents, 92_160, "f4562 5yr yr5 SL switch");
  assertEq(macrsAndMethods?.result.scheduleEDepreciationByActivityCents[1], 636_083, "f4562 schedE activity 1 sum");
  assertEq(macrsAndMethods?.result.scheduleEDepreciationByActivityCents[0], 958_333, "f4562 schedE activity default 0");
  assertEq(
    macrsAndMethods?.warnings.filter((w) => w.code === "FORM_4562_SECTION_179_INELIGIBLE_ASSET").length,
    2,
    "f4562 2 ineligible 179 warnings (real prop + future)",
  );

  const mfsSplitAndPhaseout = calculateForm4562(
    {
      priorYearSection179CarryforwardCents: 100_000,
      includeW2WagesInSection179Limit: false,
      assets: [
        {
          description: "Big equip",
          activity: "scheduleC",
          costBasisCents: 450_000_000,
          businessUsePercent: 100,
          placedInServiceDate: "2025-03-01",
          recoveryPeriodYears: 7,
          bonusEligible: true,
          section179ElectedCents: 200_000_000,
          priorDepreciationCents: 0,
          priorYearSection179CarryforwardCents: 50_000,
        },
      ],
    },
    p25mfs,
    {
      defaultScheduleCOwner: "primary",
      scheduleCNetProfitBefore179Cents: 200_000_000,
      w2WagesCents: 50_000_000,
      scheduleFNetProfitCents: 10_000_000,
      activeK1BusinessIncomeCents: 5_000_000,
      k1Section179Cents: [50_000_000, 50_000_000],
    },
    math,
  );
  assertEq(mfsSplitAndPhaseout?.result.section179PhaseoutReductionCents, 50_000_000, "f4562 phaseout reduction 500k");
  assertEq(mfsSplitAndPhaseout?.result.section179ReducedDollarLimitCents, 100_000_000, "f4562 MFS 50% post-phaseout split");
  assertEq(mfsSplitAndPhaseout?.result.section179PriorCarryforwardInCents, 150_000, "f4562 prior CF top+asset");
  assertEq(mfsSplitAndPhaseout?.result.k1Section179RequestedCents, 100_000_000, "f4562 k1 requested");
  assertEq(mfsSplitAndPhaseout?.result.k1Section179DollarCapDisallowedCents, 100_000_000, "f4562 k1 disallowed");
  assertEq(mfsSplitAndPhaseout?.warnings.some((w) => w.code === "FORM_4562_SECTION_179_MFS_DEFAULT_SPLIT"), true, "f4562 mfs split warning");
  assertEq(mfsSplitAndPhaseout?.warnings.some((w) => w.code === "FORM_4562_SECTION_179_DOLLAR_LIMIT_EXCEEDED"), true, "f4562 k1 cap warning");
  assertEq(mfsSplitAndPhaseout?.warnings.some((w) => w.code === "FORM_4562_SECTION_179_CARRYFORWARD"), true, "f4562 carryforward warning");
  assertEq(mfsSplitAndPhaseout?.result.section179CarryforwardOutCents, 100_150_000, "f4562 CF out");

  const mfjSpouseAndK1 = calculateForm4562(
    {
      priorYearSection179CarryforwardCents: 20_000,
      includeW2WagesInSection179Limit: true,
      assets: [
        {
          description: "Spouse gear",
          activity: "scheduleC",
          owner: "spouse",
          costBasisCents: 1_000_000,
          businessUsePercent: 100,
          placedInServiceDate: "2025-04-01",
          acquisitionDate: "2025-03-01",
          recoveryPeriodYears: 5,
          bonusEligible: true,
          section179ElectedCents: 200_000,
          priorDepreciationCents: 0,
          priorYearSection179CarryforwardCents: 0,
        },
      ],
    },
    p25mfj,
    {
      defaultScheduleCOwner: "spouse",
      scheduleCNetProfitBefore179Cents: 1_000_000,
      w2WagesCents: 500_000,
      k1Section179Cents: [100_000],
    },
    math,
  );
  assertEq(mfjSpouseAndK1?.result.spouseScheduleCDepreciationCents, 1_020_000, "f4562 spouse schedC dep + priorCF");
  assertEq(mfjSpouseAndK1?.result.primaryScheduleCDepreciationCents, 0, "f4562 primary schedC=0");
  assertEq(mfjSpouseAndK1?.result.k1Section179AllowedCents, 100_000, "f4562 k1 allowed");
  assertEq(mfjSpouseAndK1?.result.bonusDepreciationCents, 800_000, "f4562 100% bonus on post-Jan19 2025 acq");
  assertEq(mfjSpouseAndK1?.result.totalDepreciationCents, 1_120_000, "f4562 total dep");

  const k1Only = calculateForm4562(
    undefined,
    p25s,
    {
      defaultScheduleCOwner: "primary",
      scheduleCNetProfitBefore179Cents: 0,
      w2WagesCents: 500_000,
      k1Section179Cents: [-100, 200_000],
    },
    math,
  );
  assertEq(k1Only?.result.k1Section179AllowedCents, 200_000, "f4562 k1 only clamps negative and allows 200k");

  const priorCfOnly = calculateForm4562(
    { assets: [], priorYearSection179CarryforwardCents: 100_000, includeW2WagesInSection179Limit: true },
    p25mfs,
    { defaultScheduleCOwner: "primary", scheduleCNetProfitBefore179Cents: 500_000, w2WagesCents: 0 },
    math,
  );
  assertEq(priorCfOnly?.result.section179AllowedCents, 100_000, "f4562 priorCf only allowed");
  assertEq(priorCfOnly?.warnings.some((w) => w.code === "FORM_4562_SECTION_179_MFS_DEFAULT_SPLIT"), true, "f4562 priorCf triggers MFS split warning");

  assertEq(macrsAndMethods?.result.assets[4]?.owner, "primary", "f4562 default owner primary");
  assertEq(macrsAndMethods?.result.assets[5]?.remainingBasisCents, 0, "f4562 remainingBasis clamped 0");
  assertEq(macrsAndMethods?.result.section179TotalPropertyCostCents, 800_000, "f4562 totalPropCost excludes real & future");
  assertEq(macrsAndMethods?.result.section179PhaseoutReductionCents, 0, "f4562 phaseout reduction=0");
  assertEq(macrsAndMethods?.result.k1Section179RequestedCents, undefined, "f4562 no k1 omits k1 fields");
  assertEq(mfjSpouseAndK1?.warnings.length, 0, "f4562 mfjSpouseAndK1 0 warnings");

  const mqQuartersAnd20yr = calculateForm4562(
    {
      priorYearSection179CarryforwardCents: 0,
      includeW2WagesInSection179Limit: true,
      assets: [
        { description: "Q1", activity: "scheduleC", costBasisCents: 1_000_000, businessUsePercent: 100, placedInServiceDate: "2025-03-15", recoveryPeriodYears: 5, convention: "MQ", bonusEligible: false, section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 },
        { description: "Q2", activity: "scheduleC", costBasisCents: 1_000_000, businessUsePercent: 100, placedInServiceDate: "2025-04-15", recoveryPeriodYears: 5, convention: "MQ", bonusEligible: false, section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 },
        { description: "Q3", activity: "scheduleC", costBasisCents: 1_000_000, businessUsePercent: 100, placedInServiceDate: "2025-09-15", recoveryPeriodYears: 5, convention: "MQ", bonusEligible: false, section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 },
        { description: "Q4", activity: "scheduleC", costBasisCents: 1_000_000, businessUsePercent: 100, placedInServiceDate: "2025-12-15", recoveryPeriodYears: 20, convention: "MQ", bonusEligible: false, section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 },
        { description: "3yr final yr", activity: "scheduleC", costBasisCents: 1_000_000, businessUsePercent: 100, placedInServiceDate: "2022-06-01", recoveryPeriodYears: 3, bonusEligible: false, section179ElectedCents: 0, priorDepreciationCents: 925_900, priorYearSection179CarryforwardCents: 0 },
        { description: "3yr done", activity: "scheduleC", costBasisCents: 1_000_000, businessUsePercent: 100, placedInServiceDate: "2021-06-01", recoveryPeriodYears: 3, bonusEligible: false, section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 },
        { description: "1c basis", activity: "scheduleC", costBasisCents: 1, businessUsePercent: 100, placedInServiceDate: "2025-06-01", recoveryPeriodYears: 5, bonusEligible: false, section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 },
        { activity: "scheduleC", costBasisCents: 0, businessUsePercent: 100, placedInServiceDate: "2025-06-01", recoveryPeriodYears: 39, bonusEligible: false, section179ElectedCents: 1, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 },
      ],
    },
    p25s,
    baseCtx,
    math,
  );
  assertEq(mqQuartersAnd20yr?.result.assets[0]?.macrsDepreciationCents, 350_000, "f4562 Q1 MQ 5yr");
  assertEq(mqQuartersAnd20yr?.result.assets[1]?.macrsDepreciationCents, 250_000, "f4562 Q2 MQ 5yr");
  assertEq(mqQuartersAnd20yr?.result.assets[2]?.macrsDepreciationCents, 150_000, "f4562 Q3 MQ 5yr");
  assertEq(mqQuartersAnd20yr?.result.assets[3]?.method, "150DB", "f4562 20yr default 150DB");
  assertEq(mqQuartersAnd20yr?.result.assets[3]?.macrsDepreciationCents, 9_375, "f4562 Q4 MQ 20yr");
  assertEq(mqQuartersAnd20yr?.result.assets[4]?.macrsDepreciationCents, 74_074, "f4562 3yr yr4 partial remainingUnits");
  assertEq(mqQuartersAnd20yr?.result.assets[5]?.macrsDepreciationCents, 0, "f4562 3yr yr5 converted>=recovery returns 0");
  assertEq(mqQuartersAnd20yr?.result.assets[6]?.macrsBasisCents, 1, "f4562 1c basis");
  assertEq(mqQuartersAnd20yr?.result.assets[7]?.description, undefined, "f4562 omitted description");
  assertEq(mqQuartersAnd20yr?.result.assets[7]?.activityIndex, undefined, "f4562 omitted activityIndex");
  assertEq(mqQuartersAnd20yr?.result.assets[7]?.vehicleCategory, undefined, "f4562 none vehicleCategory omitted");
  assertEq(mqQuartersAnd20yr?.result.assets[7]?.bonusRatePercent, 0, "f4562 non-bonus rate=0");
  assertEq(mqQuartersAnd20yr?.warnings.some((w) => w.code === "FORM_4562_SECTION_179_INELIGIBLE_ASSET"), true, "f4562 39yr 1c 179 ineligible");

  const mfsNo179 = calculateForm4562(
    {
      priorYearSection179CarryforwardCents: 0,
      includeW2WagesInSection179Limit: true,
      assets: [{ description: "A", activity: "scheduleC", costBasisCents: 1_000_000, businessUsePercent: 100, placedInServiceDate: "2025-06-01", recoveryPeriodYears: 5, bonusEligible: false, section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 }],
    },
    p25mfs,
    baseCtx,
    math,
  );
  assertEq(mfsNo179?.warnings.length, 0, "f4562 mfs no 179 claimed 0 warnings");

  const mfs1cAsset179 = calculateForm4562(
    {
      priorYearSection179CarryforwardCents: 0,
      includeW2WagesInSection179Limit: true,
      assets: [{ description: "A", activity: "scheduleC", costBasisCents: 1_000_000, businessUsePercent: 100, placedInServiceDate: "2025-06-01", recoveryPeriodYears: 5, bonusEligible: false, section179ElectedCents: 1, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 }],
    },
    p25mfs,
    baseCtx,
    math,
  );
  assertEq(mfs1cAsset179?.warnings.some((w) => w.code === "FORM_4562_SECTION_179_MFS_DEFAULT_SPLIT"), true, "f4562 mfs 1c asset 179 warns");

  const mfs1cK1 = calculateForm4562(undefined, p25mfs, { ...baseCtx, k1Section179Cents: [1] }, math);
  assertEq(mfs1cK1?.warnings.some((w) => w.code === "FORM_4562_SECTION_179_MFS_DEFAULT_SPLIT"), true, "f4562 mfs 1c k1 warns");
  assertEq(mfs1cK1?.result.k1Section179RequestedCents, 1, "f4562 1c k1 defined");

  const mfs1cPriorCf = calculateForm4562({ assets: [], priorYearSection179CarryforwardCents: 1, includeW2WagesInSection179Limit: true }, p25mfs, baseCtx, math);
  assertEq(mfs1cPriorCf?.warnings.some((w) => w.code === "FORM_4562_SECTION_179_MFS_DEFAULT_SPLIT"), true, "f4562 mfs 1c priorCf warns");

  const bonusUnconfirmedAndAutoAndCostSeg = calculateForm4562(
    {
      priorYearSection179CarryforwardCents: 0,
      includeW2WagesInSection179Limit: true,
      assets: [
        { description: "Auto", activity: "scheduleC", owner: "spouse", costBasisCents: 5_000_000, businessUsePercent: 100, placedInServiceDate: "2025-06-01", recoveryPeriodYears: 5, bonusEligible: true, section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0, vehicleCategory: "passenger_auto" },
        { description: "Forty", activity: "scheduleC", owner: "spouse", costBasisCents: 1_000_000, businessUsePercent: 100, placedInServiceDate: "2025-06-01", acquisitionDate: "2025-03-01", recoveryPeriodYears: 5, bonusEligible: true, bonusElection: "40_percent", section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 },
        { description: "Other", activity: "scheduleC", owner: "primary", costBasisCents: 1_000_000, businessUsePercent: 100, placedInServiceDate: "2025-06-01", acquisitionDate: "2025-03-01", recoveryPeriodYears: 5, bonusEligible: true, section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 },
        { description: "Rental", activity: "scheduleE", costBasisCents: 10_000_000, businessUsePercent: 100, placedInServiceDate: "2025-06-01", recoveryPeriodYears: 27.5, bonusEligible: false, section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0, costSegregation: { fiveYearCents: 2_000_000, sevenYearCents: 0, fifteenYearCents: 0, studyCompleted: true } },
      ],
    },
    p25s,
    { defaultScheduleCOwner: "spouse", scheduleCNetProfitBefore179Cents: 50_000_000, w2WagesCents: 0 },
    math,
  );
  assertEq(bonusUnconfirmedAndAutoAndCostSeg?.result.spouseScheduleCDepreciationCents, 0, "f4562 single ignores spouse owner");
  assertEq(bonusUnconfirmedAndAutoAndCostSeg?.result.assets[0]?.vehicleCategory, "passenger_auto", "f4562 vehicleCategory set");
  assertEq(bonusUnconfirmedAndAutoAndCostSeg?.result.assets[0]?.irc280fCapAppliedCents !== undefined, true, "f4562 irc280fCapAppliedCents set");
  assertEq(bonusUnconfirmedAndAutoAndCostSeg?.result.assets[3]?.costSegComponent !== undefined, true, "f4562 costSegComponent set");
  assertEq(bonusUnconfirmedAndAutoAndCostSeg?.warnings.some((w) => w.code === "FORM_4562_BONUS_ACQUISITION_DATE_UNCONFIRMED"), true, "f4562 bonus acq date warning");
  assertEq(bonusUnconfirmedAndAutoAndCostSeg?.warnings.some((w) => w.code === "FORM_4562_BONUS_40_PERCENT_ELECTION_INCONSISTENT"), true, "f4562 bonus 40pct inconsistent on single");

  const mfjDistinctOwnerBonus = calculateForm4562(
    {
      priorYearSection179CarryforwardCents: 0,
      includeW2WagesInSection179Limit: true,
      assets: [
        { description: "Spouse40", activity: "scheduleC", owner: "spouse", costBasisCents: 1_000_000, businessUsePercent: 100, placedInServiceDate: "2025-06-01", acquisitionDate: "2025-03-01", recoveryPeriodYears: 5, bonusEligible: true, bonusElection: "40_percent", section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 },
        { description: "Primary100", activity: "scheduleC", owner: "primary", costBasisCents: 1_000_000, businessUsePercent: 100, placedInServiceDate: "2025-06-01", acquisitionDate: "2025-03-01", recoveryPeriodYears: 5, bonusEligible: true, section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 },
      ],
    },
    p25mfj,
    baseCtx,
    math,
  );
  assertEq(mfjDistinctOwnerBonus?.warnings.some((w) => w.code === "FORM_4562_BONUS_40_PERCENT_ELECTION_INCONSISTENT"), false, "f4562 mfj distinct owners 40/100 consistent");

  assertEq(macrsAndMethods?.result.assets[0]?.description, "5yr HY 200DB", "f4562 description set");
  assertEq(macrsAndMethods?.result.assets[1]?.activityIndex, 1, "f4562 activityIndex set");
  assertEq(macrsAndMethods?.result.assets[0]?.remainingBasisCents, 640_000, "f4562 remainingBasis positive");
  assertEq(macrsAndMethods?.result.section179BusinessIncomeLimitCents, 59_747_840, "f4562 busIncLimit excludes schedE");
  assertEq(mfsSplitAndPhaseout?.result.section179BusinessIncomeLimitCents, 0, "f4562 busIncLimit clamped 0");
  const noW2Pos = calculateForm4562(
    { assets: [], priorYearSection179CarryforwardCents: 100_000, includeW2WagesInSection179Limit: false },
    p25s,
    { defaultScheduleCOwner: "primary", scheduleCNetProfitBefore179Cents: 1_000_000, w2WagesCents: 500_000 },
    math,
  );
  assertEq(noW2Pos?.result.section179BusinessIncomeLimitCents, 1_000_000, "f4562 busIncLimit includeW2=false exact");
  assertEq(mfjSpouseAndK1?.result.scheduleEDepreciationCents, 0, "f4562 schedE=0");
  assertEq("description" in (mqQuartersAnd20yr?.result.assets[7] ?? {}), false, "f4562 omits description key");
  assertEq("activityIndex" in (mqQuartersAnd20yr?.result.assets[7] ?? {}), false, "f4562 omits activityIndex key");

  const f4562FinalEdges = calculateForm4562(
    {
      priorYearSection179CarryforwardCents: 100_000,
      includeW2WagesInSection179Limit: true,
      assets: [
        { description: "Dec39", activity: "scheduleE", costBasisCents: 39_000_000, businessUsePercent: 100, placedInServiceDate: "2025-12-15", recoveryPeriodYears: 39, bonusEligible: false, section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 },
        { description: "ZeroUnrec", activity: "scheduleC", costBasisCents: 1_000, businessUsePercent: 100, placedInServiceDate: "2025-06-01", recoveryPeriodYears: 5, bonusEligible: false, section179ElectedCents: 100, priorDepreciationCents: 1_000, priorYearSection179CarryforwardCents: 0 },
        { description: "Bonus0", activity: "scheduleC", costBasisCents: 0, businessUsePercent: 100, placedInServiceDate: "2025-06-01", recoveryPeriodYears: 5, bonusEligible: true, section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 },
        { description: "PriorNoExp", activity: "scheduleC", costBasisCents: 10_000, businessUsePercent: 100, placedInServiceDate: "2024-06-01", recoveryPeriodYears: 5, bonusEligible: false, section179ElectedCents: 0, priorDepreciationCents: 2_000, priorYearSection179CarryforwardCents: 0 },
      ],
    },
    p25mfj,
    { defaultScheduleCOwner: "primary", scheduleCNetProfitBefore179Cents: 103_199, w2WagesCents: 0 },
    math,
  );
  assertEq(f4562FinalEdges?.result.assets[0]?.macrsDepreciationCents, 41_667, "f4562 Dec 39yr MM 0.5/12");
  assertEq(f4562FinalEdges?.result.assets[1]?.section179AllowedCents, 0, "f4562 zero unrecovered 179=0");
  assertEq(f4562FinalEdges?.result.assets[3]?.macrsBasisCents, 10_000, "f4562 undef priorExpensing=0");
  assertEq(f4562FinalEdges?.result.spouseScheduleCDepreciationCents, 0, "f4562 mfj primary default owner spouseSchedC=0");
  assertEq(f4562FinalEdges?.warnings.some((w) => w.code === "FORM_4562_BONUS_ACQUISITION_DATE_UNCONFIRMED"), false, "f4562 0 bonus no acq date warning");
  assertEq(f4562FinalEdges?.warnings.some((w) => w.code === "FORM_4562_SECTION_179_CARRYFORWARD"), true, "f4562 1c carryforward warns");

  const bonusOneCent = calculateForm4562(
    {
      priorYearSection179CarryforwardCents: 0,
      includeW2WagesInSection179Limit: true,
      assets: [{ description: "B1", activity: "scheduleC", costBasisCents: 1, businessUsePercent: 100, placedInServiceDate: "2025-06-01", recoveryPeriodYears: 5, bonusEligible: true, section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 }],
    },
    p25s,
    baseCtx,
    math,
  );
  assertEq(bonusOneCent?.warnings.some((w) => w.code === "FORM_4562_BONUS_ACQUISITION_DATE_UNCONFIRMED"), true, "f4562 1c bonus warns acq date");

  const fullPhaseoutAndK1Cap1c = calculateForm4562(
    {
      priorYearSection179CarryforwardCents: 0,
      includeW2WagesInSection179Limit: true,
      assets: [{ description: "Huge", activity: "scheduleC", costBasisCents: 700_000_000, businessUsePercent: 100, placedInServiceDate: "2025-06-01", recoveryPeriodYears: 5, bonusEligible: false, section179ElectedCents: 0, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 }],
    },
    p25s,
    { ...baseCtx, k1Section179Cents: [1] },
    math,
  );
  assertEq(fullPhaseoutAndK1Cap1c?.result.section179ReducedDollarLimitCents, 0, "f4562 full phaseout preSplit=0");
  assertEq(fullPhaseoutAndK1Cap1c?.warnings.some((w) => w.code === "FORM_4562_SECTION_179_DOLLAR_LIMIT_EXCEEDED"), true, "f4562 1c k1 disallowed warns");

  const twoAssets179 = calculateForm4562(
    {
      priorYearSection179CarryforwardCents: 0,
      includeW2WagesInSection179Limit: true,
      assets: [
        { description: "A1", activity: "scheduleC", costBasisCents: 150_000_000, businessUsePercent: 100, placedInServiceDate: "2025-03-01", recoveryPeriodYears: 5, bonusEligible: false, section179ElectedCents: 150_000_000, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 },
        { description: "A2", activity: "scheduleC", costBasisCents: 150_000_000, businessUsePercent: 100, placedInServiceDate: "2025-04-01", recoveryPeriodYears: 5, bonusEligible: false, section179ElectedCents: 150_000_000, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 },
      ],
    },
    p25s,
    { ...baseCtx, scheduleCNetProfitBefore179Cents: 300_000_000 },
    math,
  );
  assertEq(twoAssets179?.result.assets[1]?.section179AllowedCents, 100_000_000, "f4562 -tentative reduces remaining179DollarCap");

  const partialBonusAndPrior = calculateForm4562(
    {
      priorYearSection179CarryforwardCents: 0,
      includeW2WagesInSection179Limit: true,
      assets: [
        { description: "P40", activity: "scheduleC", costBasisCents: 1_000_000, businessUsePercent: 100, placedInServiceDate: "2025-03-01", acquisitionDate: "2025-01-10", recoveryPeriodYears: 5, bonusEligible: true, section179ElectedCents: 200_000, priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0 },
        { description: "PriorCap", activity: "scheduleC", costBasisCents: 1_000_000, businessUsePercent: 100, placedInServiceDate: "2025-03-01", acquisitionDate: "2025-01-10", recoveryPeriodYears: 3, bonusEligible: true, section179ElectedCents: 0, priorDepreciationCents: 600_000, priorYearSection179CarryforwardCents: 0 },
      ],
    },
    p25s,
    { ...baseCtx, scheduleCNetProfitBefore179Cents: 5_000_000 },
    math,
  );
  assertEq(partialBonusAndPrior?.result.assets[0]?.macrsBasisCents, 480_000, "f4562 -rawTentative179 -rawBonus macrsBasis");
  assertEq(partialBonusAndPrior?.result.assets[0]?.remainingBasisCents, 384_000, "f4562 -section179Tentative -bonus remainingBasis");
  assertEq(partialBonusAndPrior?.result.assets[1]?.bonusDepreciationCents, 160_000, "f4562 -priorDepreciation bonus");
  assertEq(partialBonusAndPrior?.result.assets[1]?.macrsDepreciationCents, 240_000, "f4562 -rawBonus unrecoveredForMacrs cap");
}
