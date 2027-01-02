import { d } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { StateReturnLine } from "../../core/state-types.js";
import { clampUnit, roundStateRatio, ZERO } from "../apportionment-ratio.js";
import {
  buildCalculatedStateResult,
  exemptionCount,
  federalObligationCents,
  filerCount,
  isQss,
  seniorCount,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { otherStatesRefundCents, stateRefundSubtraction } from "../own-state-refund.js";
import { ptetExclusionForStateCents } from "../ptet-settlement.js";
import type { StateModule } from "../types.js";
import {
  GA_LINE_20_CREDITS,
  ga529DeductionCents,
  gaAdditionalStandardDeductionCents,
  gaDeductionCents,
  gaExemptionCents,
  gaItemizedDeductionDetail,
  gaLine20Credit,
  gaLowIncomeCreditPerExemptionCents,
  gaTipsOvertimeExclusionCents,
  gaYoungChildCreditCents,
} from "./ga-deductions.js";
import { gaItemizerCreditEligibility } from "./ga-itemizer-credit.js";
import { gaItemizes } from "./ga-itemizing.js";
import { gaRetirementExclusion, gaSchedule3ColumnCAdjustments } from "./ga-retirement.js";
import { computeGaTaxCents, gaTaxOnOtherStateIncomeCents } from "./ga-tax.js";

const GA_OSTC_REBUILT_LINES = new Set(["22", "23", "24", "26", "28", "29", "30", "45", "46", "est"]);

export function gaAppliedCredits(lines: readonly StateReturnLine[]) {
  const lineCents = (code: string) => lines.find((row) => row.line === code)?.amountCents ?? 0;
  const line22Cents = lineCents("22");
  const lowIncomeUsedCents = Math.min(lineCents("17"), line22Cents);
  const creditsAfterLine17Cents = Math.max(0, sumSafeCents([line22Cents, -lowIncomeUsedCents]));
  const itemizerUsedCents = Math.min(lineCents("19"), creditsAfterLine17Cents);
  const line20 = lines.find((row) => row.line === "20");
  const credit = Object.values(GA_LINE_20_CREDITS).find(({ lineLabel }) => lineLabel === line20?.label);
  const line20UsedCents = Math.min(lineCents("20"), sumSafeCents([creditsAfterLine17Cents, -itemizerUsedCents]));
  return {
    lowIncomeUsedCents,
    itemizerUsedCents,
    line20: credit ? { ...credit, usedCents: line20UsedCents } : undefined,
    limited: lowIncomeUsedCents < lineCents("17") || itemizerUsedCents < lineCents("19") || line20UsedCents < lineCents("20"),
  };
}

export const GA_STATE_MODULE: StateModule<"GA"> = {
  code: "GA",
  formatFullYearOtherStateCreditLines(p) {
    const grossTaxCents = p.baseLines.find((row) => row.line === "16")?.amountCents ?? p.apportionedTaxBeforeCreditsCents;
    const netCents = Math.max(0, sumSafeCents([p.apportionedTaxBeforeCreditsCents, -p.creditCents]));
    const totalCreditsUsedCents = Math.max(0, sumSafeCents([grossTaxCents, -netCents]));
    const paymentRows = p.baseLines.filter((row) => row.line === "24" || row.line === "26" || row.line === "est");
    const totalPrepaymentsCents = sumSafeCents([p.totalPaymentsCents, p.state.paymentsAdjustmentCents ?? 0]);
    const balanceCents = sumSafeCents([totalPrepaymentsCents, -netCents]);
    const owed = balanceCents < 0;
    const absBalance = Math.abs(balanceCents);
    return [
      ...p.baseLines.filter((row) => !GA_OSTC_REBUILT_LINES.has(row.line)),
      { line: "18", label: `Other state(s) tax credit (${p.creditStatesLabel})`, amountCents: p.creditCents },
      { line: "22", label: "Total credits used", amountCents: totalCreditsUsedCents },
      { line: "23", label: "Georgia balance after credits", amountCents: netCents },
      ...paymentRows,
      { line: "28", label: "Total prepayment credits", amountCents: totalPrepaymentsCents },
      { line: owed ? "29" : "30", label: owed ? "Georgia balance due" : "Georgia overpayment", amountCents: absBalance },
      { line: owed ? "45" : "46", label: owed ? "Georgia amount owed" : "Georgia refund", amountCents: absBalance },
    ];
  },
  calculate: (input, federal, math) => {
    const treasuryCents = math.line(federalObligationCents(input, federal.usTreasuryDividendCents, math));
    const ssCents = federal.socialSecurityTaxableCents ?? 0;
    const ptetExclusionCents = ptetExclusionForStateCents(input, "GA", math);
    const muni = stateMuniInterestSummary(input, "GA", math);
    const refund = stateRefundSubtraction(otherStatesRefundCents(input, federal, "GA", math));
    const ga529Cents = ga529DeductionCents(input, math);
    const gaAgiCents = taxableAfter(
      sumSafeCents([federal.agiCents, muni.outOfStateMuniInterestCents]),
      sumSafeCents([treasuryCents, refund.cents, ssCents, ptetExclusionCents, ga529Cents]),
    );
    const usingItemized = gaItemizes(input, federal.usedItemizedDeduction === true, federal.scheduleA);
    const itemizedDetail = usingItemized ? gaItemizedDeductionDetail(input, federal, math) : undefined;
    const deductionCents = itemizedDetail
      ? itemizedDetail.gaItemizedCents
      : sumSafeCents([
          gaDeductionCents(input.taxYear, isQss(input) ? "hoh" : input.filingStatus),
          gaAdditionalStandardDeductionCents(input),
        ]);
    const exemptionCents = gaExemptionCents(input);
    const { exclusionCents: retirementExclusionCents, warnings } = gaRetirementExclusion(input, federal, gaAgiCents, treasuryCents, math);
    warnings.push(...muni.muniInterestWarnings);
    const tipsOvertimeExclusionCents = gaTipsOvertimeExclusionCents(input);
    const sch1AdditionsCents = math.line(muni.outOfStateMuniInterestCents);
    const sch1SubtractionsCents = math.line(
      sumSafeCents([
        retirementExclusionCents,
        ssCents,
        ga529Cents,
        treasuryCents,
        refund.cents,
        ptetExclusionCents,
        tipsOvertimeExclusionCents,
      ]),
    );
    const sch1NetAdjustmentCents = sumSafeCents([sch1AdditionsCents, -sch1SubtractionsCents]);
    const gaLine10Cents = sumSafeCents([math.line(federal.agiCents), sch1NetAdjustmentCents]);
    const line13Cents = taxableAfter(gaLine10Cents, math.line(deductionCents));
    const taxableIncomeCents = taxableAfter(line13Cents, math.line(exemptionCents));
    const { totalTaxCents: grossTaxCents, rateLabel } = computeGaTaxCents(
      taxableIncomeCents,
      input.taxYear,
      input.filingStatus,
      input.roundingMode,
    );
    const cdccPct = input.taxYear >= 2025 ? 50n : 30n;
    const gaCdccCents = math.applyRationalRate(federal.childAndDependentCareCreditCents ?? 0, cdccPct, 100n);
    const youngChildCreditCents = gaYoungChildCreditCents(input);
    const indCrCreditsCents = sumSafeCents([gaCdccCents, youngChildCreditCents]);
    const line20Label = gaLine20Credit(gaCdccCents, youngChildCreditCents).lineLabel;
    const gaEntry = input.partYearStates?.find((entry) => entry.state === "GA");
    const gaResidency = gaEntry?.residency ?? "full_year";
    const isFullYear = gaResidency === "full_year";
    const litcExemptions = sumSafeCents([exemptionCount(input), seniorCount(input)]);
    const lowIncomeCreditCents = isFullYear ? gaLowIncomeCreditPerExemptionCents(federal.agiCents) * litcExemptions : 0;
    if (input.filingStatus === "mfs" && lowIncomeCreditCents > 0) {
      warnings.push({
        code: "GA_MFS_LOW_INCOME_CREDIT_COMBINED_AGI",
        message:
          "Georgia's low-income credit (O.C.G.A. § 48-7A-3) for Married Filing Separately is limited to the credit that would have been allowed on a joint return, using both spouses' combined federal AGI and joint-return exemptions; verify eligibility before claiming.",
      });
    }
    const itemizerCredit =
      usingItemized && input.taxYear >= 2024 ? gaItemizerCreditEligibility(gaEntry, input.taxYear) : { eligible: false, warnings: [] };
    warnings.push(...itemizerCredit.warnings);
    const itemizerCreditCents = itemizerCredit.eligible ? d(300) * filerCount(input) : 0;
    const totalNonrefCreditsCents = sumSafeCents([indCrCreditsCents, lowIncomeCreditCents, itemizerCreditCents]);
    const totalCreditsUsedCents = Math.min(grossTaxCents, totalNonrefCreditsCents);
    const totalTaxCents = Math.max(0, sumSafeCents([grossTaxCents, -totalNonrefCreditsCents]));
    const resident = buildCalculatedStateResult(input, math, {
      code: "GA",
      formName: "Form 500",
      taxableIncomeCents,
      totalTaxCents,
      withholdingLine: "24",
      refundLine: "46",
      amountOwedLine: "45",
      ...(warnings.length > 0 ? { warnings } : {}),
      lines: stateLines([
        ["8", "Federal adjusted gross income", federal.agiCents],
        ...(muni.outOfStateMuniInterestCents > 0
          ? [["MUNI-ADD", "Georgia taxable out-of-state municipal bond interest", muni.outOfStateMuniInterestCents] as const]
          : []),
        ...(ptetExclusionCents > 0 ? [["PTET-EXCL", "Georgia PTET pass-through income exclusion", ptetExclusionCents] as const] : []),
        ...refund.rows,
        ...(ga529Cents > 0 ? [["S1 9", "Path2College 529 plan deduction", ga529Cents] as const] : []),
        ["9", "Adjustments from Form 500 Schedule 1", sch1NetAdjustmentCents],
        ["10", "Georgia adjusted gross income", gaLine10Cents],
        ...(itemizedDetail
          ? ([
              ["12a", "Federal Schedule A deductions", itemizedDetail.federalItemizedCents],
              ["12b", "Georgia Schedule A adjustments", itemizedDetail.adjustmentCents],
              ["12c", "Georgia total itemized deductions", itemizedDetail.gaItemizedCents],
            ] as const)
          : ([["11", "Georgia standard deduction", deductionCents]] as const)),
        ["13", "Income after deduction", line13Cents],
        ["14", "Georgia dependent exemptions", exemptionCents],
        ["15c", "Georgia taxable income", taxableIncomeCents],
        ["16", rateLabel, grossTaxCents],
        ...(lowIncomeCreditCents > 0 ? [["17", "Georgia low-income credit", lowIncomeCreditCents] as const] : []),
        ...(itemizerCreditCents > 0 ? [["19", "Georgia eligible itemizer tax credit", itemizerCreditCents] as const] : []),
        ...(indCrCreditsCents > 0 ? [["20", line20Label, indCrCreditsCents] as const] : []),
        ["22", "Total credits used", totalCreditsUsedCents],
        ["23", "Georgia balance after credits", totalTaxCents],
      ]),
    });
    const totalPrepayments28Cents = sumSafeCents([
      resident.state.withholdingCents,
      resident.state.estimatedPaymentsCents,
      resident.state.refundableCreditsCents ?? 0,
    ]);
    const finalBalanceLine = resident.state.lines.at(-1);
    const linesBeforeBalance = finalBalanceLine ? resident.state.lines.slice(0, -1) : resident.state.lines;
    const settlementLine =
      resident.state.amountOwedCents > 0
        ? { line: "29", label: "Georgia balance due", amountCents: resident.state.amountOwedCents }
        : { line: "30", label: "Georgia overpayment", amountCents: resident.state.refundCents };
    resident.state = {
      ...resident.state,
      lines: [
        ...linesBeforeBalance,
        { line: "28", label: "Total prepayment credits", amountCents: totalPrepayments28Cents },
        settlementLine,
        ...(finalBalanceLine ? [finalBalanceLine] : []),
      ],
    };
    const positiveGaLine10Cents = Math.max(0, gaLine10Cents);
    const deductionsAndExemptionsCents = sumSafeCents([deductionCents, exemptionCents]);
    const columnCDetail = (entry: NonNullable<typeof gaEntry>) => {
      if (entry.stateSourceIncomeCents === undefined) return undefined;
      const rawSourceCents = Math.max(0, math.line(entry.stateSourceIncomeCents));
      const adj = gaSchedule3ColumnCAdjustments(
        input,
        federal,
        entry,
        gaAgiCents,
        rawSourceCents,
        retirementExclusionCents,
        tipsOvertimeExclusionCents,
        math,
      );
      const adjustedSourceCents = Math.max(0, sumSafeCents([rawSourceCents, -adj.totalExclusionCents]));
      return { adjustedSourceCents, gaSourceAgiCents: Math.min(positiveGaLine10Cents, adjustedSourceCents), warnings: adj.warnings };
    };
    return {
      ...resident,
      otherStateIncomeTaxCents: (incomeCents) =>
        gaTaxOnOtherStateIncomeCents(incomeCents, positiveGaLine10Cents, deductionsAndExemptionsCents, input, math),
      apportionment: {
        worldwideIncomeCents: () => gaAgiCents,
        ratioScale: 10_000n,
        calculate(entry, ratio) {
          const colC = entry.apportionmentRatio === undefined ? columnCDetail(entry) : undefined;
          const sch3Ratio = colC
            ? positiveGaLine10Cents > 0
              ? roundStateRatio(clampUnit({ num: BigInt(colC.gaSourceAgiCents), den: BigInt(positiveGaLine10Cents) }), 10_000n)
              : ZERO
            : ratio;
          const prorate = (amount: number) => math.applyRationalRate(amount, sch3Ratio.num, sch3Ratio.den);
          const gaSourceAgiCents = colC ? colC.gaSourceAgiCents : math.applyRationalRate(positiveGaLine10Cents, ratio.num, ratio.den);
          const proratedDedExempCents = prorate(deductionsAndExemptionsCents);
          const gaTaxableCents = Math.min(taxableIncomeCents, taxableAfter(gaSourceAgiCents, proratedDedExempCents));
          const { totalTaxCents: grossGaTaxCents } = computeGaTaxCents(
            gaTaxableCents,
            input.taxYear,
            input.filingStatus,
            input.roundingMode,
          );
          const partYearItemizerCreditCents = entry.residency === "nonresident" ? 0 : itemizerCreditCents;
          const proratedYoungChildCreditCents = prorate(youngChildCreditCents);
          const sch3IndCrCents = sumSafeCents([gaCdccCents, proratedYoungChildCreditCents]);
          const sch3Line20Label = gaLine20Credit(gaCdccCents, proratedYoungChildCreditCents).lineLabel;
          const sch3CreditsCents = sumSafeCents([sch3IndCrCents, partYearItemizerCreditCents]);
          const gaCreditsUsedCents = Math.min(grossGaTaxCents, sch3CreditsCents);
          const gaTaxCents = Math.max(0, sumSafeCents([grossGaTaxCents, -sch3CreditsCents]));
          const statutoryWarnings = colC?.warnings ?? [];
          return {
            formName: "Form 500 (Schedule 3)",
            taxableIncomeCents: gaTaxableCents,
            totalTaxCents: gaTaxCents,
            ostcIncomeBaseCents: gaSourceAgiCents,
            ...(statutoryWarnings.length > 0 ? { warnings: statutoryWarnings } : {}),
            paymentLines: { withholding: "24", estimated: "26", refund: "46", owed: "45" },
            lines: stateLines([
              ...(ga529Cents > 0 ? [["Sch 3 S1 9", "Path2College 529 plan deduction", ga529Cents] as const] : []),
              ["Sch 3 8A", "Total adjusted gross income", positiveGaLine10Cents],
              ["Sch 3 8C", "Georgia adjusted gross income", gaSourceAgiCents],
              ["Sch 3 10", "Total Georgia standard deduction and exemptions", deductionsAndExemptionsCents],
              ...(input.taxYear >= 2026 && itemizedDetail
                ? ([
                    ["Sch 3 11a", "Federal Schedule A deductions", itemizedDetail.federalItemizedCents],
                    ["Sch 3 11b", "Georgia Schedule A adjustments", itemizedDetail.adjustmentCents],
                  ] as const)
                : []),
              [
                "Sch 3 12",
                `Prorated deductions and exemptions (ratio ${(Number(sch3Ratio.num) / Number(sch3Ratio.den)).toFixed(4)})`,
                proratedDedExempCents,
              ],
              ["Sch 3 13", "Georgia taxable income", gaTaxableCents],
              ["16", rateLabel, grossGaTaxCents],
              ...(partYearItemizerCreditCents > 0
                ? [["19", "Georgia eligible itemizer tax credit", partYearItemizerCreditCents] as const]
                : []),
              ...(sch3IndCrCents > 0 ? [["20", sch3Line20Label, sch3IndCrCents] as const] : []),
              ...(gaCreditsUsedCents > 0 ? [["22", "Total credits used", gaCreditsUsedCents] as const] : []),
              ["23", "Georgia balance after credits", gaTaxCents],
            ]),
          };
        },
      },
    };
  },
};
