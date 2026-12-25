import type { EngineWarning } from "../../core/engine-warning.js";
import { countTaxpayersAtLeastAge, d } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { roundStateRatio } from "../apportionment-ratio.js";
import {
  buildCalculatedStateResult,
  dependentCount,
  federalObligationCents,
  isMfsMandatoryItemized,
  itemizableScheduleA,
  splitRefundableCredits,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateModule } from "../types.js";
import { virginiaItemizedDeductionCents } from "./va-itemized.js";
import { applyVaSettlement, vaLinesWithOtherStateCredit, vaSettlementLines, vaSettlementParts } from "./va-payments.js";
import { vaSpouseTaxAdjustmentCents } from "./va-sta.js";
import { vaTaxTableCents } from "./va-tax-table.js";

type VaFilingStatus = "single" | "mfj" | "mfs";

const VA_ZERO_TAX_THRESHOLDS: Record<VaFilingStatus, number> = { single: d(11_950), mfj: d(23_900), mfs: d(11_950) };
const VA_STD_DEDUCTION: Record<TaxYear, { single: number; mfj: number }> = {
  2022: { single: 8_000, mfj: 16_000 },
  2023: { single: 8_000, mfj: 16_000 },
  2024: { single: 8_500, mfj: 17_000 },
  2025: { single: 8_750, mfj: 17_500 },
  2026: { single: 8_750, mfj: 17_500 },
};
const VA_AGE_THRESHOLD_CENTS: Record<VaFilingStatus, number> = { single: d(50_000), mfj: d(75_000), mfs: d(75_000) };
const VA_FPL_PARAMS: Record<TaxYear, readonly [number, number]> = {
  2022: [d(13_590), d(4_720)],
  2023: [d(14_580), d(5_140)],
  2024: [d(15_060), d(5_380)],
  2025: [d(15_650), d(5_500)],
  2026: [d(15_960), d(5_680)],
};

function vaAgeDeductionCents(
  input: TaxReturnInput,
  afagiCents: number,
  isJoint: boolean,
  vaStatus: VaFilingStatus,
  seniors: number,
  math: Parameters<StateModule<"VA">["calculate"]>[2],
): number {
  if (seniors <= 0) return 0;
  const pre1939Count = countTaxpayersAtLeastAge(input, input.taxYear - 1938, isJoint);
  const incomeBasedCount = Math.max(0, seniors - pre1939Count);
  const pre1939Cents = d(12_000) * pre1939Count;
  if (incomeBasedCount === 0) return pre1939Cents;
  const excessAfagiCents = Math.max(0, sumSafeCents([afagiCents, -VA_AGE_THRESHOLD_CENTS[vaStatus]]));
  const incomeBasedRawCents = Math.max(0, sumSafeCents([d(12_000) * incomeBasedCount, -excessAfagiCents]));
  const incomeBasedCents =
    isJoint && incomeBasedCount === 2 && input.roundingMode === "wholeDollar"
      ? 2 * math.applyRationalRate(incomeBasedRawCents, 1n, 2n)
      : incomeBasedRawCents;
  return sumSafeCents([pre1939Cents, incomeBasedCents]);
}

const VA_MFS_LITC_WARNING: Partial<Record<FilingStatus, EngineWarning>> = {
  mfs: {
    code: "VA_MFS_LITC_FAMILY_AGI",
    message:
      "Virginia Low-Income Individuals Credit for Married Filing Separately requires combining both spouses' Virginia AGI as family VAGI, and only one spouse may claim the credit.",
  },
};

export const VA_STATE_MODULE: StateModule<"VA"> = {
  code: "VA",
  formatFullYearOtherStateCreditLines({
    state,
    baseLines,
    creditCents,
    creditStatesLabel,
    apportionedTaxBeforeCreditsCents,
    totalPaymentsCents,
  }) {
    const net18Cents = state.lines.find((row) => row.line === "18")?.amountCents ?? apportionedTaxBeforeCreditsCents;
    const pre26Cents =
      state.lines.find((row) => row.line === "26")?.amountCents ??
      sumSafeCents([totalPaymentsCents, ...["21", "22", "23"].map((num) => state.lines.find((row) => row.line === num)?.amountCents ?? 0)]);
    return vaLinesWithOtherStateCredit(baseLines, creditCents, creditStatesLabel, net18Cents, pre26Cents);
  },
  calculate(input, federal, math) {
    const isJoint = input.filingStatus === "mfj" && !input.qualifyingSurvivingSpouse;
    const vaStatus: VaFilingStatus = isJoint ? "mfj" : input.filingStatus === "mfs" ? "mfs" : "single";
    const filers = isJoint ? 2 : 1;
    const treasuryCents = federalObligationCents(input, federal.usTreasuryDividendCents, math);
    const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
    const adj = input.vaScheduleAdj;
    const ptetAddbackCents = ptetAddbackForStateCents(input, "VA", math);
    const muni = stateMuniInterestSummary(input, "VA", math);
    const additionsCents = sumSafeCents([adj?.additionsCents ?? 0, ptetAddbackCents, muni.outOfStateMuniInterestCents]);
    const adjSubtractionsCents = adj?.subtractionsCents ?? 0;
    const unemploymentExtraCents = federal.unemploymentCompensationCents ?? 0;
    const preAgeAgiCents = sumSafeCents([
      federal.agiCents,
      additionsCents,
      -treasuryCents,
      -ssSubtractionCents,
      -adjSubtractionsCents,
      -unemploymentExtraCents,
    ]);
    const afagiCents = Math.max(0, sumSafeCents([federal.agiCents, -ssSubtractionCents]));
    const agiCents = Math.max(0, preAgeAgiCents);
    const fullStdDeductionCents = d(isJoint ? VA_STD_DEDUCTION[input.taxYear].mfj : VA_STD_DEDUCTION[input.taxYear].single);
    const earnedIncomeCents = Math.max(
      0,
      federal.eicEarnedIncomeCents ??
        sumSafeCents([federal.wagesCents, federal.primarySeProfitCents ?? 0, federal.spouseSeProfitCents ?? 0]),
    );
    const stdDeductionCents = input.primaryClaimable === true ? Math.min(earnedIncomeCents, fullStdDeductionCents) : fullStdDeductionCents;
    const useItemized =
      isMfsMandatoryItemized(input) || (Boolean(federal.usedItemizedDeduction) && itemizableScheduleA(input, federal) !== undefined);
    const deductionCents = useItemized ? virginiaItemizedDeductionCents(input, federal, math) : stdDeductionCents;
    const exemptions = filers + dependentCount(input);
    const seniors = countTaxpayersAtLeastAge(input, 65, isJoint);
    const blind = Number(Boolean(input.primaryBlind)) + Number(isJoint && Boolean(input.spouseBlind));
    const baseExemptionCents = d(930 * exemptions);
    const fullExemptionCents = sumSafeCents([baseExemptionCents, d(800 * (seniors + blind))]);
    const rawAgeDeductionCents = vaAgeDeductionCents(input, afagiCents, isJoint, vaStatus, seniors, math);
    const careCapCents = d((input.dependentCareQualifyingPersons ?? Math.min(2, dependentCount(input))) >= 2 ? 6_000 : 3_000);
    const careEligible = (federal.childAndDependentCareTentativeCreditCents ?? federal.childAndDependentCareCreditCents ?? 0) > 0;
    const careBaseCents = federal.form2441EligibleExpensesCents ?? input.dependentCareExpensesCents ?? 0;
    const careDeductionCents = careEligible ? Math.min(careBaseCents, careCapCents) : 0;
    const taxOn = (income: number) => vaTaxTableCents(income, input.roundingMode);
    const federalEicCents = federal.earnedIncomeCreditCents ?? 0;
    const [fplBase, fplStep] = VA_FPL_PARAMS[input.taxYear];
    const fplThresholdCents = sumSafeCents([fplBase, fplStep * Math.max(0, exemptions - 1)]);
    const claimable = Boolean(input.primaryClaimable) || (isJoint && Boolean(input.spouseClaimable));

    const evaluateOption = (exemptionCents: number, ageDeductionCents: number, creditMode: "none" | "litc" | "eitc") => {
      const vagiCents = sumSafeCents([preAgeAgiCents, -ageDeductionCents]);
      const scheduleAdjDeductionsCents = sumSafeCents([careDeductionCents, adj?.deductionsCents ?? 0]);
      const subtotalDeductionsCents = sumSafeCents([deductionCents, exemptionCents, scheduleAdjDeductionsCents]);
      const signedTaxableIncomeCents = sumSafeCents([vagiCents, -subtotalDeductionsCents]);
      const taxableIncomeCents = Math.max(0, signedTaxableIncomeCents);
      const belowZeroTaxThreshold = vagiCents < VA_ZERO_TAX_THRESHOLDS[vaStatus];
      const taxBeforeCreditsCents = belowZeroTaxThreshold ? 0 : taxOn(taxableIncomeCents);
      const staCents = belowZeroTaxThreshold
        ? 0
        : vaSpouseTaxAdjustmentCents(
            input,
            federal,
            isJoint,
            vagiCents,
            taxableIncomeCents,
            taxBeforeCreditsCents,
            taxOn,
            math,
            ageDeductionCents,
            creditMode === "none",
          );
      const taxAfterStaCents = Math.max(0, sumSafeCents([taxBeforeCreditsCents, -staCents]));
      const nonrefEitcCents =
        creditMode === "eitc" && !claimable ? Math.min(taxAfterStaCents, math.applyRationalRate(federalEicCents, 20n, 100n)) : 0;
      const refEitcCents =
        creditMode === "eitc" && !claimable ? math.applyRationalRate(federalEicCents, input.taxYear >= 2025 ? 20n : 15n, 100n) : 0;
      const eitcCents = creditMode === "eitc" ? Math.max(nonrefEitcCents, refEitcCents) : 0;
      const litcCents =
        creditMode === "litc" && !claimable && agiCents <= fplThresholdCents ? Math.min(taxAfterStaCents, d(300) * exemptions) : 0;
      const chosenCreditCents = Math.max(litcCents, eitcCents);
      const netPositionCents = sumSafeCents([taxAfterStaCents, -chosenCreditCents]);
      return {
        exemptionCents,
        ageDeductionCents,
        vagiCents,
        scheduleAdjDeductionsCents,
        subtotalDeductionsCents,
        signedTaxableIncomeCents,
        taxableIncomeCents,
        taxBeforeCreditsCents,
        staCents,
        taxAfterStaCents,
        chosenCreditCents,
        netPositionCents,
      };
    };

    const optionAge = evaluateOption(fullExemptionCents, rawAgeDeductionCents, "none");
    const optionLitc = evaluateOption(baseExemptionCents, 0, "litc");
    const optionEitc = evaluateOption(baseExemptionCents, 0, "eitc");
    let chosen = optionAge;
    if (optionLitc.netPositionCents < chosen.netPositionCents) chosen = optionLitc;
    if (optionEitc.netPositionCents < chosen.netPositionCents) chosen = optionEitc;
    const { totalTaxCents, refundableCreditsCents, ostcEligibleTaxCents, absorbedRefundableCreditsCents } = splitRefundableCredits(
      chosen.taxAfterStaCents,
      chosen.chosenCreditCents,
    );
    const mfsWarning = VA_MFS_LITC_WARNING[input.filingStatus];
    const mfsAgeDeductionWarning: EngineWarning | undefined =
      input.filingStatus === "mfs" && seniors > 0
        ? {
            code: "VA_MFS_AGE_DEDUCTION_COMBINED_AFAGI",
            message:
              "Virginia requires combined joint AFAGI against the $75,000 threshold for the age deduction when married filing separately; confirm both spouses' AFAGI before applying the threshold.",
          }
        : undefined;
    const stateWarnings = [mfsWarning, mfsAgeDeductionWarning, ...muni.muniInterestWarnings].filter((warning) => warning !== undefined);
    const resident = buildCalculatedStateResult(input, math, {
      code: "VA",
      formName: "Form 760",
      taxableIncomeCents: chosen.taxableIncomeCents,
      totalTaxCents,
      ostcEligibleTaxCents,
      refundableCreditsCents,
      absorbedRefundableCreditsCents,
      ...(stateWarnings.length > 0 ? { warnings: stateWarnings } : {}),
      withholdingLine: "19a–19b",
      refundLine: "36",
      amountOwedLine: "35",
      lines: [
        { line: "1", label: "Federal adjusted gross income", amountCents: federal.agiCents },
        { line: "2", label: "Virginia additions (Schedule ADJ)", amountCents: additionsCents },
        ...(ptetAddbackCents > 0 ? [{ line: "PTET-ADD", label: "Virginia PTET add-back", amountCents: ptetAddbackCents }] : []),
        { line: "4", label: "Total age deduction", amountCents: chosen.ageDeductionCents },
        { line: "5", label: "Social Security benefits subtraction", amountCents: ssSubtractionCents },
        {
          line: "7",
          label: "Virginia subtractions (Schedule ADJ) including U.S. obligation interest",
          amountCents: sumSafeCents([adjSubtractionsCents, treasuryCents, unemploymentExtraCents]),
        },
        { line: "9", label: "Virginia adjusted gross income", amountCents: chosen.vagiCents },
        { line: "11", label: useItemized ? "Virginia itemized deductions" : "Virginia standard deduction", amountCents: deductionCents },
        { line: "12", label: "Personal exemptions", amountCents: chosen.exemptionCents },
        { line: "13", label: "Virginia deductions (Schedule ADJ)", amountCents: chosen.scheduleAdjDeductionsCents },
        { line: "14", label: "Subtotal of deductions and exemptions", amountCents: chosen.subtotalDeductionsCents },
        { line: "15", label: "Virginia taxable income", amountCents: chosen.signedTaxableIncomeCents },
        { line: "16", label: "Amount of tax", amountCents: chosen.taxBeforeCreditsCents },
        { line: "17", label: "Spouse tax adjustment", amountCents: chosen.staCents },
        { line: "18", label: "Virginia net tax", amountCents: chosen.taxAfterStaCents },
        { line: "23", label: "Credit for low-income individuals or Virginia EITC", amountCents: chosen.chosenCreditCents },
      ],
    });
    return {
      ...resident,
      state: applyVaSettlement(resident.state, input, math),
      apportionment: {
        worldwideIncomeCents: (entry) =>
          sumSafeCents([
            entry.residency === "part_year" ? federal.agiCents : (federal.totalIncomeCents ?? federal.agiCents),
            ptetAddbackCents,
          ]),
        ratioScale: 1_000n,
        calculate(entry, ratio) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const paymentLines = { withholding: "19a–19b", estimated: "20", refund: "36", owed: "35" };
          const settlement = vaSettlementParts(input, math);
          const settlementLines = vaSettlementLines(settlement);
          if (entry.residency === "nonresident") {
            const sourcedTaxableCents = prorate(optionAge.taxableIncomeCents);
            const apportionedTaxCents = optionAge.vagiCents < VA_ZERO_TAX_THRESHOLDS[vaStatus] ? 0 : taxOn(sourcedTaxableCents);
            return {
              formName: "Form 763",
              taxableIncomeCents: sourcedTaxableCents,
              totalTaxCents: apportionedTaxCents,
              paymentsAdjustmentCents: settlement.paymentsAdjustmentCents,
              paymentLines,
              lines: [
                ...stateLines([
                  ["15", "Virginia taxable income computed as a resident", optionAge.taxableIncomeCents],
                  ["17", `Virginia nonresident taxable income (${(Number(ratio.num) / 10).toFixed(1)}%)`, sourcedTaxableCents],
                  ["18", "Virginia nonresident income tax", apportionedTaxCents],
                ]),
                ...settlementLines,
              ],
            };
          }
          const allDays = input.taxYear % 4 === 0 ? 366 : 365;
          const residencyRatio =
            entry.residentDays === undefined
              ? ratio
              : roundStateRatio({ num: BigInt(Math.min(allDays, entry.residentDays)), den: BigInt(allDays) }, 1_000n);
          const sourcedAgiCents = entry.stateSourceIncomeCents !== undefined ? math.line(entry.stateSourceIncomeCents) : prorate(agiCents);
          const sourcedAgeDeductionCents = math.applyRationalRate(optionAge.ageDeductionCents, residencyRatio.num, residencyRatio.den);
          const partYearVagiCents = Math.max(0, sumSafeCents([sourcedAgiCents, -sourcedAgeDeductionCents]));
          const sourcedDeductionCents = prorate(deductionCents);
          const sourcedAdjDeductionsCents = prorate(sumSafeCents([careDeductionCents, adj?.deductionsCents ?? 0]));
          const sourcedFullExemptionCents = math.applyRationalRate(fullExemptionCents, residencyRatio.num, residencyRatio.den);
          const sourcedBaseExemptionCents = math.applyRationalRate(baseExemptionCents, residencyRatio.num, residencyRatio.den);
          const evaluatePyOption = (
            exemptionCents: number,
            pyVagiCents: number,
            fullYearVagiCents: number,
            pyAgeDeductionCents: number,
            creditMode: "none" | "litc" | "eitc",
          ) => {
            const taxableCents = taxableAfter(
              pyVagiCents,
              sumSafeCents([sourcedDeductionCents, exemptionCents, sourcedAdjDeductionsCents]),
            );
            const belowThreshold = fullYearVagiCents < VA_ZERO_TAX_THRESHOLDS[vaStatus];
            const taxBeforeStaCents = belowThreshold ? 0 : taxOn(taxableCents);
            const staCents = belowThreshold
              ? 0
              : vaSpouseTaxAdjustmentCents(
                  input,
                  federal,
                  isJoint,
                  pyVagiCents,
                  taxableCents,
                  taxBeforeStaCents,
                  taxOn,
                  math,
                  pyAgeDeductionCents,
                  creditMode === "none",
                  { incomeRatio: ratio, exemptionRatio: residencyRatio },
                );
            const taxAfterStaCents = Math.max(0, sumSafeCents([taxBeforeStaCents, -staCents]));
            const nonrefEitcCents =
              creditMode === "eitc" && !claimable
                ? Math.min(taxAfterStaCents, prorate(math.applyRationalRate(federalEicCents, 20n, 100n)))
                : 0;
            const refEitcCents =
              creditMode === "eitc" && !claimable
                ? prorate(math.applyRationalRate(federalEicCents, input.taxYear >= 2025 ? 20n : 15n, 100n))
                : 0;
            const eitcCents = creditMode === "eitc" ? Math.max(nonrefEitcCents, refEitcCents) : 0;
            const litcCents =
              creditMode === "litc" && !claimable && agiCents <= fplThresholdCents
                ? Math.min(taxAfterStaCents, prorate(d(300) * exemptions))
                : 0;
            const chosenCreditCents = Math.max(litcCents, eitcCents);
            return {
              exemptionCents,
              taxableCents,
              staCents,
              taxAfterStaCents,
              chosenCreditCents,
              netPositionCents: sumSafeCents([taxAfterStaCents, -chosenCreditCents]),
            };
          };
          const pyAge = evaluatePyOption(
            sourcedFullExemptionCents,
            partYearVagiCents,
            optionAge.vagiCents,
            sourcedAgeDeductionCents,
            "none",
          );
          const pyLitc = evaluatePyOption(sourcedBaseExemptionCents, sourcedAgiCents, agiCents, 0, "litc");
          const pyEitc = evaluatePyOption(sourcedBaseExemptionCents, sourcedAgiCents, agiCents, 0, "eitc");
          let chosenPy = pyAge;
          if (pyLitc.netPositionCents < chosenPy.netPositionCents) chosenPy = pyLitc;
          if (pyEitc.netPositionCents < chosenPy.netPositionCents) chosenPy = pyEitc;
          const pySplit = splitRefundableCredits(chosenPy.taxAfterStaCents, chosenPy.chosenCreditCents);
          const pyWarnings: EngineWarning[] = [];
          if (entry.residentDays === undefined) {
            pyWarnings.push({
              code: "VA_RESIDENCY_DAYS_REQUIRED",
              message: "Enter Virginia residency days to calculate the part-year personal exemption.",
            });
          }
          return {
            formName: "Form 760PY",
            taxableIncomeCents: chosenPy.taxableCents,
            totalTaxCents: pySplit.totalTaxCents,
            ostcEligibleTaxCents: pySplit.ostcEligibleTaxCents,
            ...(pySplit.refundableCreditsCents > 0 ? { refundableCreditsCents: pySplit.refundableCreditsCents } : {}),
            ...(pySplit.absorbedRefundableCreditsCents > 0
              ? { absorbedRefundableCreditsCents: pySplit.absorbedRefundableCreditsCents }
              : {}),
            paymentsAdjustmentCents: settlement.paymentsAdjustmentCents,
            paymentLines,
            lines: [
              ...stateLines([
                ["10", "Virginia adjusted gross income during residency", sourcedAgiCents],
                ["12", "Prorated standard deduction", sourcedDeductionCents],
                ["13", "Prorated personal exemption", chosenPy.exemptionCents],
                ...(sourcedAdjDeductionsCents > 0
                  ? [["14", "Prorated Virginia deductions (Schedule ADJ)", sourcedAdjDeductionsCents] as const]
                  : []),
                ["16", "Virginia part-year taxable income", chosenPy.taxableCents],
                ...(chosenPy.staCents > 0 ? [["17", "Spouse tax adjustment", chosenPy.staCents] as const] : []),
                ...(chosenPy.chosenCreditCents > 0
                  ? [["23", "Credit for low-income individuals or Virginia EITC", chosenPy.chosenCreditCents] as const]
                  : []),
                ["18", "Virginia part-year income tax", pySplit.totalTaxCents],
              ]),
              ...settlementLines,
            ],
            ...(pyWarnings.length > 0 ? { warnings: pyWarnings } : {}),
          };
        },
      },
    };
  },
};
