import type { EngineWarning } from "../../core/engine-warning.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { roundStateRatio } from "../apportionment-ratio.js";
import { stateLines, taxableAfter } from "../brackets.js";
import { daysInTaxYear, resolvePartYearResidentDays } from "../move-dates.js";
import type { StateApportionment } from "../part-year-methods.js";
import type { StateFederalContext, StatutoryStateApportionment } from "../types.js";
import { vaSettlementLines, vaSettlementParts } from "./va-payments.js";
import { vaSpouseTaxAdjustment } from "./va-sta.js";

const VA_PAYMENT_LINES = { withholding: "19a–19b", estimated: "20", refund: "36", owed: "35" };
const VA_CREDIT_LABEL = "Credit for low-income individuals or Virginia EITC";

interface VaResidentOption {
  exemptionCents: number;
  ageDeductionCents: number;
  vagiCents: number;
  taxableIncomeCents: number;
}

interface VaApportionmentFacts {
  input: TaxReturnInput;
  federal: StateFederalContext;
  math: LineMath;
  isJoint: boolean;
  agiCents: number;
  ptetAddbackCents: number;
  deductionCents: number;
  scheduleAdjDeductionsCents: number;
  zeroTaxThresholdCents: number;
  lowIncomeCreditCents: number;
  taxOn: (income: number) => number;
  withAgeBenefits: VaResidentOption;
  withoutAgeBenefits: VaResidentOption;
}

interface CreditedTax {
  taxCents: number;
  creditCents: number;
}

const netCents = (option: CreditedTax): number => sumSafeCents([option.taxCents, -option.creditCents]);
const lowerTax = <T extends CreditedTax>(first: T, second: T): T => (netCents(second) < netCents(first) ? second : first);
const creditRow = (creditCents: number) => (creditCents > 0 ? [["23", VA_CREDIT_LABEL, creditCents] as const] : []);

export function buildVaApportionment(facts: VaApportionmentFacts): StateApportionment {
  const { input, federal, math, agiCents, deductionCents, lowIncomeCreditCents, taxOn } = facts;
  const { withAgeBenefits, withoutAgeBenefits, zeroTaxThresholdCents } = facts;
  const settlement = vaSettlementParts(input, math);
  const settlementLines = vaSettlementLines(settlement);
  const settled = { paymentsAdjustmentCents: settlement.paymentsAdjustmentCents, paymentLines: VA_PAYMENT_LINES };
  return {
    worldwideIncomeCents: (entry) =>
      sumSafeCents([
        entry.residency === "part_year" ? federal.agiCents : (federal.totalIncomeCents ?? federal.agiCents),
        facts.ptetAddbackCents,
      ]),
    ratioScale: 1_000n,
    calculate(entry, ratio): StatutoryStateApportionment {
      const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
      if (entry.residency === "nonresident") {
        const evaluate = (option: VaResidentOption, availableCreditCents: number) => {
          const sourcedTaxableCents = prorate(option.taxableIncomeCents);
          const taxCents = option.vagiCents < zeroTaxThresholdCents ? 0 : taxOn(sourcedTaxableCents);
          return { option, sourcedTaxableCents, taxCents, creditCents: Math.min(taxCents, availableCreditCents) };
        };
        const chosen = lowerTax(evaluate(withAgeBenefits, 0), evaluate(withoutAgeBenefits, lowIncomeCreditCents));
        const totalTaxCents = netCents(chosen);
        return {
          ...settled,
          formName: "Form 763",
          taxableIncomeCents: chosen.sourcedTaxableCents,
          totalTaxCents,
          lines: [
            ...stateLines([
              ["15", "Virginia taxable income computed as a resident", chosen.option.taxableIncomeCents],
              ["17", `Virginia nonresident taxable income (${(Number(ratio.num) / 10).toFixed(1)}%)`, chosen.sourcedTaxableCents],
              ["18", "Virginia nonresident income tax", chosen.taxCents],
              ...creditRow(chosen.creditCents),
            ]),
            ...settlementLines,
          ],
        };
      }
      const allDays = daysInTaxYear(input.taxYear);
      const resolvedResidentDays = resolvePartYearResidentDays(entry, input.taxYear);
      const residencyRatio =
        resolvedResidentDays === undefined
          ? ratio
          : roundStateRatio({ num: BigInt(Math.min(allDays, resolvedResidentDays)), den: BigInt(allDays) }, 1_000n);
      const sourcedAgiCents = entry.stateSourceIncomeCents !== undefined ? math.line(entry.stateSourceIncomeCents) : prorate(agiCents);
      const allIncomeWhileResident = sourcedAgiCents > 0 && sourcedAgiCents >= agiCents;
      const exemptionRatio = allIncomeWhileResident ? { num: 1n, den: 1n } : residencyRatio;
      const sourcedDeductionCents = prorate(deductionCents);
      const sourcedAdjDeductionsCents = prorate(facts.scheduleAdjDeductionsCents);
      const evaluate = (option: VaResidentOption, availableCreditCents: number) => {
        const ageDeductionCents = math.applyRationalRate(option.ageDeductionCents, residencyRatio.num, residencyRatio.den);
        const vagiCents = Math.max(0, sumSafeCents([sourcedAgiCents, -ageDeductionCents]));
        const exemptionCents = math.applyRationalRate(option.exemptionCents, exemptionRatio.num, exemptionRatio.den);
        const taxableCents = taxableAfter(vagiCents, sumSafeCents([sourcedDeductionCents, exemptionCents, sourcedAdjDeductionsCents]));
        const taxBeforeStaCents = vagiCents < zeroTaxThresholdCents ? 0 : taxOn(taxableCents);
        const { staCents } = vaSpouseTaxAdjustment(
          input,
          federal,
          facts.isJoint,
          vagiCents,
          taxableCents,
          taxBeforeStaCents,
          taxOn,
          math,
          ageDeductionCents,
          option === withAgeBenefits,
          { incomeRatio: ratio, exemptionRatio },
        );
        const taxCents = Math.max(0, sumSafeCents([taxBeforeStaCents, -staCents]));
        return { exemptionCents, taxableCents, staCents, taxCents, creditCents: Math.min(taxCents, availableCreditCents) };
      };
      const chosen = lowerTax(evaluate(withAgeBenefits, 0), evaluate(withoutAgeBenefits, lowIncomeCreditCents));
      const warnings: EngineWarning[] =
        resolvedResidentDays === undefined
          ? [
              {
                code: "VA_RESIDENCY_DAYS_REQUIRED",
                message: "Enter Virginia residency days or move dates to calculate the part-year personal exemption.",
              },
            ]
          : [];
      return {
        ...settled,
        formName: "Form 760PY",
        taxableIncomeCents: chosen.taxableCents,
        totalTaxCents: netCents(chosen),
        lines: [
          ...stateLines([
            ["10", "Virginia adjusted gross income during residency", sourcedAgiCents],
            ["12", "Prorated standard deduction", sourcedDeductionCents],
            ["13", "Prorated personal exemption", chosen.exemptionCents],
            ...(sourcedAdjDeductionsCents > 0
              ? [["14", "Prorated Virginia deductions (Schedule ADJ)", sourcedAdjDeductionsCents] as const]
              : []),
            ["16", "Virginia part-year taxable income", chosen.taxableCents],
            ...(chosen.staCents > 0 ? [["17", "Spouse tax adjustment", chosen.staCents] as const] : []),
            ["18", "Virginia part-year income tax", chosen.taxCents],
            ...creditRow(chosen.creditCents),
          ]),
          ...settlementLines,
        ],
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    },
  };
}
