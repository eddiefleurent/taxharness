import { d } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxYear } from "../../core/schemas.js";
import { roundStateRatio } from "../apportionment-ratio.js";
import {
  buildCalculatedStateResult,
  communityPropertyMfsStateLines,
  computeProgressiveTaxCents,
  exemptionCount,
  federalObligationCents,
  federalSaltCapCents,
  federalStandardDeductionCents,
  isJointSpouseReturn,
  itemizableScheduleA,
  qualifyingChildUnder17Count,
  seniorCount,
  splitRefundableCredits,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { excludedDependentCareBenefitsCents } from "../dependent-care-benefits.js";
import { daysInTaxYear, isIdahoPartYearMonthsEstimated, resolveIdahoPartYearMonths, resolvePartYearResidentDays } from "../move-dates.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { everyStateRefundSubtraction } from "../own-state-refund.js";
import { provisional2026WarningsIf } from "../provisional-params.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { PostOstcAdjustmentParams, PostOstcAdjustmentResult, StateModule } from "../types.js";

interface IdahoSchedule {
  singleBounds: readonly number[];
  jointBounds: readonly number[];
  rates: readonly number[];
  groceryCreditPerPersonCents: number;
  grocerySeniorBonusCents: number;
}

const ID_CHILD_TAX_CREDIT_CENTS = d(205);
const ID_PERMANENT_BUILDING_FUND_CENTS = d(10);

const ID_2025_SCHEDULE: IdahoSchedule = {
  singleBounds: [4_811],
  jointBounds: [9_622],
  rates: [0, 53_000],
  groceryCreditPerPersonCents: d(155),
  grocerySeniorBonusCents: 0,
};
const ID_SCHEDULES: Record<TaxYear, IdahoSchedule> = {
  2022: {
    singleBounds: [1_662, 4_987, 8_311],
    jointBounds: [3_324, 9_974, 16_622],
    rates: [10_000, 30_000, 45_000, 60_000],
    groceryCreditPerPersonCents: d(100),
    grocerySeniorBonusCents: d(20),
  },
  2023: {
    singleBounds: [4_489],
    jointBounds: [8_978],
    rates: [0, 58_000],
    groceryCreditPerPersonCents: d(120),
    grocerySeniorBonusCents: d(20),
  },
  2024: {
    singleBounds: [4_673],
    jointBounds: [9_346],
    rates: [0, 56_950],
    groceryCreditPerPersonCents: d(120),
    grocerySeniorBonusCents: d(20),
  },
  2025: ID_2025_SCHEDULE,
  2026: {
    singleBounds: [4_938],
    jointBounds: [9_876],
    rates: [0, 53_000],
    groceryCreditPerPersonCents: d(155),
    grocerySeniorBonusCents: 0,
  },
};

const ID_CARE_MFS_REQUIRES_EXCEPTION: Record<FilingStatus, boolean> = { single: false, mfj: false, hoh: false, mfs: true };

const ID_CARE_DEDUCTION_CAP_CENTS = d(12_000);

function reorderCreditsAfterOtherStateCredit(params: PostOstcAdjustmentParams): PostOstcAdjustmentResult {
  const { residency, state, statutory, otherStateTaxCreditCents, ostcEligibleTaxCents } = params;
  const partYear = residency === "part_year";
  const source = partYear ? statutory : state;
  const childCreditCents = source?.lines.find((row) => row.line === "4a")?.amountCents ?? 0;
  const roomCents = Math.max(0, sumSafeCents([ostcEligibleTaxCents, -otherStateTaxCreditCents]));
  const groceryCreditCents =
    partYear && params.input.taxYear >= 2025 ? (source?.lines.find((row) => row.line === "4b")?.amountCents ?? 0) : 0;
  const remainingGroceryCents = Math.min(groceryCreditCents, roomCents);
  const remainingChildCents = Math.min(childCreditCents, sumSafeCents([roomCents, -remainingGroceryCents]));
  const displacedCents = sumSafeCents([childCreditCents, -remainingChildCents, groceryCreditCents, -remainingGroceryCents]);
  if (!source || displacedCents === 0) return { deltaCents: 0 };
  const lines = source.lines.map((row) => {
    if (row.line === "4a") return { ...row, amountCents: remainingChildCents };
    if (groceryCreditCents > 0 && row.line === "4b") return { ...row, amountCents: remainingGroceryCents };
    if (row.line !== "5") return row;
    const netCents = sumSafeCents([row.amountCents, -(source.refundableCreditsCents ?? 0), displacedCents]);
    return { ...row, amountCents: Math.max(0, netCents) };
  });
  return { ...(partYear ? { statutoryLines: lines } : { lines }), deltaCents: -displacedCents };
}

export const ID_STATE_MODULE: StateModule<"ID"> = {
  code: "ID",
  adjustAfterOtherStateCredit: reorderCreditsAfterOtherStateCredit,
  calculate: (input, federal, math) => {
    const careQualifyingPersons = input.dependentCareQualifyingPersons ?? qualifyingChildUnder17Count(input);
    const careEligible = !ID_CARE_MFS_REQUIRES_EXCEPTION[input.filingStatus] || input.dependentCareMfsException;
    const careEarnedLimitCents = federal.form2441EarnedIncomeLimitCents ?? input.dependentCareExpensesCents;
    const careExcludedCents = excludedDependentCareBenefitsCents(
      input,
      federal,
      input.dependentCareExpensesCents,
      careEarnedLimitCents,
      math,
    );
    const careNetExpensesCents = Math.max(0, sumSafeCents([input.dependentCareExpensesCents, -careExcludedCents]));
    const careReducedCapCents = Math.max(0, sumSafeCents([ID_CARE_DEDUCTION_CAP_CENTS, -careExcludedCents]));
    const careDeductionCents =
      careEligible && careNetExpensesCents > 0 && careReducedCapCents > 0 && careQualifyingPersons > 0
        ? Math.min(careNetExpensesCents, careEarnedLimitCents, careReducedCapCents)
        : 0;
    const obbbSubtractionCents =
      input.taxYear >= 2025
        ? (federal.obbbTotalDeductionCents ??
          sumSafeCents([federal.tipDeductionCents ?? 0, federal.overtimeDeductionCents ?? 0, federal.seniorDeductionCents ?? 0]))
        : 0;
    const federalStandardCents = federalStandardDeductionCents(input, federal);
    const sch = input.scheduleA;
    const saltAddbackCents = (() => {
      if (!sch) return 0;
      const line5aCents = Math.max(math.line(sch.stateAndLocalTaxesCents), math.line(sch.stateAndLocalGeneralSalesTaxCents ?? 0));
      const realEstateCents = math.line(sch.realEstateTaxesCents ?? 0);
      const personalPropertyCents = math.line(sch.personalPropertyTaxesCents ?? 0);
      const totalSaltCents = sumSafeCents([line5aCents, realEstateCents, personalPropertyCents]);
      const thresholdCents = federalSaltCapCents(input, federal.agiCents, math);
      if (totalSaltCents > thresholdCents) {
        return Math.max(0, sumSafeCents([thresholdCents, -realEstateCents, -personalPropertyCents]));
      }
      return line5aCents;
    })();
    const idItemizedCents =
      federal.usedItemizedDeduction && itemizableScheduleA(input, federal)
        ? Math.max(0, sumSafeCents([federal.deductionCents, -saltAddbackCents]))
        : 0;
    const mandatoryItemized = input.filingStatus === "mfs" && input.spouseItemizes === true;
    const idDeductionCents = mandatoryItemized ? idItemizedCents : Math.max(federalStandardCents, idItemizedCents);
    const refund = everyStateRefundSubtraction(federal, math);
    const incomeSubtractionsCents = sumSafeCents([
      refund.cents,
      federalObligationCents(input, federal.usTreasuryDividendCents, math),
      federal.socialSecurityTaxableCents ?? 0,
      careDeductionCents,
    ]);
    const subtraction = math.line(
      sumSafeCents([incomeSubtractionsCents, idDeductionCents, federal.qbiDeductionCents, obbbSubtractionCents]),
    );
    const ptetAddbackCents = ptetAddbackForStateCents(input, "ID", math);
    const muni = stateMuniInterestSummary(input, "ID", math);
    const idIncomeCents = sumSafeCents([federal.agiCents, ptetAddbackCents, muni.outOfStateMuniInterestCents]);
    const taxableIncomeCents = taxableAfter(idIncomeCents, subtraction);
    const adjustedIncomeCents = taxableAfter(idIncomeCents, math.line(incomeSubtractionsCents));
    const schedule = ID_SCHEDULES[input.taxYear];
    const jointBracket = input.filingStatus === "mfj" || input.filingStatus === "hoh";
    const taxBeforeCreditsCents = computeProgressiveTaxCents(
      taxableIncomeCents,
      jointBracket ? schedule.jointBounds : schedule.singleBounds,
      schedule.rates,
      input.roundingMode,
    );
    const childTaxCreditCents = input.taxYear <= 2025 ? qualifyingChildUnder17Count(input) * ID_CHILD_TAX_CREDIT_CENTS : 0;
    const taxAfterCtcCents = Math.max(0, sumSafeCents([taxBeforeCreditsCents, -childTaxCreditCents]));
    const requiredToFile = taxableIncomeCents > 0 || federal.agiCents > federalStandardDeductionCents(input, federal);
    const blindPbfWaived = input.primaryBlind === true || (isJointSpouseReturn(input) && input.spouseBlind === true);
    const pbfTaxCents = requiredToFile && !blindPbfWaived ? ID_PERMANENT_BUILDING_FUND_CENTS : 0;
    const taxBeforeGroceryCents = sumSafeCents([taxAfterCtcCents, pbfTaxCents]);
    const groceryCreditCents = sumSafeCents([
      exemptionCount(input) * schedule.groceryCreditPerPersonCents,
      seniorCount(input) * schedule.grocerySeniorBonusCents,
    ]);
    const { totalTaxCents, refundableCreditsCents, absorbedRefundableCreditsCents } = splitRefundableCredits(
      taxBeforeGroceryCents,
      groceryCreditCents,
    );
    const additionRows = [
      ...(ptetAddbackCents > 0 ? [["PTET-ADD", "Idaho PTET federal deduction add-back", ptetAddbackCents] as const] : []),
      ...(muni.outOfStateMuniInterestCents > 0
        ? [["MUNI-ADD", "Idaho taxable out-of-state municipal bond interest", muni.outOfStateMuniInterestCents] as const]
        : []),
    ];
    const resident = buildCalculatedStateResult(input, math, {
      code: "ID",
      formName: "Form 40",
      federal,
      taxableIncomeCents,
      totalTaxCents,
      ostcEligibleTaxCents: taxBeforeCreditsCents,
      refundableCreditsCents,
      absorbedRefundableCreditsCents,
      warnings: [
        ...provisional2026WarningsIf(input.taxYear, taxableIncomeCents > 0, "ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE"),
        ...muni.muniInterestWarnings,
      ],
      lines: [
        ...stateLines([
          ["1", "Federal AGI", federal.agiCents],
          ...additionRows,
          ...refund.rows,
          ["2", "Idaho deduction, QBI and U.S. obligation subtraction", subtraction],
          ["3", "Idaho taxable income", taxableIncomeCents],
          ["4", "Idaho income tax before credits", taxBeforeCreditsCents],
          ["4a", "Idaho child tax credit", Math.min(taxBeforeCreditsCents, childTaxCreditCents)],
          ["4b", "Idaho grocery credit", groceryCreditCents],
          ...(pbfTaxCents > 0 ? [["29", "Permanent Building Fund tax", pbfTaxCents] as const] : []),
          ["5", "Idaho income tax", totalTaxCents],
        ]),
        ...communityPropertyMfsStateLines(input, "ID", federal, math),
      ],
    });
    return {
      ...resident,
      apportionment: {
        worldwideIncomeCents: () => adjustedIncomeCents,
        ratioScale: 10_000n,
        calculate(entry, ratio) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const partYear = entry.residency === "part_year";
          const allDays = daysInTaxYear(input.taxYear);
          const residentDays = partYear ? resolvePartYearResidentDays(entry, input.taxYear) : undefined;
          const residencyRatio =
            residentDays !== undefined
              ? roundStateRatio({ num: BigInt(Math.min(allDays, residentDays)), den: BigInt(allDays) }, 10_000n)
              : undefined;
          const apportionedTaxableCents = prorate(taxableIncomeCents);
          const apportionedTaxBeforeCreditsCents = computeProgressiveTaxCents(
            apportionedTaxableCents,
            jointBracket ? schedule.jointBounds : schedule.singleBounds,
            schedule.rates,
            input.roundingMode,
          );
          const apportionedCtcCents = residencyRatio
            ? math.applyRationalRate(childTaxCreditCents, residencyRatio.num, residencyRatio.den)
            : 0;
          const ctcWarnings =
            partYear && residentDays === undefined && childTaxCreditCents > 0
              ? [
                  {
                    code: "ID_CTC_RESIDENCY_DAYS_REQUIRED" as const,
                    message: "Enter Idaho residency days or move dates to prorate the part-year Idaho child tax credit (Form 43).",
                  },
                ]
              : [];
          const groceryMonths = partYear ? resolveIdahoPartYearMonths(entry, input.taxYear) : undefined;
          const groceryWarnings =
            partYear && groceryMonths === undefined && groceryCreditCents > 0
              ? [
                  {
                    code: "ID_GROCERY_RESIDENCY_MONTHS_REQUIRED" as const,
                    message:
                      "Enter Idaho residency months, move dates, or residency days to prorate the part-year Idaho grocery credit (Form 43).",
                  },
                ]
              : [];
          const groceryEstimateWarnings =
            partYear && groceryCreditCents > 0 && isIdahoPartYearMonthsEstimated(entry, input.taxYear)
              ? [
                  {
                    code: "ID_GROCERY_RESIDENCY_MONTHS_ESTIMATED" as const,
                    message:
                      "Idaho part-year grocery credit (Form 43 Line 63) uses months estimated from residency days. Enter residency months or move dates, because only months with more than 15 days of residency qualify.",
                  },
                ]
              : [];
          const allWarnings = [...ctcWarnings, ...groceryWarnings, ...groceryEstimateWarnings];
          const apportionedPbfCents = apportionedTaxableCents > 0 && !blindPbfWaived ? ID_PERMANENT_BUILDING_FUND_CENTS : 0;
          const calculatedGroceryCents =
            partYear && groceryMonths !== undefined ? math.applyRationalRate(groceryCreditCents, BigInt(groceryMonths), 12n) : 0;
          const limitedGrocery = input.taxYear >= 2025;
          const apportionedGroceryCents = limitedGrocery
            ? Math.min(calculatedGroceryCents, apportionedTaxBeforeCreditsCents)
            : calculatedGroceryCents;
          const childCreditRoomCents = sumSafeCents([apportionedTaxBeforeCreditsCents, limitedGrocery ? -apportionedGroceryCents : 0]);
          const appliedCtcCents = Math.min(childCreditRoomCents, apportionedCtcCents);
          const { totalTaxCents, refundableCreditsCents, absorbedRefundableCreditsCents } = splitRefundableCredits(
            sumSafeCents([apportionedTaxBeforeCreditsCents, -appliedCtcCents, apportionedPbfCents]),
            apportionedGroceryCents,
          );
          return {
            formName: "Form 43",
            taxableIncomeCents: apportionedTaxableCents,
            totalTaxCents,
            ...(refundableCreditsCents > 0 ? { refundableCreditsCents } : {}),
            ...(!limitedGrocery && absorbedRefundableCreditsCents > 0 ? { absorbedRefundableCreditsCents } : {}),
            ostcEligibleTaxCents: apportionedTaxBeforeCreditsCents,
            paymentLines: { withholding: "46", estimated: "47", refund: "55", owed: "52" },
            ...(allWarnings.length > 0 && { warnings: allWarnings }),
            lines: stateLines([
              ["1", "Federal AGI", federal.agiCents],
              ...additionRows,
              ["31A", "Idaho total adjusted income from all sources", adjustedIncomeCents],
              ["2", "Idaho taxable income (apportioned)", apportionedTaxableCents],
              ["3", "Idaho income tax before credits", apportionedTaxBeforeCreditsCents],
              ["4a", "Idaho child tax credit", appliedCtcCents],
              ["4b", "Idaho grocery credit", apportionedGroceryCents],
              ["5", "Idaho income tax", totalTaxCents],
            ]),
          };
        },
      },
    };
  },
};
