import { d, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { mulRateHalfUp, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import type { StateFederalScheduleAContext } from "../../core/state-types.js";
import { pre2018MortgageInterestDetail, resolveStateScheduleAComponents, stateItemizedDeductionCents } from "../brackets.js";
import { pre2018CasualtyLosses, withScheduleAForLosses } from "../casualty-loss.js";
import { cappedCharitableDeductionCents } from "../itemized-deductions.js";
import type { StateFederalContext } from "../types.js";

const NY_ITEMIZED_PHASE_START: Record<FilingStatus, number> = { single: d(100_000), mfs: d(100_000), hoh: d(150_000), mfj: d(200_000) };
const PHASE_RANGE_CENTS = d(50_000);
const OVERALL_LIMIT_THRESHOLD_DOLLARS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { mfj: 349_000, hoh: 319_950, single: 290_850, mfs: 174_500 },
  2023: { mfj: 375_850, hoh: 344_500, single: 313_200, mfs: 187_900 },
  2024: { mfj: 396_250, hoh: 363_250, single: 330_200, mfs: 198_100 },
  2025: { mfj: 408_850, hoh: 374_800, single: 340_700, mfs: 204_400 },
  2026: { mfj: 419_700, hoh: 384_750, single: 349_750, mfs: 209_850 },
};

interface NyDeductionParts {
  allowedOutsideStateTaxCents: number;
  exemptFromLimitCents: number;
  stateIncomeTaxCents: number;
  longTermCareCents: number;
}

function overallLimitedCents(input: TaxReturnInput, federalAgiCents: number, parts: NyDeductionParts, math: LineMath): number {
  const totalCents = sumSafeCents([parts.allowedOutsideStateTaxCents, parts.stateIncomeTaxCents]);
  const reducibleCents = Math.max(0, sumSafeCents([totalCents, -parts.exemptFromLimitCents]));
  const thresholdCents = d(OVERALL_LIMIT_THRESHOLD_DOLLARS[input.taxYear][input.filingStatus]);
  const excessCents = Math.max(0, sumSafeCents([federalAgiCents, -thresholdCents]));
  const cutCents = Math.min(math.applyRationalRate(reducibleCents, 80n, 100n), math.applyRationalRate(excessCents, 3n, 100n));
  const cutTenThousandths = cutCents > 0 ? mulRateHalfUp(cutCents, 10_000, reducibleCents) : 0;
  const stateTaxAlreadyCutCents = math.applyRationalRate(parts.stateIncomeTaxCents, BigInt(cutTenThousandths), 10_000n);
  return Math.max(0, sumSafeCents([totalCents, -cutCents, -parts.stateIncomeTaxCents, stateTaxAlreadyCutCents, -parts.longTermCareCents]));
}

function highIncomeAdjustedCents(
  line45Cents: number,
  charityCents: number,
  agiCents: number,
  status: FilingStatus,
  math: LineMath,
): number {
  const startCents = NY_ITEMIZED_PHASE_START[status];
  if (agiCents <= startCents) return line45Cents;
  if (agiCents > d(10_000_000)) return Math.min(line45Cents, math.applyRationalRate(charityCents, 25n, 100n));
  if (agiCents > d(1_000_000)) return Math.min(line45Cents, math.applyRationalRate(charityCents, 50n, 100n));
  if (agiCents > d(525_000)) return sumSafeCents([line45Cents, -math.applyRationalRate(line45Cents, 50n, 100n)]);
  const secondPhase = agiCents > d(475_000);
  const overCents = sumSafeCents([agiCents, secondPhase ? -d(475_000) : -startCents]);
  const fraction = mulRateHalfUp(Math.min(PHASE_RANGE_CENTS, overCents), 10_000, PHASE_RANGE_CENTS);
  const quarterCents = math.applyRationalRate(line45Cents, 25n, 100n);
  const phasedCents = math.applyRationalRate(quarterCents, BigInt(fraction), 10_000n);
  return sumSafeCents([line45Cents, -phasedCents, secondPhase ? -quarterCents : 0]);
}

function longTermCareCents(federal: StateFederalContext, components: StateFederalScheduleAContext, math: LineMath): number {
  if (federal.usedItemizedDeduction !== true || components.grossMedicalCents <= 0) return 0;
  const share = mulRateHalfUp(components.ltcAllowedCents, 10_000, components.grossMedicalCents);
  return math.applyRationalRate(components.medicalDeductibleCents, BigInt(share), 10_000n);
}

export function nyItemizedDeductionDetail(entered: TaxReturnInput, federal: StateFederalContext, agiCents: number, math: LineMath) {
  const lossCents = pre2018CasualtyLosses(entered, federal, federal.agiCents, math).totalCents;
  const input = withScheduleAForLosses(entered, lossCents);
  const components = resolveStateScheduleAComponents(input, federal.agiCents, math, federal);
  if (!components) return { itemizedCents: 0, uncappedItemizedCents: 0, hasUnverifiedPre1987Debt: false };
  const shared = { federal, math, medicalFloorPercent: 10, gamblingMode: "uncapped90", charitableMode: "noFloor" } as const;
  const allowedOutsideStateTaxCents = sumSafeCents([
    stateItemizedDeductionCents(input, federal.agiCents, { ...shared, mortgageMode: "pre2018" }),
    lossCents,
  ]);
  const exemptFromLimitCents = sumSafeCents([
    stateItemizedDeductionCents(input, federal.agiCents, {
      ...shared,
      mortgageCapCents: 0,
      includeRealEstateTaxes: false,
      includeOtherTaxes: false,
      includeCharitable: false,
      includeOtherItemized: false,
    }),
    lossCents,
  ]);
  const charityCents = input.scheduleA
    ? cappedCharitableDeductionCents(
        input.scheduleA,
        federal.agiCents,
        0,
        taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse),
        math,
      ).charitableDeductibleCents
    : Math.max(0, federal.charitableDeductionCents ?? components.charitableDeductibleCents);
  const mortgageDetail = pre2018MortgageInterestDetail(input, components, math, true);
  const parts: NyDeductionParts = {
    allowedOutsideStateTaxCents,
    exemptFromLimitCents,
    stateIncomeTaxCents: math.line(
      Math.max(input.scheduleA?.stateAndLocalTaxesCents ?? 0, input.scheduleA?.stateAndLocalGeneralSalesTaxCents ?? 0),
    ),
    longTermCareCents: longTermCareCents(federal, components, math),
  };
  const deductionFor = (values: NyDeductionParts) =>
    highIncomeAdjustedCents(overallLimitedCents(input, federal.agiCents, values, math), charityCents, agiCents, input.filingStatus, math);
  return {
    itemizedCents: deductionFor(parts),
    uncappedItemizedCents: deductionFor({
      ...parts,
      allowedOutsideStateTaxCents: sumSafeCents([allowedOutsideStateTaxCents, mortgageDetail.uncappedCents, -mortgageDetail.allowedCents]),
    }),
    hasUnverifiedPre1987Debt: mortgageDetail.hasUnverifiedPre1987Debt,
  };
}
