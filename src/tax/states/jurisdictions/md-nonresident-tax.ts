import type { EngineWarning } from "../../core/engine-warning.js";
import type { LineMath } from "../../core/line-math.js";
import { type Rational, sumSafeCents } from "../../core/money.js";
import { applyMillionths, stateLines } from "../brackets.js";
import type { StateReturnLine, StatutoryStateApportionment } from "../types.js";

const MD_SPECIAL_NONRESIDENT_RATE_MILLIONTHS = 22_500;

function mdSpecialNonresidentTaxCents(mdTaxableCents: number, math: LineMath): number {
  return mdTaxableCents > 0 ? applyMillionths(mdTaxableCents, MD_SPECIAL_NONRESIDENT_RATE_MILLIONTHS, math) : 0;
}

export function mdAdditionLines(outOfStateMuniInterestCents: number, ptetAddbackCents: number): StateReturnLine[] {
  return [
    ...(outOfStateMuniInterestCents > 0
      ? [{ line: "3", label: "Out-of-state municipal bond interest addition", amountCents: outOfStateMuniInterestCents }]
      : []),
    ...(ptetAddbackCents > 0
      ? [{ line: "PTET-ADD", label: "Maryland PTET federal deduction add-back", amountCents: ptetAddbackCents }]
      : []),
  ];
}

interface MdForm505Params {
  agiCents: number;
  mdAgiCents: number;
  mdDeductionCents: number;
  mdExemptionCents: number;
  mdTaxableCents: number;
  bracketTaxCents: number;
  apportionedBracketCents: number;
  sourcedSurtaxCents: number;
  localWithholdingCents: number;
  nrFactor: Rational;
  usingItemized: boolean;
  recentRates: boolean;
  apportionmentWarnings: EngineWarning[];
  additionLines: readonly StateReturnLine[];
  math: LineMath;
}

export function buildMdForm505Apportionment(params: MdForm505Params): StatutoryStateApportionment {
  const {
    agiCents,
    mdAgiCents,
    mdDeductionCents,
    mdExemptionCents,
    mdTaxableCents,
    bracketTaxCents,
    apportionedBracketCents,
    sourcedSurtaxCents,
    localWithholdingCents,
    nrFactor,
    usingItemized,
    recentRates,
    apportionmentWarnings,
    additionLines,
    math,
  } = params;
  const specialNonresidentTaxCents = mdSpecialNonresidentTaxCents(mdTaxableCents, math);
  const totalTaxCents = sumSafeCents([apportionedBracketCents, specialNonresidentTaxCents, sourcedSurtaxCents]);
  return {
    formName: "Form 505",
    taxableIncomeCents: mdTaxableCents,
    totalTaxCents,
    ostcEligibleTaxCents: totalTaxCents,
    ostcIncomeBaseCents: mdAgiCents,
    localTaxCents: specialNonresidentTaxCents,
    ...(localWithholdingCents > 0 ? { localWithholdingCents } : {}),
    paymentLines: { withholding: "43", estimated: "44", refund: "51", owed: "49" },
    lines: [
      ...additionLines,
      ...stateLines([
        ["505NR 3", "Total Maryland adjusted gross income", agiCents],
        ["505NR 8", "Maryland-source adjusted gross income", mdAgiCents],
        ["505NR 10a", usingItemized ? "Prorated Maryland itemized deduction" : "Prorated Maryland standard deduction", mdDeductionCents],
        ["505NR 12", "Prorated personal exemptions", mdExemptionCents],
        ["505NR 13", "Maryland taxable net income", mdTaxableCents],
        ["505NR 14", "Maryland tax on total taxable income", bracketTaxCents],
        ["505NR 16", `Maryland nonresident tax (factor ${(Number(nrFactor.num) / 1_000_000).toFixed(6)})`, apportionedBracketCents],
        ["32b", "Maryland special nonresident tax (2.25%)", specialNonresidentTaxCents],
        ...(recentRates ? [["32d", "Additional tax on Maryland net capital gains", sourcedSurtaxCents] as const] : []),
        ["32e", "Maryland total tax", totalTaxCents],
      ]),
    ],
    ...(apportionmentWarnings.length > 0 && { warnings: apportionmentWarnings }),
  };
}
