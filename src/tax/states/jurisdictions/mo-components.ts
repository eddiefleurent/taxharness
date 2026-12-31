import type { EngineWarning } from "../../core/engine-warning.js";
import { d, includedSsa1099s, isPrimaryAtLeastAge, isSpouseAtLeastAge, miscOwner } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { scheduleCProfitForOwner } from "../../core/self-employment.js";
import {
  computeScheduledTaxCents,
  federalSaltCapCents,
  federalTreasuryIncomeCents,
  filerCount,
  isJointSpouseReturn,
  stateFicaDeductionCents,
  type TaxScheduleBand,
  taxSchedule,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { everyStateRefundSubtraction } from "../own-state-refund.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext } from "../types.js";

const RATES_BEFORE_TOP = [0, 20_000, 25_000, 30_000, 35_000, 40_000, 45_000];

const BRACKETS: Record<TaxYear, readonly TaxScheduleBand[]> = {
  2022: taxSchedule(
    [1_121, 2_242, 3_363, 4_484, 5_605, 6_726, 7_847, 8_968],
    [15_000, 20_000, 25_000, 30_000, 35_000, 40_000, 45_000, 50_000, 53_000],
    [0, 1_700, 3_900, 6_700, 10_100, 14_000, 18_500, 23_500, 29_100],
  ),
  2023: taxSchedule(
    [1_207, 2_414, 3_621, 4_828, 6_035, 7_242, 8_449],
    [...RATES_BEFORE_TOP, 49_500],
    [0, 0, 2_400, 5_400, 9_000, 13_200, 18_000, 23_400],
  ),
  2024: taxSchedule(
    [1_273, 2_546, 3_819, 5_092, 6_365, 7_638, 8_911],
    [...RATES_BEFORE_TOP, 48_000],
    [0, 0, 2_500, 5_700, 9_500, 14_000, 19_100, 24_800],
  ),
  2025: taxSchedule(
    [1_313, 2_626, 3_939, 5_252, 6_565, 7_878, 9_191],
    [...RATES_BEFORE_TOP, 47_000],
    [0, 0, 2_600, 5_900, 9_800, 14_400, 19_700, 25_600],
  ),
  2026: taxSchedule(
    [1_348, 2_696, 4_044, 5_392, 6_740, 8_088, 9_436],
    [...RATES_BEFORE_TOP, 47_000],
    [0, 0, 2_700, 6_100, 10_100, 14_800, 20_200, 26_300],
  ),
};

export function moBracketTaxCents(taxableIncomeCents: number, taxYear: TaxYear): number {
  return taxYear === 2022 && taxableIncomeCents < d(112) ? 0 : computeScheduledTaxCents(taxableIncomeCents, BRACKETS[taxYear]);
}

function moJointOwnerShareCents(
  amountCents: number,
  formOwner: "primary" | "spouse" | "joint" | undefined,
  owner: "primary" | "spouse",
  math: LineMath,
): number {
  const resolved = formOwner ?? "primary";
  if (resolved === owner) return amountCents;
  if (resolved !== "joint" || amountCents <= 0) return 0;
  const primaryShare = Math.min(amountCents, math.applyRationalRate(amountCents, 1n, 2n));
  return owner === "primary" ? primaryShare : sumSafeCents([amountCents, -primaryShare]);
}

export function moSpouseIncomeCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  owner: "primary" | "spouse",
): number {
  const w2 = input.w2s.filter((w) => w.owner === owner).map((w) => w.box1WagesCents);
  const se = Math.max(0, scheduleCProfitForOwner(input, owner, filerCount(input) === 2));
  const misc = input.form1099Miscs
    .filter((f) => miscOwner(f, input) === owner)
    .map((f) =>
      sumSafeCents([
        ...(f.subjectToSeTax ? [] : [f.box1RentsCents, f.box2RoyaltiesCents, f.box3OtherIncomeCents]),
        f.box6SubjectToSeTax === false ? f.box6MedicalHealthCarePaymentsCents : 0,
      ]),
    );
  const ret = input.form1099Rs
    .filter((f) => (f.owner ?? "primary") === owner)
    .map((f) => f.box2aTaxableAmountCents ?? f.box1GrossDistributionCents);
  const interest = input.form1099Ints.map((f) => moJointOwnerShareCents(f.box1InterestCents, f.owner, owner, math));
  const dividends = input.form1099Divs.map((f) =>
    moJointOwnerShareCents(Math.max(0, sumSafeCents([f.box1aOrdinaryDividendsCents, -f.usTreasuryDividendCents])), f.owner, owner, math),
  );
  const unemployment = input.form1099Gs.filter((f) => f.owner === owner).map((f) => f.box1UnemploymentCents);
  const winnings = input.formW2Gs.filter((f) => f.owner === owner).map((f) => f.box1GrossWinningsCents);
  const capGain =
    input.taxYear < 2025
      ? Math.max(0, (owner === "primary" ? federal.primaryCapitalGainLossCents : federal.spouseCapitalGainLossCents) ?? 0)
      : 0;
  const taxableSsCents = (owner === "primary" ? federal.primarySocialSecurityTaxableCents : federal.spouseSocialSecurityTaxableCents) ?? 0;
  return sumSafeCents([...w2, se, ...misc, ...ret, ...interest, ...dividends, ...unemployment, ...winnings, capGain, taxableSsCents]);
}

const MO_SS_AGI_THRESHOLD_CENTS: Record<FilingStatus, number> = { single: d(85_000), hoh: d(85_000), mfs: d(85_000), mfj: d(100_000) };

interface MoSocialSecurityExemptionResult {
  ssExemptionCents: number;
  warning?: EngineWarning;
}

function moSocialSecurityExemption(
  input: TaxReturnInput,
  federal: StateFederalContext,
  moAgiBeforeSsCents: number,
  math: LineMath,
): MoSocialSecurityExemptionResult {
  const taxableSsCents = federal.socialSecurityTaxableCents ?? 0;
  if (taxableSsCents <= 0) return { ssExemptionCents: 0 };

  const primaryQualified = isPrimaryAtLeastAge(input, 62) || isPrimaryAtLeastAge(input, 65);
  const isJoint = filerCount(input) === 2;
  const spouseQualified = isJoint && (isSpouseAtLeastAge(input, 62) || isSpouseAtLeastAge(input, 65));

  const ssa1099s = includedSsa1099s(input.ssa1099s, isJoint);
  const primaryGrossCents = Math.max(
    0,
    sumSafeCents(ssa1099s.filter((s) => (s.recipient ?? "primary") === "primary").map((s) => s.box5NetBenefitsCents)),
  );
  const spouseGrossCents = Math.max(0, sumSafeCents(ssa1099s.filter((s) => s.recipient === "spouse").map((s) => s.box5NetBenefitsCents)));
  const totalGrossCents = sumSafeCents([primaryGrossCents, spouseGrossCents]);
  const eligibleGrossCents = sumSafeCents([primaryQualified ? primaryGrossCents : 0, spouseQualified ? spouseGrossCents : 0]);
  const ineligibleGrossCents = sumSafeCents([totalGrossCents, -eligibleGrossCents]);

  const eligibleTaxableSsCents =
    totalGrossCents <= 0 || eligibleGrossCents <= 0
      ? 0
      : eligibleGrossCents === totalGrossCents
        ? taxableSsCents
        : math.applyRationalRate(taxableSsCents, BigInt(eligibleGrossCents), BigInt(totalGrossCents));

  const ssExemptionCents =
    input.taxYear >= 2024
      ? eligibleTaxableSsCents
      : Math.max(
          0,
          sumSafeCents([
            eligibleTaxableSsCents,
            -Math.max(0, sumSafeCents([moAgiBeforeSsCents, -MO_SS_AGI_THRESHOLD_CENTS[input.filingStatus]])),
          ]),
        );

  const hasOmittedRecipientMixedAge =
    isJoint && primaryQualified !== spouseQualified && ssa1099s.some((s) => s.box5NetBenefitsCents > 0 && s.recipient === undefined);

  let warning: EngineWarning | undefined;
  if (ineligibleGrossCents > 0 || hasOmittedRecipientMixedAge) {
    const attributionNote = hasOmittedRecipientMixedAge ? " Confirm SSA-1099 recipient attribution between spouses." : "";
    warning = {
      code: "MO_SOCIAL_SECURITY_AGE_OR_DISABILITY_CHECK",
      message: `Missouri exempts Social Security benefits only for recipients age 62+ or receiving Social Security disability benefits.${attributionNote}`,
    };
  }

  return { ssExemptionCents, warning };
}

function moPrivatePensionExemptionCents(input: TaxReturnInput, federal: StateFederalContext, moAgiCents: number, math: LineMath): number {
  const primaryCents = sumSafeCents([
    math.line(federal.primaryTaxableIraDistributionCents ?? 0),
    math.line(federal.primaryTaxableNonIraPensionCents ?? 0),
  ]);
  const spouseCents = isJointSpouseReturn(input)
    ? sumSafeCents([math.line(federal.spouseTaxableIraDistributionCents ?? 0), math.line(federal.spouseTaxableNonIraPensionCents ?? 0)])
    : 0;
  const cappedCents = sumSafeCents([Math.min(primaryCents, d(6_000)), Math.min(spouseCents, d(6_000))]);
  if (cappedCents <= 0) return 0;
  const thresholdCents = isJointSpouseReturn(input) ? d(32_000) : input.filingStatus === "mfs" ? d(16_000) : d(25_000);
  const excessCents = Math.max(0, sumSafeCents([moAgiCents, -(federal.socialSecurityTaxableCents ?? 0), -thresholdCents]));
  return Math.max(0, sumSafeCents([cappedCents, -excessCents]));
}

export function moItemizedDeductionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  if (!federal.usedItemizedDeduction) return 0;
  const sch = input.scheduleA;
  let netStateTaxesCents = 0;
  if (sch) {
    const stateIncomeTaxCents = math.line(sch.stateAndLocalTaxesCents);
    const salesTaxCents = math.line(sch.stateAndLocalGeneralSalesTaxCents ?? 0);
    if (stateIncomeTaxCents > 0 && salesTaxCents <= stateIncomeTaxCents) {
      const saltPaidCents = sumSafeCents([
        stateIncomeTaxCents,
        math.line(sch.realEstateTaxesCents ?? 0),
        math.line(sch.personalPropertyTaxesCents ?? 0),
      ]);
      const saltCapCents = federalSaltCapCents(input, federal.agiCents, math);
      if (saltPaidCents > saltCapCents && saltPaidCents > 0) {
        netStateTaxesCents = math.applyRationalRate(saltCapCents, BigInt(stateIncomeTaxCents), BigInt(saltPaidCents));
      } else {
        netStateTaxesCents = stateIncomeTaxCents;
      }
    }
  }
  const nonDeductibleSeTaxCents = Math.max(
    0,
    sumSafeCents([math.line(federal.seTaxCents ?? 0), -math.line(federal.deductibleHalfSeTaxCents ?? 0)]),
  );
  const totalCents = sumSafeCents([
    math.line(federal.deductionCents),
    stateFicaDeductionCents(input, math),
    Math.max(0, math.line(federal.additionalMedicareTaxCents ?? 0)),
    nonDeductibleSeTaxCents,
    -netStateTaxesCents,
  ]);
  return Math.max(0, totalCents);
}

export function moModifiedAgiComponents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const treasuryCents = federalTreasuryIncomeCents(federal, math);
  const ptetAddbackCents = ptetAddbackForStateCents(input, "MO", math);
  const muni = stateMuniInterestSummary(input, "MO", math);
  const refund = everyStateRefundSubtraction(federal, math);
  const capGainDeductionCents = input.taxYear >= 2025 ? Math.max(0, federal.combinedCapitalGainLossCents) : 0;
  const moAgiBeforeSsCents = Math.max(
    0,
    sumSafeCents([
      federal.agiCents,
      ptetAddbackCents,
      muni.outOfStateMuniInterestCents,
      -treasuryCents,
      -refund.cents,
      -capGainDeductionCents,
    ]),
  );
  const { ssExemptionCents, warning: ssWarning } = moSocialSecurityExemption(input, federal, moAgiBeforeSsCents, math);
  const privatePensionCents = moPrivatePensionExemptionCents(input, federal, moAgiBeforeSsCents, math);
  const moAgiCents = Math.max(0, sumSafeCents([moAgiBeforeSsCents, -ssExemptionCents, -privatePensionCents]));
  return {
    treasuryCents,
    refund,
    ptetAddbackCents,
    muni,
    capGainDeductionCents,
    moAgiBeforeSsCents,
    ssExemptionCents,
    ssWarning,
    privatePensionCents,
    moAgiCents,
  };
}
