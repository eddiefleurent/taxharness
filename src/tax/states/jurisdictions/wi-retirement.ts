import type { EngineWarning } from "../../core/engine-warning.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import { stateLines } from "../brackets.js";
import { GENERIC_PAYMENT_LINES, outOfStateLossWarning, partYearCreditWarning, type StateApportionment } from "../part-year-methods.js";
import type { WiRetirementOption } from "./wi-itemized.js";

const WI_CDCC_FULL_YEAR_ONLY: EngineWarning = {
  code: "WI_CDCC_FULL_YEAR_ONLY",
  message:
    "The Wisconsin child and dependent care credit is available only to full-year Wisconsin residents; $0 is claimed on Form 1NPR unless MFJ with a full-year WI resident spouse (claim on that spouse's share).",
};

const WI_EITC_FULL_YEAR_ONLY: EngineWarning = {
  code: "WI_EITC_FULL_YEAR_ONLY",
  message:
    "The Wisconsin earned income credit is available only to full-year Wisconsin residents; it is not claimed on Form 1NPR unless MFJ with a full-year WI resident spouse (claim on that spouse's share).",
};

const WI_1NPR_SUBTRACTION_SOURCING_REVIEW: EngineWarning = {
  code: "WI_1NPR_SUBTRACTION_SOURCING_REVIEW",
  message:
    "Form 1NPR uses federal income before WI subtractions; review Schedule M / Column B sourcing for WI-sourced subtractions, including Wisconsin-column qualified retirement income for the Schedule M line 50/51 subtraction, which is not separately split in this input.",
};

interface WiPartYearRetirementWorksheet {
  subtractionCents: number;
  wiAfterCents: number;
}

function wiPartYearRetirementWorksheet(
  option: Pick<WiRetirementOption, "maxCents" | "qualifiedCents" | "creditsRestricted">,
  wiBeforeCents: number,
  federalIncomeCents: number,
  applyRate: (cents: number, num: bigint, den: bigint) => number,
): WiPartYearRetirementWorksheet {
  const wiBefore = Math.max(0, wiBeforeCents);
  if (option.maxCents <= 0 || option.qualifiedCents <= 0 || wiBefore <= 0) return { subtractionCents: 0, wiAfterCents: wiBefore };
  const proratedMaxCents = option.creditsRestricted
    ? federalIncomeCents > 0
      ? applyRate(option.maxCents, BigInt(Math.min(wiBefore, federalIncomeCents)), BigInt(federalIncomeCents))
      : 0
    : option.maxCents;
  const subtractionCents = Math.max(0, Math.min(proratedMaxCents, option.qualifiedCents, wiBefore));
  return { subtractionCents, wiAfterCents: Math.max(0, sumSafeCents([wiBefore, -subtractionCents])) };
}

interface WiForm1NprInputs {
  federalIncomeCents: number;
  hasSubtractions: boolean;
  retirementOption: WiRetirementOption;
  schoolPropertyTaxCreditCents: number;
  itemizedCreditOn: (standardDeductionCents: number) => number;
  marriedCoupleCreditOn: (prorate: (cents: number) => number) => number;
  cdccCents: number;
  eitcCents: number;
  taxBaseOn: (incomeCents: number) => { standardDeductionCents: number; taxableIncomeCents: number; grossTaxCents: number };
}

export function wiForm1Npr(wi: WiForm1NprInputs, math: LineMath): StateApportionment {
  return {
    worldwideIncomeCents: () => wi.federalIncomeCents,
    calculate(entry, apportionedRatio) {
      const wiBeforeCents =
        entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
          ? entry.stateSourceIncomeCents
          : math.applyRationalRate(wi.federalIncomeCents, apportionedRatio.num, apportionedRatio.den);
      const wiExceedsFederal = wiBeforeCents > 0 && wiBeforeCents > wi.federalIncomeCents;
      const line33IncomeCents = wiExceedsFederal ? wiBeforeCents : wi.federalIncomeCents;
      const worksheet =
        entry.residency === "part_year"
          ? wiPartYearRetirementWorksheet(wi.retirementOption, wiBeforeCents, wi.federalIncomeCents, math.applyRationalRate)
          : { subtractionCents: 0, wiAfterCents: Math.max(0, wiBeforeCents) };
      const retirementCents = worksheet.subtractionCents;
      const base = wi.taxBaseOn(Math.max(0, line33IncomeCents));
      const ratioDenCents = wiExceedsFederal ? wiBeforeCents : wi.federalIncomeCents;
      const ratio =
        entry.residency === "part_year" && retirementCents > 0 && ratioDenCents > 0
          ? { num: BigInt(Math.min(worksheet.wiAfterCents, ratioDenCents)), den: BigInt(ratioDenCents) }
          : wiExceedsFederal
            ? { num: 1n, den: 1n }
            : apportionedRatio;
      const prorate = (cents: number) => math.applyRationalRate(cents, ratio.num, ratio.den);
      const apportionedTaxCents = math.line(prorate(base.grossTaxCents));
      const creditsBarred = entry.residency === "part_year" && wi.retirementOption.creditsRestricted;
      const marriedCoupleCreditCents = creditsBarred ? 0 : wi.marriedCoupleCreditOn(prorate);
      const itemizedCreditCents = creditsBarred ? 0 : prorate(wi.itemizedCreditOn(base.standardDeductionCents));
      const schoolPropertyTaxCreditCents = creditsBarred ? 0 : prorate(wi.schoolPropertyTaxCreditCents);
      const creditsCents = Math.min(
        apportionedTaxCents,
        math.line(sumSafeCents([marriedCoupleCreditCents, itemizedCreditCents, schoolPropertyTaxCreditCents])),
      );
      const totalTaxCents = sumSafeCents([apportionedTaxCents, -creditsCents]);
      return {
        formName: "Wisconsin Form 1NPR",
        taxableIncomeCents: prorate(base.taxableIncomeCents),
        totalTaxCents,
        ...(creditsBarred && { barsOtherStateCredit: true }),
        refundableCreditsCents: 0,
        paymentLines: GENERIC_PAYMENT_LINES,
        warnings: [
          ...(itemizedCreditCents > 0 || schoolPropertyTaxCreditCents > 0 || marriedCoupleCreditCents > 0
            ? [partYearCreditWarning("WI")]
            : []),
          ...(wi.cdccCents > 0 ? [WI_CDCC_FULL_YEAR_ONLY] : []),
          ...(wi.eitcCents > 0 ? [WI_EITC_FULL_YEAR_ONLY] : []),
          ...(wi.hasSubtractions || retirementCents > 0 ? [WI_1NPR_SUBTRACTION_SOURCING_REVIEW] : []),
          ...(wiExceedsFederal ? [outOfStateLossWarning("WI")] : []),
        ],
        lines: stateLines([
          ["33", "Larger of Wisconsin income or federal income", Math.max(0, line33IncomeCents)],
          ["Std", "Wisconsin standard deduction from line 31 federal income", base.standardDeductionCents],
          ...(retirementCents > 0
            ? [
                [
                  "RetSub",
                  wi.retirementOption.creditsRestricted
                    ? "Retirement subtraction (Schedule M line 50, prorated for part-year residents)"
                    : "Retirement subtraction (Schedule M line 51, capped by Wisconsin-column retirement income)",
                  retirementCents,
                ] as const,
              ]
            : []),
          ["Base", "Wisconsin taxable income on the line 33 income", base.taxableIncomeCents],
          ["Gross", "Wisconsin gross tax on the line 33 income", base.grossTaxCents],
          [
            "Ratio",
            `Wisconsin income after retirement subtraction ${(Number(ratio.num) / Number(ratio.den)).toFixed(4)}`,
            prorate(Math.max(0, line33IncomeCents)),
          ],
          ["Apportioned", "Apportioned Wisconsin gross tax", apportionedTaxCents],
          [
            "Credits",
            "Wisconsin nonrefundable credits incl. married couple credit on WI-sourced spouse earnings (no child and dependent care credit)",
            creditsCents,
          ],
          ...(schoolPropertyTaxCreditCents > 0
            ? [["43c", "School property tax credit, prorated (part-year residents)", schoolPropertyTaxCreditCents] as const]
            : []),
          ...(marriedCoupleCreditCents > 0 ? [["48", "Married couple credit (Schedule 2)", marriedCoupleCreditCents] as const] : []),
          ["Tax", "Wisconsin net tax", totalTaxCents],
        ]),
      };
    },
  };
}
