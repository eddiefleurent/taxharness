import { d, isPrimaryAtLeastAge, isSpouseAtLeastAge, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import {
  bracketTable,
  buildCalculatedStateResult,
  computeBracketTaxCents,
  dependentCount,
  federalTreasuryIncomeCents,
  filerCount,
  isJointSpouseReturn,
  isQss,
  optionalScheduleA,
  type ProgressiveBracket,
  resolveStateDeduction,
  resolveStateScheduleAComponents,
  stateFicaDeductionCents,
  stateItemizedDeductionCents,
  stateLines,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { everyStateRefundSubtraction } from "../own-state-refund.js";
import { proratedDeductionApportionment } from "../part-year-methods.js";
import type { StateModule } from "../types.js";

const FORM_NAME = "Alabama Form 40";

const SINGLE_BRACKETS: readonly ProgressiveBracket[] = bracketTable([500, 3_000], [20_000, 40_000, 50_000]);

const JOINT_BRACKETS: readonly ProgressiveBracket[] = bracketTable([1_000, 6_000], [20_000, 40_000, 50_000]);

const DEDUCTION_PHASEOUT = {
  single: { maximum: 3_000, minimum: 2_500, start: 26_000, interval: 500, reduction: 25 },
  mfj: { maximum: 8_500, minimum: 5_000, start: 26_000, interval: 500, reduction: 175 },
  hoh: { maximum: 5_200, minimum: 2_500, start: 26_000, interval: 500, reduction: 135 },
  mfs: { maximum: 4_250, minimum: 2_500, start: 13_000, interval: 250, reduction: 88 },
};

function phasedDeductionCents(agiCents: number, status: FilingStatus): number {
  const { maximum, minimum, start, interval, reduction } = DEDUCTION_PHASEOUT[status];
  if (agiCents < d(start)) return d(maximum);
  const steps = Math.floor((agiCents - d(start)) / d(interval)) + 1;
  return Math.max(d(minimum), d(maximum) - steps * d(reduction));
}

const PERSONAL_EXEMPTION_CENTS: Record<FilingStatus, number> = { single: d(1_500), mfj: d(3_000), hoh: d(3_000), mfs: d(1_500) };

function alDependentExemptionPerDepCents(agiCents: number): number {
  if (agiCents <= d(50_000)) return d(1_000);
  if (agiCents <= d(100_000)) return d(500);
  return d(300);
}

const AL_2026_OVERTIME_CAP_CENTS = d(1_000);

function alOvertimeDeduction(
  input: TaxReturnInput,
  math: LineMath,
): { exemptionCents: number; rawOvertimeCents: number; unattributedMfjOverCap: boolean } {
  const joint = filerCount(input) === 2;
  const obbb = input.obbbDeductions;
  const primaryW2Ot = sumSafeCents(input.w2s.filter((w2) => w2.owner !== "spouse").map((w2) => w2.qualifiedOvertimeCents ?? 0));
  const spouseW2Ot = joint ? sumSafeCents(input.w2s.filter((w2) => w2.owner === "spouse").map((w2) => w2.qualifiedOvertimeCents ?? 0)) : 0;
  const hasPerSpouseObbb = obbb?.primaryQualifiedOvertimeCents !== undefined || obbb?.spouseQualifiedOvertimeCents !== undefined;
  const hasPerSpouseW2 = primaryW2Ot > 0 || spouseW2Ot > 0;
  const rawUnattributed = math.line(Math.max(0, obbb?.qualifiedOvertimeCents ?? 0));
  if (hasPerSpouseObbb || hasPerSpouseW2) {
    const primaryOt = math.line(Math.max(0, obbb?.primaryQualifiedOvertimeCents ?? primaryW2Ot));
    const spouseOt = joint ? math.line(Math.max(0, obbb?.spouseQualifiedOvertimeCents ?? spouseW2Ot)) : 0;
    const rawOvertimeCents = Math.max(rawUnattributed, sumSafeCents([primaryOt, spouseOt]));
    const exemptionCents =
      input.taxYear >= 2026
        ? sumSafeCents([Math.min(AL_2026_OVERTIME_CAP_CENTS, primaryOt), joint ? Math.min(AL_2026_OVERTIME_CAP_CENTS, spouseOt) : 0])
        : 0;
    return { exemptionCents, rawOvertimeCents, unattributedMfjOverCap: false };
  }
  const exemptionCents = input.taxYear >= 2026 ? Math.min(AL_2026_OVERTIME_CAP_CENTS, rawUnattributed) : 0;
  return {
    exemptionCents,
    rawOvertimeCents: rawUnattributed,
    unattributedMfjOverCap: input.taxYear >= 2026 && joint && rawUnattributed > AL_2026_OVERTIME_CAP_CENTS,
  };
}

const AL_PART_YEAR_DUAL_RETURN_CHECK = {
  code: "AL_PART_YEAR_DUAL_RETURN_CHECK" as const,
  message:
    "Ala. Admin. Code r. 810-3-2-.01: a part-year resident who also earned Alabama-source income while a nonresident must file Form 40 for the resident period and Form 40NR for the nonresident period; verify whether both returns are required.",
};

const AL_LOCAL_INCOME_TAX_WARNING = {
  code: "AL_LOCAL_INCOME_TAX" as const,
  message:
    "Alabama municipal occupational taxes (such as Birmingham, Bessemer, and other taxing cities) are not included. Review any applicable local return separately.",
};

export const AL_STATE_MODULE: StateModule<"AL"> = {
  code: "AL",
  calculate: (input, federal, math) => {
    const treasuryCents = federalTreasuryIncomeCents(federal, math);
    const muni = stateMuniInterestSummary(input, "AL", math);
    const { exemptionCents: overtimeExemptionCents, rawOvertimeCents, unattributedMfjOverCap } = alOvertimeDeduction(input, math);
    const seTaxCents = Math.max(0, federal.seTaxCents ?? 0);
    const warnings = [
      AL_LOCAL_INCOME_TAX_WARNING,
      ...muni.muniInterestWarnings,
      ...((input.taxYear === 2024 || input.taxYear === 2025) && rawOvertimeCents > 0
        ? [
            {
              code: "AL_OVERTIME_EXEMPTION_NOT_COMPUTED" as const,
              message:
                "Alabama's 2024–2025 full overtime wage exemption uses a different statutory base than federal qualified overtime premium; verify Form 40 overtime exemption separately.",
            },
          ]
        : []),
      ...(unattributedMfjOverCap
        ? [
            {
              code: "AL_OVERTIME_MFJ_CAP_ESTIMATE" as const,
              message:
                "Alabama Act 2026-604 caps the overtime deduction at $1,000 per taxpayer; without per-spouse overtime breakdown, the deduction is capped at $1,000.",
            },
          ]
        : []),
      ...(seTaxCents > 0
        ? [
            {
              code: "AL_SCHEDULE_A_PRIOR_YEAR_SE_TAX" as const,
              message:
                "Alabama Form 40 Schedule A line 6 deducts federal self-employment tax paid during the tax year (typically for the prior year), not current-year accrued SE tax liability.",
            },
          ]
        : []),
      ...(Math.max(0, federal.primaryTaxableNonIraPensionCents ?? 0) +
        (isJointSpouseReturn(input) ? Math.max(0, federal.spouseTaxableNonIraPensionCents ?? 0) : 0) >
      0
        ? [
            {
              code: "AL_PENSION_PLAN_TYPE_CHECK" as const,
              message:
                "Alabama Schedule RS treats this estimate's non-IRA pension income as a defined-benefit plan exempt under Ala. Code 40-18-19(a)(6); defined-contribution distributions (401(k), 403(b), profit-sharing) are taxable beyond the age-65 $6,000 exclusion. Verify the plan type before filing.",
            },
          ]
        : []),
    ];
    const nonConformityAddBacksCents = sumSafeCents([
      Math.max(0, federal.educatorExpenseDeductionCents ?? 0),
      Math.max(0, federal.studentLoanInterestDeductionCents ?? 0),
      Math.max(0, federal.deductibleHalfSeTaxCents ?? 0),
    ]);
    const capLossLimitCents = taxParamsFor(input.taxYear, input.filingStatus).federal.capitalLossDeductionLimitCents;
    const excessCapitalLossCents =
      federal.combinedCapitalGainLossCents < -capLossLimitCents
        ? sumSafeCents([-federal.combinedCapitalGainLossCents, -capLossLimitCents])
        : 0;
    const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
    const jointSpouse = isJointSpouseReturn(input);
    const primaryNonIraPensionCents = Math.max(0, federal.primaryTaxableNonIraPensionCents ?? 0);
    const spouseNonIraPensionCents = jointSpouse ? Math.max(0, federal.spouseTaxableNonIraPensionCents ?? 0) : 0;
    const primaryIraExclusionCents =
      input.taxYear >= 2023 && isPrimaryAtLeastAge(input, 65)
        ? Math.min(d(6_000), Math.max(0, federal.primaryTaxableIraDistributionCents ?? 0))
        : 0;
    const spouseIraExclusionCents =
      input.taxYear >= 2023 && jointSpouse && isSpouseAtLeastAge(input, 65)
        ? Math.min(d(6_000), Math.max(0, federal.spouseTaxableIraDistributionCents ?? 0))
        : 0;
    const retirementExclusionCents = sumSafeCents([
      primaryNonIraPensionCents,
      spouseNonIraPensionCents,
      primaryIraExclusionCents,
      spouseIraExclusionCents,
    ]);
    const refund = everyStateRefundSubtraction(federal, math);
    const agiCents = Math.max(
      0,
      sumSafeCents([
        federal.agiCents,
        muni.outOfStateMuniInterestCents,
        nonConformityAddBacksCents,
        -treasuryCents,
        -refund.cents,
        -ssSubtractionCents,
        -retirementExclusionCents,
        -overtimeExemptionCents,
        -excessCapitalLossCents,
      ]),
    );
    const alStatus = isQss(input) ? "hoh" : input.filingStatus;
    const standardDeductionCents = phasedDeductionCents(agiCents, alStatus);
    const scheduleAComponents = resolveStateScheduleAComponents(input, federal.agiCents, math, federal);
    const alLtcLine26Cents = scheduleAComponents?.ltcQualifiedEnteredCents ?? 0;
    const casualtyLossCents = sumSafeCents([
      scheduleAComponents?.qualifiedDisasterLossCents ?? 0,
      Math.max(
        0,
        sumSafeCents([scheduleAComponents?.casualtyLossBeforeFloorCents ?? 0, -math.applyRationalRate(Math.max(0, agiCents), 1n, 10n)]),
      ),
    ]);
    const itemizedDeductionCents = sumSafeCents([
      casualtyLossCents,
      stateFicaDeductionCents(input, math),
      Math.max(0, federal.additionalMedicareTaxCents ?? 0),
      alLtcLine26Cents,
      optionalScheduleA(input, federal)
        ? stateItemizedDeductionCents(input, agiCents, {
            federal,
            math,
            medicalFloorPercent: 4,
            includeLtcInMedical: false,
            includeOtherTaxes: false,
            mortgageUseBeforeMcc: true,
          })
        : 0,
    ]);
    const { deductionCents, usedItemized: usesItemized } = resolveStateDeduction(input, standardDeductionCents, itemizedDeductionCents);
    const alOtherTaxesCents = scheduleAComponents?.otherTaxesCents ?? 0;
    if (
      alOtherTaxesCents > 0 &&
      resolveStateDeduction(input, standardDeductionCents, sumSafeCents([itemizedDeductionCents, alOtherTaxesCents])).deductionCents !==
        deductionCents
    ) {
      warnings.push({
        code: "AL_OTHER_TAXES_REVIEW",
        message:
          "Alabama Form 40 Schedule A line 8 disallows foreign income taxes and allows only enumerated taxes; scheduleA.otherTaxesCents was excluded pending confirmation of tax type.",
      });
    }
    const personalExemptionCents = PERSONAL_EXEMPTION_CENTS[alStatus];
    const dependentExemptionCents = dependentCount(input) * alDependentExemptionPerDepCents(agiCents);
    const exemptionCents = sumSafeCents([personalExemptionCents, dependentExemptionCents]);
    const federalTaxDeductionCents = Math.max(
      0,
      sumSafeCents([
        federal.federalIncomeTaxAfterCreditsCents,
        federal.federalNetInvestmentIncomeTaxCents,
        -(federal.earnedIncomeCreditCents ?? 0),
        -(federal.additionalChildTaxCreditCents ?? 0),
        -(federal.educationRefundableCreditCents ?? 0),
        -(federal.adoptionRefundableCreditCents ?? 0),
        -(federal.netPremiumTaxCreditCents ?? 0),
      ]),
    );
    const taxableIncomeCents = Math.max(0, sumSafeCents([agiCents, -deductionCents, -exemptionCents, -federalTaxDeductionCents]));
    const brackets = alStatus === "mfj" ? JOINT_BRACKETS : SINGLE_BRACKETS;
    const taxCents = computeBracketTaxCents(taxableIncomeCents, brackets, input.roundingMode);
    const resident = buildCalculatedStateResult(input, math, {
      code: "AL",
      formName: FORM_NAME,
      taxableIncomeCents,
      totalTaxCents: taxCents,
      ...(warnings.length > 0 && { warnings }),
      lines: [
        { line: "1", label: "Federal AGI", amountCents: federal.agiCents },
        ...(muni.outOfStateMuniInterestCents > 0
          ? [
              {
                line: "MUNI-ADD",
                label: "Alabama taxable out-of-state municipal bond interest",
                amountCents: muni.outOfStateMuniInterestCents,
              },
            ]
          : []),
        { line: "2", label: "US Treasury interest/dividends subtraction", amountCents: treasuryCents },
        ...stateLines(refund.rows),
        ...(retirementExclusionCents > 0
          ? [
              {
                line: "2b",
                label: "Alabama defined-benefit pension and age-65 retirement exclusion (Schedule RS)",
                amountCents: retirementExclusionCents,
              },
            ]
          : []),
        {
          line: "3",
          label: usesItemized ? "Alabama Schedule A itemized deductions" : "Alabama standard deduction",
          amountCents: deductionCents,
        },
        { line: "4", label: "Alabama personal exemption", amountCents: exemptionCents },
        { line: "5", label: "Federal income tax paid deduction", amountCents: federalTaxDeductionCents },
        { line: "6", label: "Alabama taxable income", amountCents: taxableIncomeCents },
        { line: "7", label: "Alabama income tax", amountCents: taxCents },
        { line: "10", label: "Alabama AGI", amountCents: agiCents },
      ],
      stateNamedPaymentLines: { withholding: "12", refund: "15", owed: "14" },
    });
    const alPlan = (part: boolean) =>
      proratedDeductionApportionment(
        {
          code: "AL",
          formName: part ? "Form 40 (Part-Year)" : "Form 40NR",
          totalIncomeCents: agiCents,
          unproratedDeductionCents: part ? (usesItemized ? exemptionCents : sumSafeCents([standardDeductionCents, exemptionCents])) : 0,
          deductionCents: part
            ? usesItemized
              ? sumSafeCents([itemizedDeductionCents, federalTaxDeductionCents])
              : federalTaxDeductionCents
            : sumSafeCents([deductionCents, exemptionCents, federalTaxDeductionCents]),
          taxBeforeCredits: (cents) => computeBracketTaxCents(cents, brackets, input.roundingMode),
          credits: { nonrefundableCents: 0, refundableCents: 0 },
          partYearWarnings: [AL_PART_YEAR_DUAL_RETURN_CHECK],
          lines: { income: "AL Income", deduction: "Deductions", taxable: "Taxable", tax: "Tax" },
        },
        math,
      );
    const partYear = alPlan(true);
    const nonresident = alPlan(false);
    return {
      ...resident,
      apportionment: {
        ...nonresident,
        calculate: (entry, ratio) => (entry.residency === "part_year" ? partYear : nonresident).calculate(entry, ratio),
      },
    };
  },
};
