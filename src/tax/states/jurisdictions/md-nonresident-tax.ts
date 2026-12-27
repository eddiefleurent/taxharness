import type { EngineWarning } from "../../core/engine-warning.js";
import type { LineMath } from "../../core/line-math.js";
import { type Rational, sumSafeCents } from "../../core/money.js";
import { clampUnit, roundStateRatio } from "../apportionment-ratio.js";
import { applyMillionths, stateLines, taxableAfter } from "../brackets.js";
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
  federalAgiCents: number;
  agiCents: number;
  mdAgiCents: number;
  incomeFactor: Rational;
  deductionCents: number;
  sourceDeductionCents: number;
  exemptionCents: number;
  povertyCreditCents: number;
  bracketTaxOn: (taxableCents: number) => number;
  sourcedSurtaxCents: number;
  localWithholdingCents: number;
  usingItemized: boolean;
  recentRates: boolean;
  apportionmentWarnings: EngineWarning[];
  additionLines: readonly StateReturnLine[];
  math: LineMath;
}

const sixDecimalShare = (part: number, whole: number): Rational =>
  whole > 0 ? roundStateRatio(clampUnit({ num: BigInt(part), den: BigInt(whole) }), 1_000_000n) : { num: part > 0 ? 1n : 0n, den: 1n };

export function buildMdForm505Apportionment(params: MdForm505Params): StatutoryStateApportionment {
  const { agiCents, mdAgiCents, exemptionCents, sourcedSurtaxCents, localWithholdingCents, apportionmentWarnings, math } = params;
  const times = (cents: number, factor: Rational) => math.applyRationalRate(cents, factor.num, factor.den);
  const agiFactor = sixDecimalShare(agiCents, params.federalAgiCents);
  const residentTaxableCents = taxableAfter(
    agiCents,
    sumSafeCents([times(params.deductionCents, agiFactor), times(exemptionCents, agiFactor)]),
  );
  const mdDeductionCents = times(params.sourceDeductionCents, params.incomeFactor);
  const mdExemptionCents = times(exemptionCents, params.incomeFactor);
  const mdTaxableCents = taxableAfter(mdAgiCents, sumSafeCents([mdDeductionCents, mdExemptionCents]));
  const nonresidentFactor = sixDecimalShare(mdTaxableCents, residentTaxableCents);
  const residentBracketTaxCents = params.bracketTaxOn(residentTaxableCents);
  const apportionedBracketCents = times(residentBracketTaxCents, nonresidentFactor);
  const specialNonresidentTaxCents = mdSpecialNonresidentTaxCents(mdTaxableCents, math);
  const povertyCreditCents = times(params.povertyCreditCents, params.incomeFactor);
  const grossTaxCents = sumSafeCents([apportionedBracketCents, specialNonresidentTaxCents, sourcedSurtaxCents]);
  const totalTaxCents = Math.max(0, sumSafeCents([grossTaxCents, -povertyCreditCents]));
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
      ...params.additionLines,
      ...stateLines([
        ["505NR 1", "Taxable net income without non-Maryland adjustments", residentTaxableCents],
        ["505NR 3", "Total Maryland adjusted gross income", agiCents],
        ["505NR 8", "Maryland-source adjusted gross income", mdAgiCents],
        [
          "505NR 10a",
          params.usingItemized ? "Prorated Maryland itemized deduction" : "Prorated Maryland standard deduction",
          mdDeductionCents,
        ],
        ["505NR 12", "Prorated personal exemptions", mdExemptionCents],
        ["505NR 13", "Maryland taxable net income", mdTaxableCents],
        ["505NR 14", "Maryland tax on total taxable income", residentBracketTaxCents],
        [
          "505NR 16",
          `Maryland nonresident tax (factor ${(Number(nonresidentFactor.num) / Number(nonresidentFactor.den)).toFixed(6)})`,
          apportionedBracketCents,
        ],
        ["32b", "Maryland special nonresident tax (2.25%)", specialNonresidentTaxCents],
        ...(params.recentRates ? [["32d", "Additional tax on Maryland net capital gains", sourcedSurtaxCents] as const] : []),
        ["32e", "Maryland total tax", grossTaxCents],
        ...(povertyCreditCents > 0 ? [["33", "Poverty level credit", povertyCreditCents] as const] : []),
      ]),
    ],
    ...(apportionmentWarnings.length > 0 && { warnings: apportionmentWarnings }),
  };
}
