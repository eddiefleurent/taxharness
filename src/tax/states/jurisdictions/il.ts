import type { EngineWarning } from "../../core/engine-warning.js";
import { calculateEarnedIncomeCredit, countTaxpayersAtLeastAge, d, taxParamsFor } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxYear } from "../../core/schemas.js";
import {
  buildCalculatedStateResult,
  computeFlatTaxCents,
  dependentCount,
  federalObligationCents,
  filerCount,
  isJointSpouseReturn,
  isQss,
  qualifyingChildUnder17Count,
  stateLines,
  taxableAfter,
  w2WithholdingForState,
} from "../brackets.js";
import { stateEstimatedPaymentsForState } from "../estimated-payments.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { ownStateRefundCents } from "../own-state-refund.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateModule } from "../types.js";

const RATE = 49_500;

const EXEMPTION_CENTS: Record<TaxYear, number> = { 2022: d(2_425), 2023: d(2_425), 2024: d(2_775), 2025: d(2_850), 2026: d(2_925) };

const EDUCATION_FLOOR_CENTS = d(250);
const EDUCATION_CREDIT_CAP_CENTS = d(750);

const PHASEOUT_CENTS: Record<FilingStatus, number> = { single: d(250_000), mfs: d(250_000), hoh: d(250_000), mfj: d(500_000) };

export const IL_STATE_MODULE: StateModule<"IL"> = {
  code: "IL",
  calculate: (input, federal, math) => {
    const treasuryCents = math.line(federalObligationCents(input, federal.usTreasuryDividendCents, math));
    const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
    const retirementSubtractionCents = math.line(federal.taxableIraAndPensionCents ?? 0);
    const scheduleMAdditionsCents = math.line(input.ilScheduleMOtherAdditionsCents);
    const ptetAddbackCents = ptetAddbackForStateCents(input, "IL", math);
    const refundSubtractionCents = ownStateRefundCents(input, federal, "IL", math);
    const muni = stateMuniInterestSummary(input, "IL", math);
    const totalIncomeCents = sumSafeCents([federal.agiCents, muni.outOfStateMuniInterestCents, scheduleMAdditionsCents, ptetAddbackCents]);
    const incomeSubtractionsCents = sumSafeCents([treasuryCents, ssSubtractionCents, retirementSubtractionCents, refundSubtractionCents]);
    const totalBaseCents = taxableAfter(totalIncomeCents, incomeSubtractionsCents);
    const joint = isJointSpouseReturn(input);
    const claimable = Number(!!input.primaryClaimable) + Number(joint && !!input.spouseClaimable);
    const limit = PHASEOUT_CENTS[isQss(input) ? "single" : input.filingStatus];
    const exemption = federal.agiCents > limit ? 0 : EXEMPTION_CENTS[input.taxYear];
    const senior = exemption ? d(1_000) * countTaxpayersAtLeastAge(input, 65, joint) : 0;
    const blind = exemption ? d(1_000) * (Number(!!input.primaryBlind) + Number(joint && !!input.spouseBlind)) : 0;
    const dependents = exemption * dependentCount(input);
    const allowanceForBaseCents = (illinoisBaseCents: number) => {
      const lost = illinoisBaseCents > exemption * claimable ? claimable : 0;
      const personal = exemption * (filerCount(input) - lost);
      return {
        total: sumSafeCents([personal, senior, blind, dependents]),
        lines: [
          ["10a", "Personal exemption", personal],
          ["10b", "Age 65 or older exemption", senior],
          ["10c", "Blind exemption", blind],
          ["10d", "Dependent exemption", dependents],
        ] as const,
      };
    };
    const { total: allowance, lines: exemptionLines } = allowanceForBaseCents(totalBaseCents);
    const subtraction = math.line(sumSafeCents([incomeSubtractionsCents, allowance]));
    const taxableIncomeCents = taxableAfter(totalIncomeCents, subtraction);
    const taxBeforeCreditsCents = computeFlatTaxCents(taxableIncomeCents, RATE, input.roundingMode);
    const eitcRate = input.taxYear === 2022 ? 18n : 20n;
    const credits = input.ilCredits;
    const eic = input.earnedIncomeCredit;
    const extended =
      input.taxYear >= 2023 &&
      eic?.qualifyingChildrenCount === 0 &&
      !eic.meetsAgeAndResidencyRules &&
      credits?.childlessAgeException &&
      !input.primaryClaimable &&
      !(joint && input.spouseClaimable) &&
      [input.primaryAge, joint ? input.spouseAge : undefined].some((age) => age !== undefined && age >= 18 && (age < 25 || age >= 65))
        ? calculateEarnedIncomeCredit(
            { ...eic, meetsAgeAndResidencyRules: true },
            taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true),
            {
              agiCents: federal.agiCents,
              earnedIncomeCents: federal.eicEarnedIncomeCents ?? federal.wagesCents,
              investmentIncomeCents: federal.investmentIncomeCents ?? 0,
              combatPayCents: 0,
            },
            math,
          ).result.creditCents
        : undefined;
    const eitcCents = math.applyRationalRate(extended ?? federal.earnedIncomeCreditCents ?? 0, eitcRate, 100n);
    const deps = input.federalDependentCredits?.dependents ?? [];
    const hasChildUnder12 = deps.some(
      (dep) =>
        dep.age !== undefined &&
        dep.age < 12 &&
        (dep.eicDetails?.qualifyingForEic === true ||
          (dep.eicDetails?.qualifyingForEic === undefined && dep.qualifyingChildUnder17 === true)),
    );
    const hasUnknownChildAge = deps.some((dep) => dep.age === undefined);
    const ilCtcRate = input.taxYear === 2024 ? 20n : 40n;
    const ilCtcCents = input.taxYear >= 2024 && eitcCents > 0 && hasChildUnder12 ? math.applyRationalRate(eitcCents, ilCtcRate, 100n) : 0;
    const enteredUseTaxCents = math.line(credits?.useTaxCents ?? 0);
    const useTaxThresholdCents = joint ? 120_000 : 60_000;
    const reportableUseTaxCents = enteredUseTaxCents <= useTaxThresholdCents ? enteredUseTaxCents : 0;
    const childWarnings: EngineWarning[] =
      input.taxYear >= 2024 && eitcCents > 0 && !hasChildUnder12 && hasUnknownChildAge && qualifyingChildUnder17Count(input) > 0
        ? [
            {
              code: "IL_CHILD_TAX_CREDIT_UNDER_12",
              message:
                "Illinois Child Tax Credit applies only to qualifying children under age 12 (20% of IL EITC in 2024, 40% in 2025+). Review child ages on Schedule IL-E/EIC.",
            },
          ]
        : [];
    const ilCreditsUnsupported = input.taxYear < 2023 && input.ilCredits?.childlessAgeException === true;
    const propertyFallbackCents = (credits?.propertyTaxCents ?? 0) > 0 ? 0 : Math.max(0, input.scheduleA?.realEstateTaxesCents ?? 0);
    const propertyTaxBaseCents = sumSafeCents([credits?.propertyTaxCents ?? 0, propertyFallbackCents]);
    const warnings: EngineWarning[] = [
      ...(ilCreditsUnsupported
        ? [
            {
              code: "IL_CREDITS_YEAR_UNSUPPORTED" as const,
              message:
                "Illinois expanded EITC for childless workers ages 18-24 or 65 and older applies beginning tax year 2023; review Schedule IL-E/EIC for the applicable tax year.",
            },
          ]
        : []),
      ...(propertyFallbackCents > 0 && federal.agiCents <= limit
        ? [
            {
              code: "IL_PROPERTY_TAX_PRINCIPAL_RESIDENCE_CHECK" as const,
              message:
                "Illinois property tax credit used the Federal Schedule A real-estate tax total because no Schedule ICR amount was entered; only taxes paid on an Illinois principal residence you own qualify (35 ILCS 5/208).",
            },
          ]
        : []),
      ...childWarnings,
      ...muni.muniInterestWarnings,
      ...(enteredUseTaxCents > useTaxThresholdCents
        ? [
            {
              code: "IL_USE_TAX_REQUIRES_ST44" as const,
              message:
                "Illinois use tax above $600 ($1,200 on a joint return) cannot be reported on Form IL-1040; report it separately on Form ST-44. The IL-1040 use tax line is $0.",
            },
          ]
        : []),
    ];
    const property = federal.agiCents > limit ? 0 : math.applyRationalRate(propertyTaxBaseCents, 5n, 100n);
    const educatorCapCents = input.taxYear === 2022 ? d(250) : d(500);
    const educator = sumSafeCents([
      Math.min(educatorCapCents, math.line(credits?.primaryEducatorCents ?? 0)),
      joint ? Math.min(educatorCapCents, math.line(credits?.spouseEducatorCents ?? 0)) : 0,
    ]);
    const educationExpenseCents =
      federal.agiCents <= limit
        ? Math.min(
            EDUCATION_CREDIT_CAP_CENTS,
            math.applyRationalRate(
              Math.max(0, sumSafeCents([math.line(input.ilEducationExpensesCents), -EDUCATION_FLOOR_CENTS])),
              25n,
              100n,
            ),
          )
        : 0;
    const nonrefundable = Math.min(taxBeforeCreditsCents, sumSafeCents([property, educator, educationExpenseCents]));
    const creditLines = (applied: number, nonresident = false) => {
      const icr = nonresident ? 0 : Math.min(applied, sumSafeCents([property, educationExpenseCents]));
      return [
        ["16", "Schedule ICR credits", icr],
        ["17", "Schedule 1299-C educator credit", sumSafeCents([applied, -icr])],
      ] as const;
    };
    const totalTaxCents = sumSafeCents([taxBeforeCreditsCents, -nonrefundable, reportableUseTaxCents]);
    const refundableCreditsCents = sumSafeCents([eitcCents, ilCtcCents]);
    const payments = sumSafeCents([
      w2WithholdingForState(input, "IL", math),
      stateEstimatedPaymentsForState(input, "IL", math),
      refundableCreditsCents,
    ]);
    const resident = buildCalculatedStateResult(input, math, {
      code: "IL",
      formName: "IL-1040",
      taxableIncomeCents,
      totalTaxCents,
      refundableCreditsCents,
      warnings,
      lines: stateLines([
        ["1", "Federal AGI", federal.agiCents],
        ...(muni.outOfStateMuniInterestCents > 0
          ? [["2", "Federally tax-exempt interest and dividend income", muni.outOfStateMuniInterestCents] as const]
          : []),
        ...(ptetAddbackCents > 0 ? [["PTET-ADD", "Illinois PTET federal deduction add-back", ptetAddbackCents] as const] : []),
        ["3", "Schedule M other additions", scheduleMAdditionsCents],
        ["4", "Total income", totalIncomeCents],
        ["5", "Retirement income subtraction", sumSafeCents([ssSubtractionCents, retirementSubtractionCents])],
        ...(refundSubtractionCents > 0 ? [["6", "Illinois income tax overpayment subtraction", refundSubtractionCents] as const] : []),
        ["9", "Illinois base income", totalBaseCents],
        ...exemptionLines,
        ["10", "Exemption allowance", allowance],
        ["11", "Illinois net income", taxableIncomeCents],
        ["12", "Tax on net income", taxBeforeCreditsCents],
        ["14", "Total income tax", taxBeforeCreditsCents],
        ...creditLines(nonrefundable),
        ["18", "Nonrefundable credits", nonrefundable],
        ...(reportableUseTaxCents > 0 ? [["21", "Use tax", reportableUseTaxCents] as const] : []),
        ["23", "Total tax", totalTaxCents],
        ["29", "Illinois earned income credit", eitcCents],
        ["30", "Illinois child tax credit", ilCtcCents],
        ["31", "Payments and refundable credits", payments],
      ]),
    });
    return {
      ...resident,
      apportionment: {
        worldwideIncomeCents: () => totalBaseCents,
        ratioScale: 1_000n,
        calculate(entry, ratio) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const ilBaseCents =
            entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
              ? Math.min(totalBaseCents, Math.max(0, math.line(entry.stateSourceIncomeCents)))
              : prorate(totalBaseCents);
          const { total: nrAllowanceCents, lines: nrExemptionLines } = allowanceForBaseCents(ilBaseCents);
          const proratedAllowanceCents = prorate(nrAllowanceCents);
          const ilNetIncomeCents = Math.min(taxableIncomeCents, taxableAfter(ilBaseCents, proratedAllowanceCents));
          const ilTaxCents = computeFlatTaxCents(ilNetIncomeCents, RATE, input.roundingMode);
          const proratedNonrefundableCents =
            entry.residency === "nonresident"
              ? Math.min(ilTaxCents, educator)
              : Math.min(ilTaxCents, sumSafeCents([property, educator, educationExpenseCents]));
          const apportionedTotalTaxCents = sumSafeCents([ilTaxCents, -proratedNonrefundableCents, reportableUseTaxCents]);
          const proratedEitcCents = prorate(eitcCents);
          const proratedCtcCents =
            input.taxYear >= 2024 && eitcCents > 0 && hasChildUnder12 ? math.applyRationalRate(proratedEitcCents, ilCtcRate, 100n) : 0;
          const apportionedRefundableCents = sumSafeCents([proratedEitcCents, proratedCtcCents]);
          return {
            formName: "Form IL-1040 (Schedule NR)",
            taxableIncomeCents: ilNetIncomeCents,
            totalTaxCents: apportionedTotalTaxCents,
            ...(apportionedRefundableCents > 0 ? { refundableCreditsCents: apportionedRefundableCents } : {}),
            paymentLines: { withholding: "25", estimated: "26", refund: "38", owed: "41" },
            lines: stateLines([
              ["NR 46", "Illinois base income", ilBaseCents],
              ["NR 47", "Total base income", totalBaseCents],
              ...nrExemptionLines,
              ["NR 49", "Total exemption allowance", nrAllowanceCents],
              ["NR 50", `Prorated Illinois exemption allowance (factor ${(Number(ratio.num) / 1_000).toFixed(3)})`, proratedAllowanceCents],
              ["NR 51", "Illinois net income", ilNetIncomeCents],
              ...(proratedEitcCents > 0
                ? [["IL-EIC 9", "Illinois earned income tax credit (apportioned)", proratedEitcCents] as const]
                : []),
              ...(proratedCtcCents > 0 ? [["30", "Illinois child tax credit (apportioned)", proratedCtcCents] as const] : []),
              ["IL 13", "Illinois income tax (4.95%)", ilTaxCents],
              ...creditLines(proratedNonrefundableCents, entry.residency === "nonresident"),
              ...(proratedNonrefundableCents > 0
                ? [["NR 18", "Nonrefundable credits (apportioned)", proratedNonrefundableCents] as const]
                : []),
              ...(reportableUseTaxCents > 0 ? [["21", "Use tax", reportableUseTaxCents] as const] : []),
              ["NR 23", "Total tax", apportionedTotalTaxCents],
            ]),
          };
        },
      },
    };
  },
};
