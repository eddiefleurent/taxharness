import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { StateResidency, TaxReturnInput } from "../../core/schemas.js";
import { clampUnit, ONE, roundStateRatio, ZERO } from "../apportionment-ratio.js";
import { positiveNetLongTermGainCents, stateLines, taxableAfter } from "../brackets.js";
import { GENERIC_PAYMENT_LINES, partYearCreditWarning, type StateApportionment } from "../part-year-methods.js";
import { NO_INCOME_TAX_STATES } from "../registry.js";
import type { StateFederalContext } from "../types.js";
import {
  scAgeDeductionsCents,
  scDependentCareCreditCents,
  scDependentDeductionsCents,
  scTwoWageEarnerCreditCents,
} from "./sc-deductions.js";
import { scIncomeTaxCents } from "./sc-rate-schedule.js";

const STATES_WITHOUT_NONRESIDENT_CARE_CREDIT: ReadonlySet<string> = new Set(["NC", ...NO_INCOME_TAX_STATES]);

const SUBTRACTION_SOURCING_REVIEW = {
  code: "SC_PART_YEAR_SUBTRACTION_SOURCING_REVIEW" as const,
  message:
    "Schedule NR Column B holds only income South Carolina taxes. Enter stateSourceIncomeCents as gross income before federal adjustments and leave out Social Security, state tax refunds and US Treasury interest. Enter South Carolina long-term gain in stateSourceLongTermCapitalGainCents so the 44% deduction uses it, and check the retirement deduction against pension income received while a resident.",
};

interface ScheduleNrInputs {
  muniCents: number;
  proratedDeductionCents: number;
  excludedIncomeCents: number;
  ptetExclusionCents: number;
}

export function scScheduleNrApportionment(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  { muniCents, proratedDeductionCents, excludedIncomeCents, ptetExclusionCents }: ScheduleNrInputs,
): StateApportionment {
  const lessPtet = (cents: number) => Math.max(0, sumSafeCents([cents, -ptetExclusionCents]));
  const totalIncomeCents = lessPtet(federal.totalIncomeCents ?? federal.agiCents);
  const agiCents = lessPtet(federal.agiCents);
  const adjustmentsCents = Math.max(0, sumSafeCents([totalIncomeCents, -agiCents]));
  const homeStates = (input.partYearStates ?? []).filter((row) => row.state !== "SC" && row.residency !== "nonresident");
  const homeAllowsCareCredit = !homeStates.some((row) => STATES_WITHOUT_NONRESIDENT_CARE_CREDIT.has(row.state));

  const scGainCents = (entry: StateResidency, prorate: (cents: number) => number) => {
    const federalGainCents = positiveNetLongTermGainCents(federal);
    if (entry.stateSourceLongTermCapitalGainCents !== undefined) {
      return Math.min(federalGainCents, math.line(entry.stateSourceLongTermCapitalGainCents));
    }
    return entry.residency === "part_year" ? prorate(federalGainCents) : 0;
  };

  return {
    worldwideIncomeCents: () => totalIncomeCents,
    calculate(entry, ratio) {
      const prorate = (cents: number) => math.applyRationalRate(cents, ratio.num, ratio.den);
      const partYear = entry.residency === "part_year";
      const sourceCents = entry.apportionmentRatio === undefined ? entry.stateSourceIncomeCents : undefined;
      const grossCents =
        sourceCents === undefined
          ? prorate(sumSafeCents([totalIncomeCents, partYear ? -excludedIncomeCents : 0]))
          : Math.max(0, math.line(sourceCents));
      const scAgiCents = Math.max(0, sumSafeCents([grossCents, -prorate(adjustmentsCents)]));
      const agiRatio =
        scAgiCents === 0
          ? ZERO
          : agiCents <= 0
            ? ONE
            : roundStateRatio(clampUnit({ num: BigInt(scAgiCents), den: BigInt(agiCents) }), 100n);
      const { exemptionCents, under6Cents } = scDependentDeductionsCents(input);
      const { militaryCents, retirementCents, age65Cents } = partYear
        ? scAgeDeductionsCents(input, federal, math, ratio)
        : { militaryCents: 0, retirementCents: 0, age65Cents: 0 };
      const gainCents = scGainCents(entry, prorate);
      const gainDeductionCents = math.applyRationalRate(gainCents, 44n, 100n);
      const additionsCents = sumSafeCents([partYear ? prorate(muniCents) : 0, math.line(input.scOtherAdditionsCents)]);
      const subtractionsCents = sumSafeCents([
        exemptionCents,
        partYear ? under6Cents : 0,
        militaryCents,
        retirementCents,
        age65Cents,
        gainDeductionCents,
        math.line(input.scOtherSubtractionsCents),
      ]);
      const modifiedAgiCents = sumSafeCents([scAgiCents, additionsCents, -subtractionsCents]);
      const deductionShareCents = math.applyRationalRate(proratedDeductionCents, agiRatio.num, agiRatio.den);
      const taxableIncomeCents = math.line(taxableAfter(modifiedAgiCents, deductionShareCents));
      const taxBeforeCreditsCents = math.line(scIncomeTaxCents(taxableIncomeCents, input.taxYear));
      const creditsCents = Math.min(
        taxBeforeCreditsCents,
        math.line(
          sumSafeCents([
            scTwoWageEarnerCreditCents(input, federal, math, ratio),
            partYear || homeAllowsCareCredit ? scDependentCareCreditCents(input, federal, math, ratio) : 0,
          ]),
        ),
      );
      const totalTaxCents = sumSafeCents([taxBeforeCreditsCents, -creditsCents]);
      const needsSourcing =
        (entry.stateSourceLongTermCapitalGainCents === undefined && positiveNetLongTermGainCents(federal) > 0) ||
        (partYear && (excludedIncomeCents > 0 || militaryCents > 0 || retirementCents > 0));
      return {
        formName: "SC1040 (Schedule NR)",
        taxableIncomeCents,
        totalTaxCents,
        ostcEligibleTaxCents: totalTaxCents,
        ostcIncomeBaseCents: Math.max(0, sumSafeCents([grossCents, additionsCents, -subtractionsCents])),
        paymentLines: GENERIC_PAYMENT_LINES,
        warnings: [...(creditsCents > 0 ? [partYearCreditWarning("SC")] : []), ...(needsSourcing ? [SUBTRACTION_SOURCING_REVIEW] : [])],
        lines: stateLines([
          ["NR 16", "South Carolina total income (Column B)", grossCents],
          ["NR 31", "South Carolina adjusted gross income (Column B)", scAgiCents],
          ...(additionsCents > 0 ? [["NR 32", "South Carolina additions", additionsCents] as const] : []),
          ...(subtractionsCents > 0 ? [["NR 42", "South Carolina subtractions", subtractionsCents] as const] : []),
          ["NR 44", "South Carolina modified adjusted gross income", modifiedAgiCents],
          ["NR 47", `Federal deductions allowed (${agiRatio.num}/${agiRatio.den} of line 46)`, deductionShareCents],
          ["NR 48", "South Carolina taxable income", taxableIncomeCents],
          ["Tax", "South Carolina income tax before credits", taxBeforeCreditsCents],
          ...(creditsCents > 0 ? [["Credits", "Two wage earner and child care credits", creditsCents] as const] : []),
        ]),
      };
    },
  };
}
